import { concat, keccak256, toHex } from "viem";
import { describe, expect, it } from "vitest";
import {
  canonicalLine,
  exportStatement,
  lineHash,
  merkleRoot,
  toCsv,
  toExportLine,
  verifyStatement,
  type ExportLine,
  type StatementExport,
} from "../src/statement.js";
import type { Flag, Hex, LedgerLine, Statement } from "../src/types.js";

const WALLET: Hex = "0x1111111111111111111111111111111111111111";

function at<T>(items: readonly T[], index: number): T {
  const value = items[index];
  if (value === undefined) {
    throw new Error(`Missing element at index ${index}`);
  }
  return value;
}

function makeLine(index: number, overrides: Partial<LedgerLine> = {}): LedgerLine {
  const txHash = overrides.txHash ?? toHex(index + 1, { size: 32 });
  const logIndex = overrides.logIndex ?? index;
  const base: LedgerLine = {
    id: overrides.id ?? `${txHash}:${logIndex}`,
    blockNumber: overrides.blockNumber ?? 1000 + index,
    timestamp: overrides.timestamp ?? 1_700_000_000 + index * 60,
    txHash,
    logIndex,
    direction: overrides.direction ?? (index % 2 === 0 ? "out" : "in"),
    counterparty: overrides.counterparty ?? toHex(0xbeef00 + index, { size: 20 }),
    amount: overrides.amount ?? BigInt((index + 1) * 1_250_000),
    balanceAfter: overrides.balanceAfter ?? 100_000_000n - BigInt((index + 1) * 1_250_000),
    via: overrides.via ?? (index % 2 === 0 ? "direct" : "authorization"),
  };
  if (overrides.invoiceId !== undefined) {
    base.invoiceId = overrides.invoiceId;
  }
  return base;
}

function makeStatement(lines: LedgerLine[], flags: Flag[] = []): Statement {
  return {
    wallet: WALLET,
    fromBlock: 1000,
    toBlock: 2000,
    generatedAt: 1_700_010_000,
    openingBalance: 100_000_000n,
    closingBalance: 95_000_000n,
    lines,
    flags,
  };
}

