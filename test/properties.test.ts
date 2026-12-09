// Randomized replay tests: drive `buildStatement` through 40 seeded wallets and check the
// invariants a finance-grade statement must keep, whatever the transfers look like.
// Everything is seeded (mulberry32) so a failure is reproducible from its seed alone.

import { describe, expect, it } from "vitest";
import { netChange } from "../src/ledger.js";
import { buildStatement, type BuildInput } from "../src/pipeline.js";
import {
  exportStatement,
  verifyStatement,
  type StatementExport,
} from "../src/statement.js";
import type { Hex, Invoice, Statement, Transfer } from "../src/types.js";

const ME: Hex = "0x00000000000000000000000000000000000000aa";
// Four payees/counterparties, distinct in every character so look-alike logic never fires by accident.
const OTHERS: readonly Hex[] = [
  "0x1111111111111111111111111111111111111111",
  "0x2222222222222222222222222222222222222222",
  "0x3333333333333333333333333333333333333333",
  "0x4444444444444444444444444444444444444444",
];
const SEEDS: readonly number[] = Array.from({ length: 40 }, (_, i) => i + 1);
const BASE_TIME = 1_760_000_000;
const MAX_AMOUNT = 5_000_000_000;

/** Small, well-known 32-bit PRNG. Same seed -> same stream, so any failure can be replayed. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface Rng {
  /** Uniform float in [0, 1). */
  next(): number;
  /** Uniform integer in [min, max], inclusive. */
  int(min: number, max: number): number;
  /** Uniform member of a non-empty list. */
  pick<T>(list: readonly T[]): T;
  /** True with probability p. */
  chance(p: number): boolean;
  /** Fisher-Yates on a copy, using this stream. */
  shuffle<T>(list: readonly T[]): T[];
}

function makeRng(seed: number): Rng {
  const next = mulberry32(seed);
  const int = (min: number, max: number): number => min + Math.floor(next() * (max - min + 1));
  return {
    next,
    int,
    pick<T>(list: readonly T[]): T {
      const item = list[int(0, list.length - 1)];
      if (item === undefined) throw new Error("pick() on an empty list");
      return item;
    },
    chance(p: number): boolean {
      return next() < p;
    },
    shuffle<T>(list: readonly T[]): T[] {
      const out = [...list];
      for (let i = out.length - 1; i > 0; i--) {
        const j = int(0, i);
        const a = out[i];
        const b = out[j];
        if (a === undefined || b === undefined) continue;
        out[i] = b;
        out[j] = a;
      }
      return out;
    },
  };
}

const voidHash = (seed: number, i: number): Hex =>
  `0x${(seed * 100_000 + i).toString(16).padStart(64, "0")}`;

const short = (a: Hex): string => `${a.slice(0, 6)}...${a.slice(-4)}`;
const at = (seed: number, text: string): string => `seed ${seed}: ${text}`;
const isSelfLine = (line: { direction: "in" | "out"; counterparty: Hex }): boolean =>
  line.direction === "out" && line.counterparty.toLowerCase() === ME.toLowerCase();

interface Case {
  seed: number;
  transfers: Transfer[];
  invoices: Invoice[];
  /** Chosen so the derived opening balance is always positive. */
  closingBalance: bigint;
  fromBlock: number;
  toBlock: number;
  now: number;
}

/** One random wallet: 5..60 transfers to/from ME, plus 0..4 invoices for those payees. */
function makeCase(seed: number): Case {
  const rng = makeRng(seed);
  const count = rng.int(5, 60);
  const transfers: Transfer[] = [];
  // Blocks and log indices are drawn so that no two transfers share a block *and* a log index,
  // because (txHash, logIndex) is the ledger line id and must stay unique.
  let blockNumber = 1_000_000 + rng.int(0, 500);

  for (let i = 0; i < count; i++) {
    blockNumber += rng.int(0, 3);
    const roll = rng.next();
    let from: Hex;
    let to: Hex;
    if (roll < 0.12) {
      from = ME; // a self-transfer: money out to yourself, the balance must not move
      to = ME;
    } else if (roll < 0.56) {
      from = ME;
      to = rng.pick(OTHERS);
    } else {
      from = rng.pick(OTHERS);
      to = ME;
    }
    transfers.push({
      blockNumber,
      timestamp: BASE_TIME + blockNumber * 12 + i,
      txHash: voidHash(seed, i),
      logIndex: i,
      from,
      to,
      amount: BigInt(rng.int(1, MAX_AMOUNT)),
      via: rng.chance(0.15) ? "authorization" : "direct",
    });
  }
  ensureNonZeroNet(transfers);

  // Some payments are sent twice, so the duplicate-payment path runs. (Added: the first version never did this.)
  const sentOut = (): Transfer[] => transfers.filter((t) => t.from === ME && t.to !== ME);
  if (rng.chance(0.4) && sentOut().length > 0) {
    const again = rng.pick(sentOut());
    blockNumber += 1;
    transfers.push({ ...again, blockNumber, timestamp: again.timestamp + 60, txHash: voidHash(seed, count + 1), logIndex: count + 1 });
  }

  const invoiceCount = rng.int(0, 4);
  const invoices: Invoice[] = [];
  for (let n = 0; n < invoiceCount; n++) {
    const invoice: Invoice = {
      id: `inv-${seed}-${n}`,
      payee: rng.pick(OTHERS),
      amount: BigInt(rng.int(1, MAX_AMOUNT)),
    };
    // Most invoices copy a real payment's payee and amount, so exact matching, reuse and duplicates are exercised.
    // (Added: with purely random amounts the exact-match path never ran, and breaking it went unnoticed.)
    const outs = sentOut();
    if (outs.length > 0 && rng.chance(0.75)) {
      const o = rng.pick(outs);
      invoice.payee = o.to;
      invoice.amount = o.amount;
    }
    if (rng.chance(0.6)) {
      // Mix of already-past and still-open due dates so both branches of reconcile run.
      invoice.dueBy = BASE_TIME + rng.int(-90 * 86_400, 90 * 86_400);
    }
    invoices.push(invoice);
  }

  const inbound = transfers
    .filter((t) => t.to.toLowerCase() === ME.toLowerCase() && t.from.toLowerCase() !== ME.toLowerCase())
    .reduce((sum, t) => sum + t.amount, 0n);

  return {
    seed,
    transfers,
    invoices,
    // closing = incoming + 1_000_000 means the derived opening equals total outgoing + 1_000_000,
    // so the opening balance is never negative.
    closingBalance: inbound + 1_000_000n,
    fromBlock: 1_000_000,
    toBlock: blockNumber + 1,
    now: BASE_TIME + 400 * 86_400,
  };
}

/**
 * Invariant 7 checks that replaying the same transfers twice is *visible* (a doubled ledger plus a
 * ledger_mismatch), which only holds when the wallet's net change is not zero.
 */
function ensureNonZeroNet(transfers: Transfer[]): void {
  if (netChange(transfers, ME) !== 0n) return;
  for (const t of transfers) {
    const self = t.from.toLowerCase() === ME.toLowerCase() && t.to.toLowerCase() === ME.toLowerCase();
    if (self) continue;
    // Nudging one amount by a single base unit is enough, and keeps everything else valid.
    t.amount += 1n;
    return;
  }
  // Every transfer is a self-transfer: make the first one a real outgoing payment.
  const first = transfers[0];
  if (first !== undefined) first.to = OTHERS[0]!;
}

function build(c: Case, transfers: Transfer[] = c.transfers, openingBalanceOnChain?: bigint): Statement {
  const input: BuildInput = {
    wallet: ME,
    transfers,
    fromBlock: c.fromBlock,
    toBlock: c.toBlock,
    invoices: c.invoices,
    closingBalance: c.closingBalance,
    now: c.now,
  };
  if (openingBalanceOnChain !== undefined) input.openingBalanceOnChain = openingBalanceOnChain;
  return buildStatement(input);
}

/** Shallow-copy an export deeply enough that editing it cannot touch the original. */
function cloneExport(exp: StatementExport): StatementExport {
  return {
    ...exp,
    lines: exp.lines.map((line) => ({ ...line })),
    lineHashes: [...exp.lineHashes],
    flags: exp.flags.map((flag) => ({ ...flag, lineIds: [...flag.lineIds] })),
  };
}