describe("statement export and verifier", () => {
  it("round-trips an exported statement and verifies ok (including case-insensitive hex)", () => {
    const lines = [
      makeLine(0, { invoiceId: "INV-100" }),
      makeLine(1),
      makeLine(2, { invoiceId: "INV-102" }),
    ];
    const flags: Flag[] = [
      {
        kind: "unmatched_payment",
        severity: "warn",
        lineIds: [at(lines, 1).id],
        message: "Outgoing transfer did not match an invoice.",
      },
    ];
    const exp = exportStatement(makeStatement(lines, flags));

    expect(exp.version).toBe(1);
    expect(exp.openingBalance).toBe("100000000");
    expect(exp.closingBalance).toBe("95000000");
    expect(exp.lines).toHaveLength(3);
    expect(exp.lineHashes).toHaveLength(3);
    expect(exp.flags).toEqual(flags);

    expect(verifyStatement(exp)).toEqual({
      ok: true,
      editedLines: [],
      rootConsistent: true,
      matchesAnchor: true,
      problems: [],
    });

    expect(verifyStatement(exp, exp.root)).toEqual({
      ok: true,
      editedLines: [],
      rootConsistent: true,
      matchesAnchor: true,
      problems: [],
    });

    const upperAnchor: Hex = `0x${exp.root.slice(2).toUpperCase()}`;
    const mixedCaseExport: StatementExport = {
      ...exp,
      root: `0x${exp.root.slice(2).toUpperCase()}`,
      lineHashes: exp.lineHashes.map((h): Hex => `0x${h.slice(2).toUpperCase()}`),
    };
    expect(verifyStatement(mixedCaseExport, upperAnchor.toLowerCase() as Hex).ok).toBe(true);
  });

  it("changing one line's amount names exactly that line in editedLines", () => {
    const exp = exportStatement(makeStatement([makeLine(0), makeLine(1), makeLine(2)]));
    const anchoredRoot = exp.root;
    const target = at(exp.lines, 1);
    target.amount = "999999999";

    const result = verifyStatement(exp, anchoredRoot);
    expect(result.ok).toBe(false);
    expect(result.editedLines).toEqual([target.id]);
    expect(result.rootConsistent).toBe(true);
    expect(result.matchesAnchor).toBe(true);
    expect(result.problems).toHaveLength(1);
    expect(at(result.problems, 0)).toContain(target.id);
  });

  it("changing a line AND its published hash leaves editedLines empty but rootConsistent false", () => {
    const exp = exportStatement(makeStatement([makeLine(0), makeLine(1), makeLine(2)]));
    const anchoredRoot = exp.root;
    const target = at(exp.lines, 1);
    target.amount = "888888888";
    exp.lineHashes[1] = lineHash(target);

    const result = verifyStatement(exp, anchoredRoot);
    expect(result.ok).toBe(false);
    expect(result.editedLines).toEqual([]);
    expect(result.rootConsistent).toBe(false);
    expect(result.matchesAnchor).toBe(true);
    expect(result.problems.length).toBeGreaterThan(0);
  });

  it("changing line, hash and root together fails matchesAnchor against the original root", () => {
    const exp = exportStatement(makeStatement([makeLine(0), makeLine(1), makeLine(2)]));
    const originalRoot = exp.root;

    const target = at(exp.lines, 2);
    target.amount = "777777777";
    exp.lineHashes[2] = lineHash(target);
    exp.root = merkleRoot(exp.lineHashes);

    const result = verifyStatement(exp, originalRoot);
    expect(result.ok).toBe(false);
    expect(result.editedLines).toEqual([]);
    expect(result.rootConsistent).toBe(true);
    expect(result.matchesAnchor).toBe(false);
    expect(result.problems.length).toBeGreaterThan(0);
  });

  it("detects deleting a line", () => {
    // Case 1: line deleted from `lines` while `lineHashes` keeps original length
    const mismatchExp = exportStatement(makeStatement([makeLine(0), makeLine(1), makeLine(2)]));
    mismatchExp.lines.splice(1, 1);
    const mismatchRes = verifyStatement(mismatchExp, mismatchExp.root);
    expect(mismatchRes.ok).toBe(false);
    expect(mismatchRes.editedLines).toEqual([]);
    expect(mismatchRes.problems.length).toBeGreaterThan(0);

    // Case 2: line and its corresponding hash both deleted without updating root
    const droppedExp = exportStatement(makeStatement([makeLine(0), makeLine(1), makeLine(2)]));
    const originalRoot = droppedExp.root;
    droppedExp.lines.splice(1, 1);
    droppedExp.lineHashes.splice(1, 1);
    const droppedRes = verifyStatement(droppedExp, originalRoot);
    expect(droppedRes.ok).toBe(false);
    expect(droppedRes.editedLines).toEqual([]);
    expect(droppedRes.rootConsistent).toBe(false);

    // Case 3: line and hash deleted and root recomputed -> fails matchesAnchor
    droppedExp.root = merkleRoot(droppedExp.lineHashes);
    const reanchoredRes = verifyStatement(droppedExp, originalRoot);
    expect(reanchoredRes.ok).toBe(false);
    expect(reanchoredRes.matchesAnchor).toBe(false);
  });

  it("sorts lines on export and detects reordering lines after export", () => {
    const l0 = makeLine(0, { blockNumber: 100, logIndex: 0 });
    const l1 = makeLine(1, { blockNumber: 100, logIndex: 5 });
    const l2 = makeLine(2, { blockNumber: 102, logIndex: 1 });
    const unsortedInput = [l2, l1, l0];

    const exp = exportStatement(makeStatement(unsortedInput));
    // Input array is not mutated, and exported lines are sorted by blockNumber then logIndex
    expect(unsortedInput.map((l) => l.id)).toEqual([l2.id, l1.id, l0.id]);
    expect(exp.lines.map((l) => l.id)).toEqual([l0.id, l1.id, l2.id]);
    const originalRoot = exp.root;

    // Swapping two lines in `exp.lines` alone flags both swapped lines in editedLines
    const swappedLinesOnly: StatementExport = {
      ...exp,
      lines: [at(exp.lines, 1), at(exp.lines, 0), at(exp.lines, 2)],
    };
    const resLinesOnly = verifyStatement(swappedLinesOnly, originalRoot);
    expect(resLinesOnly.ok).toBe(false);
    expect(resLinesOnly.editedLines).toEqual([at(exp.lines, 1).id, at(exp.lines, 0).id]);

    // Swapping both `lines` and `lineHashes` invalidates rootConsistent
    const swappedWithHashes: StatementExport = {
      ...exp,
      lines: [at(exp.lines, 1), at(exp.lines, 0), at(exp.lines, 2)],
      lineHashes: [at(exp.lineHashes, 1), at(exp.lineHashes, 0), at(exp.lineHashes, 2)],
    };
    const resWithHashes = verifyStatement(swappedWithHashes, originalRoot);
    expect(resWithHashes.ok).toBe(false);
    expect(resWithHashes.editedLines).toEqual([]);
    expect(resWithHashes.rootConsistent).toBe(false);

    // Swapping `lines` + `lineHashes` and recomputing `root` fails matchesAnchor
    const swappedRehashed: StatementExport = {
      ...swappedWithHashes,
      root: merkleRoot(swappedWithHashes.lineHashes),
    };
    const resRehashed = verifyStatement(swappedRehashed, originalRoot);
    expect(resRehashed.ok).toBe(false);
    expect(resRehashed.matchesAnchor).toBe(false);
  });

  it("handles an empty statement", () => {
    const exp = exportStatement(makeStatement([]));
    expect(exp.lines).toEqual([]);
    expect(exp.lineHashes).toEqual([]);
    expect(exp.root).toBe("0x0000000000000000000000000000000000000000000000000000000000000000");
    expect(verifyStatement(exp, exp.root)).toEqual({
      ok: true,
      editedLines: [],
      rootConsistent: true,
      matchesAnchor: true,
      problems: [],
    });
  });

  it("handles a statement with one line", () => {
    const line = makeLine(0, { invoiceId: "INV-SINGLE" });
    const exp = exportStatement(makeStatement([line]));
    expect(exp.lines).toHaveLength(1);
    expect(exp.lineHashes).toHaveLength(1);
    expect(exp.root).toBe(at(exp.lineHashes, 0));
    expect(verifyStatement(exp, exp.root).ok).toBe(true);
  });

  it("produces stable roots for odd and even line counts (1, 2, 3, 4, 5, 7) with pinned expected root hex", () => {
    const counts = [1, 2, 3, 4, 5, 7] as const;
    const rootsByCount = new Map<number, Hex>();

    for (const count of counts) {
      const forwardLines = Array.from({ length: count }, (_, idx) => makeLine(idx));
      const reversedLines = [...forwardLines].reverse();

      const expA = exportStatement(makeStatement(forwardLines));
      const expB = exportStatement(makeStatement(reversedLines));

      expect(expA.root).toBe(expB.root);
      expect(expA.root).toMatch(/^0x[0-9a-f]{64}$/);
      expect(verifyStatement(expA, expA.root).ok).toBe(true);
      rootsByCount.set(count, expA.root);
    }

    // Every distinct line count produces a distinct Merkle root
    expect(new Set(rootsByCount.values()).size).toBe(counts.length);

    // Explicitly verify odd-node carry-up topology on a 3-line statement:
    // Level 0: [h0, h1, h2] -> Level 1: [keccak256(h0 || h1), h2] -> Root: keccak256(keccak256(h0 || h1) || h2)
    const exp3 = exportStatement(makeStatement([makeLine(0), makeLine(1), makeLine(2)]));
    const h0 = at(exp3.lineHashes, 0);
    const h1 = at(exp3.lineHashes, 1);
    const h2 = at(exp3.lineHashes, 2);
    const expected3 = keccak256(concat([keccak256(concat([h0, h1])), h2]));
    expect(exp3.root).toBe(expected3);

    // Derivation of pinned Merkle root hex values computed via recursive keccak256(concat([l, r]))
    // starting from Z0 = 32 zero bytes (0x00..00):
    //   Z1 = keccak256(concat([Z0, Z0]))
    //      = 0xad3228b676f7d3cd4284a5443f17f1962b36e491b30a40b2405849e597ba5fb5
    //   Z2 = keccak256(concat([Z1, Z1]))
    //      = 0xb4c11951957c6f8f642c4af61cd6b24640fec6dc7fc607ee8206a99e92410d30
    //   Z3 = keccak256(concat([Z2, Z2]))
    //      = 0x21ddb9a356815c3fac1026b6dec5df3124afbadb485c9ba5a3e3398a04b7ba85
    // For odd counts:
    //   3 leaves [Z0, Z0, Z1] -> level 1 carries odd Z1 up unchanged to [Z1, Z1] -> root Z2.
    //   5 leaves [Z0, Z0, Z0, Z0, Z2] -> level 1 [Z1, Z1, Z2] -> level 2 [Z2, Z2] -> root Z3.
    //   7 leaves [Z0, Z0, Z0, Z0, Z0, Z0, Z1] -> level 1 [Z1, Z1, Z1, Z1] -> level 2 [Z2, Z2] -> root Z3.
    const z0: Hex = "0x0000000000000000000000000000000000000000000000000000000000000000";
    const pinnedZ1: Hex = "0xad3228b676f7d3cd4284a5443f17f1962b36e491b30a40b2405849e597ba5fb5";
    const pinnedZ2: Hex = "0xb4c11951957c6f8f642c4af61cd6b24640fec6dc7fc607ee8206a99e92410d30";
    const pinnedZ3: Hex = "0x21ddb9a356815c3fac1026b6dec5df3124afbadb485c9ba5a3e3398a04b7ba85";

    expect(merkleRoot([z0])).toBe(z0);
    expect(merkleRoot([z0, z0])).toBe(pinnedZ1);
    expect(merkleRoot([z0, z0, pinnedZ1])).toBe(pinnedZ2);
    expect(merkleRoot([z0, z0, z0, z0])).toBe(pinnedZ2);
    expect(merkleRoot([z0, z0, z0, z0, pinnedZ2])).toBe(pinnedZ3);
    expect(merkleRoot([z0, z0, z0, z0, z0, z0, pinnedZ1])).toBe(pinnedZ3);
  });

  it("canonicalLine is stable regardless of object key order and omits undefined invoiceId", () => {
    const base = toExportLine(makeLine(0, { invoiceId: "INV-42" }));

    // Construct an identical ExportLine with keys inserted in reverse order
    const scrambled: ExportLine = {
      invoiceId: base.invoiceId,
      via: base.via,
      balanceAfter: base.balanceAfter,
      amount: base.amount,
      counterparty: base.counterparty,
      direction: base.direction,
      logIndex: base.logIndex,
      txHash: base.txHash,
      timestamp: base.timestamp,
      blockNumber: base.blockNumber,
      id: base.id,
    };

    expect(canonicalLine(base)).toBe(canonicalLine(scrambled));
    expect(lineHash(base)).toBe(lineHash(scrambled));
    expect(canonicalLine(base)).toBe(
      `{"id":"${base.id}","blockNumber":${base.blockNumber},"timestamp":${base.timestamp},"txHash":"${base.txHash}","logIndex":${base.logIndex},"direction":"${base.direction}","counterparty":"${base.counterparty}","amount":"${base.amount}","balanceAfter":"${base.balanceAfter}","via":"${base.via}","invoiceId":"INV-42"}`,
    );

    const withoutInvoice: ExportLine = {
      ...scrambled,
      invoiceId: undefined,
    };
    const jsonWithoutInvoice = canonicalLine(withoutInvoice);
    expect(jsonWithoutInvoice).not.toContain("invoiceId");
    expect(jsonWithoutInvoice.endsWith(`"via":"${base.via}"}`)).toBe(true);
  });

  it("formats CSV with 6-decimal tUSD8 amounts, lineHash column, and proper quote/comma escaping", () => {
    const line0 = makeLine(0, {
      amount: 12_500_000n,
      balanceAfter: 87_500_000n,
      via: "direct",
      invoiceId: 'A,"B"',
    });
    const line1 = makeLine(1, {
      amount: 5n,
      balanceAfter: 87_500_005n,
      via: "authorization",
    });

    const exp = exportStatement(makeStatement([line0, line1]));
    const csv = toCsv(exp);
    const rows = csv.split("\n");

    expect(rows).toHaveLength(3);
    expect(at(rows, 0)).toBe(
      "id,blockNumber,timestamp,txHash,logIndex,direction,counterparty,amount,balanceAfter,via,invoiceId,lineHash",
    );
    expect(at(rows, 1)).toBe(
      `${line0.id},${line0.blockNumber},${line0.timestamp},${line0.txHash},${line0.logIndex},${line0.direction},${line0.counterparty},12.500000,87.500000,direct,"A,""B""",${at(exp.lineHashes, 0)}`,
    );
    expect(at(rows, 2)).toBe(
      `${line1.id},${line1.blockNumber},${line1.timestamp},${line1.txHash},${line1.logIndex},${line1.direction},${line1.counterparty},0.000005,87.500005,authorization,,${at(exp.lineHashes, 1)}`,
    );
  });

  it("reports problems instead of throwing on malformed statement inputs", () => {
    const nullRes = verifyStatement(null as unknown as StatementExport);
    expect(nullRes.ok).toBe(false);
    expect(nullRes.problems.length).toBeGreaterThan(0);

    const emptyObjRes = verifyStatement({} as unknown as StatementExport);
    expect(emptyObjRes.ok).toBe(false);
    expect(emptyObjRes.problems.length).toBeGreaterThan(0);

    const valid = exportStatement(makeStatement([makeLine(0)]));
    const badHashRes = verifyStatement({
      ...valid,
      lineHashes: ["0xzzzz" as Hex],
    });
    expect(badHashRes.ok).toBe(false);
    expect(badHashRes.rootConsistent).toBe(false);
    expect(badHashRes.problems.length).toBeGreaterThan(0);

    const badAnchorRes = verifyStatement(valid, "not-a-hex" as unknown as Hex);
    expect(badAnchorRes.ok).toBe(false);
    expect(badAnchorRes.matchesAnchor).toBe(false);
    expect(badAnchorRes.problems.length).toBeGreaterThan(0);
  });
});