describe("statement invariants over random wallets", () => {
  for (const seed of SEEDS) {
    it(`holds for seed ${seed}`, () => {
      const c = makeCase(seed);
      const statement = build(c);
      const exported = exportStatement(statement);

      // 1. Order independence: the anchored root is what gets published, so it must depend on the
      //    set of transfers, never on the order the chain reader happened to return them in.
      const shuffled = makeRng(seed ^ 0x5f3759df).shuffle(c.transfers);
      const shuffledRoot = exportStatement(build(c, shuffled)).root;
      expect(shuffledRoot, at(seed, "shuffling transfers changed the exported root")).toBe(exported.root);

      // 2. Balance ties: the statement must be internally consistent, or every later number in it is
      //    meaningless.
      let inbound = 0n;
      let outbound = 0n;
      for (const line of statement.lines) {
        if (line.direction === "in") inbound += line.amount;
        else if (!isSelfLine(line)) outbound += line.amount; // self-transfers move nothing
      }
      expect(
        statement.openingBalance + inbound - outbound,
        at(seed, "opening + in - out does not equal closingBalance"),
      ).toBe(statement.closingBalance);

      let previous = statement.openingBalance;
      for (const line of statement.lines) {
        const expected = isSelfLine(line)
          ? previous // a transfer to yourself leaves the balance untouched
          : line.direction === "in"
            ? previous + line.amount
            : previous - line.amount;
        expect(
          line.balanceAfter,
          at(seed, `balanceAfter of line ${line.id} does not follow from the line before it`),
        ).toBe(expected);
        previous = line.balanceAfter;
      }

      // 3. One payment per invoice: an invoice marked as paid twice would let the same bill be
      //    settled over and over without anyone noticing.
      const paidInvoiceIds = statement.lines
        .map((line) => line.invoiceId)
        .filter((id): id is string => id !== undefined);
      expect(
        new Set(paidInvoiceIds).size,
        at(seed, `an invoice id is attached to more than one line: ${paidInvoiceIds.join(", ")}`),
      ).toBe(paidInvoiceIds.length);

      // 4. Round trip: a statement we publish must verify against its own root, otherwise the
      //    anchoring that protects it is pointless.
      const selfVerified = verifyStatement(exported, exported.root);
      expect(selfVerified.ok, at(seed, `self-verification failed: ${selfVerified.problems.join("; ")}`)).toBe(true);

      // 5. Tamper evidence: editing any single line must be caught, and blamed on exactly that line.
      if (exported.lines.length > 0) {
        const picker = makeRng(seed ^ 0x9e3779b9);
        const index = picker.int(0, exported.lines.length - 1);
        const target = exported.lines[index]!;
        const tampered = cloneExport(exported);
        const edited = tampered.lines[index]!;
        edited.amount = (BigInt(edited.amount) + 1n).toString(10);

        const verdict = verifyStatement(tampered, exported.root);
        expect(verdict.ok, at(seed, `an edited amount on line ${target.id} still verified`)).toBe(false);
        expect(
          verdict.editedLines,
          at(seed, `editing line ${target.id} did not report exactly that line as edited`),
        ).toEqual([target.id]);
      }

      // 6. Flags must be readable and traceable: an empty message helps nobody, and a line id that
      //    is not in the ledger lets a flag point at evidence that does not exist.
      const ledgerIds = new Set(statement.lines.map((line) => line.id));
      for (const flag of statement.flags) {
        expect(
          flag.message.trim().length,
          at(seed, `flag ${flag.kind} has an empty message`),
        ).toBeGreaterThan(0);
        for (const lineId of flag.lineIds) {
          expect(
            ledgerIds.has(lineId),
            at(seed, `flag ${flag.kind} points at ${lineId}, which is not in the ledger`),
          ).toBe(true);
        }
      }

      // 7. Doubled input must be visible, not silently netted: replaying the same transfers twice
      //    doubles the lines *and* raises ledger_mismatch against the real opening balance, so a
      //    replayed range can never quietly inflate a wallet's activity.
      const doubled = [...c.transfers, ...c.transfers.map((t) => ({ ...t }))];
      const doubledStatement = build(c, doubled, statement.openingBalance);
      // Control: the same chain opening balance against the un-doubled transfers must tie, so the
      // flag below is caused by the duplication and nothing else.
      expect(
        build(c, c.transfers, statement.openingBalance).flags.some((flag) => flag.kind === "ledger_mismatch"),
        at(seed, "the un-duplicated statement was already flagged as a ledger mismatch"),
      ).toBe(false);
      expect(
        doubledStatement.lines.length,
        at(seed, "duplicated transfers did not produce one line per transfer"),
      ).toBe(statement.lines.length * 2);
      expect(
        doubledStatement.flags.some((flag) => flag.kind === "ledger_mismatch"),
        at(seed, `duplicated transfers did not raise ledger_mismatch for ${short(ME)}`),
      ).toBe(true);

      // 8. (added) A second payment of an invoice that is already paid must be flagged, never absorbed.
      //    Without this, removing duplicate detection entirely still passed every other invariant.
      statement.lines.forEach((line, idx) => {
        if (line.direction !== "out" || line.invoiceId !== undefined) return;
        const alreadyPaid = c.invoices.some(
          (inv) =>
            inv.payee.toLowerCase() === line.counterparty.toLowerCase() &&
            inv.amount === line.amount &&
            statement.lines.some((earlier, j) => j < idx && earlier.invoiceId === inv.id),
        );
        if (!alreadyPaid) return;
        expect(
          statement.flags.some((f) => f.kind === "duplicate_invoice_payment" && f.lineIds.includes(line.id)),
          at(seed, `line ${line.id} repeats an already-paid invoice but was not flagged`),
        ).toBe(true);
      });
    });
  }
});