import { checkAnchor } from "../src/anchor.js";
describe("anchor record versus the file, and CSV formulas", () => {
  const exp = { wallet: "0x16E6f67157EAe5831619F551CAac5ccdC1348E0D", fromBlock: 10, toBlock: 20, lines: [{}, {}, {}] } as never;
  const rec = (o = {}) => ({ anchorer: "0x16e6f67157eae5831619f551caac5ccdc1348e0d" as never, anchoredAt: 1, fromBlock: 10, toBlock: 20, lineCount: 3, retractedAt: 0, ...o });
  it("passes when range, count and anchorer agree (address case ignored)", () => {
    expect(checkAnchor(exp, rec())).toEqual({ problems: [], warnings: [] });
  });
  it("fails on a different range or line count", () => {
    expect(checkAnchor(exp, rec({ toBlock: 99 })).problems[0]).toMatch(/blocks 10-99/);
    expect(checkAnchor(exp, rec({ lineCount: 1 })).problems[0]).toMatch(/1 lines but the file has 3/);
  });
  it("warns on a stranger as anchorer, and fails when an expected anchorer is named", () => {
    const other = "0x1111111111111111111111111111111111111111";
    expect(checkAnchor(exp, rec({ anchorer: other })).warnings[0]).toMatch(/Anyone can anchor/);
    expect(checkAnchor(exp, rec({ anchorer: other }), "0x16E6f67157EAe5831619F551CAac5ccdC1348E0D").problems[0]).toMatch(/not by the expected/);
    expect(checkAnchor(exp, rec(), "0x16E6f67157EAe5831619F551CAac5ccdC1348E0D").problems).toEqual([]);
  });
});

describe("CSV formula safety", () => {
  it("neutralises an invoice id that starts with a formula character, and leaves numbers alone", () => {
    const exp = exportStatement(makeStatement([makeLine(0, { amount: 5n, balanceAfter: 5n, via: "direct", invoiceId: "=HYPERLINK(\"http://x\")" }), makeLine(1, { amount: 5n, balanceAfter: 10n, via: "direct", invoiceId: "-12.5" })]));
    const rows = toCsv(exp).split("\n");
    expect(rows[1]).toContain(",\"'=HYPERLINK(");
    expect(rows[2]).toContain(",direct,-12.5,");
  });
});
