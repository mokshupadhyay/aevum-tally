import { fmt } from "./ledger.js";
import { buildStatement } from "./pipeline.js";
import { exportStatement, type StatementExport } from "./statement.js";
import type { Hex, Invoice, Transfer } from "./types.js";

// SYNTHETIC DATA. Invented addresses and amounts, built to show every flag Tally can raise.
// It is not chain data and says nothing about any real wallet. Real use reads the chain (see the CLI and web page).
const U = 1_000_000n;
const ME = "0x00000000000000000000000000000000000d3a01" as Hex;
const ACME = "0x0000000000000000000000000000000000ac3e01" as Hex; // pays us
const PAYEE_A = "0xAbCd000000000000000000000000000000001234" as Hex; // an address we pay
const POISON = "0xabcd9999999999999999999999999999999991234" as Hex; // imitates PAYEE_A: same first and last 4 hex
const SHOP = "0x0000000000000000000000000000000000005b01" as Hex;
const VENDOR = "0x0000000000000000000000000000000000000e01" as Hex;
const STRANGER = "0x00000000000000000000000000000000000057a1" as Hex;

const T0 = 1_796_000_000; // fixed clock so the fixture never changes
let block = 5_000_000;
const rows: Transfer[] = [];
const tx = (from: Hex, to: Hex, amount: bigint, gapSecs: number, via: Transfer["via"] = "direct") => {
  block += Math.max(1, gapSecs);
  rows.push({
    blockNumber: block, timestamp: T0 + (block - 5_000_000), txHash: `0x${block.toString(16).padStart(64, "0")}` as Hex,
    logIndex: 0, from, to, amount, via,
  });
};

// funding
tx(ACME, ME, 60_000n * U, 10);
// INV-100 paid on time (gasless)
tx(ME, SHOP, 250n * U, 600, "authorization");
// INV-101 paid, then the same invoice paid again
tx(ME, VENDOR, 1_200n * U, 600);
tx(ME, VENDOR, 1_200n * U, 3_600);
// INV-102 overpaid (invoice 400, paid 480)
tx(ME, SHOP, 480n * U, 600);
// Three payments to one new payee that together reach a large amount (split)
tx(ME, STRANGER, 4_000n * U, 7_200);
tx(ME, STRANGER, 4_000n * U, 3_600);
tx(ME, STRANGER, 3_000n * U, 3_600);
// A large first payment to a new payee
tx(ME, PAYEE_A, 15_000n * U, 7_200);
// Same payment sent twice in an hour with no invoice
tx(ME, SHOP, 75n * U, 7_200);
tx(ME, SHOP, 75n * U, 1_800);
// Address poisoning: dust from an address that imitates PAYEE_A
tx(POISON, ME, 1n, 3_600);

export const demoInvoices: Invoice[] = [
  { id: "INV-100", payee: SHOP, amount: 250n * U, dueBy: T0 + 5_000 },
  { id: "INV-101", payee: VENDOR, amount: 1_200n * U, dueBy: T0 + 9_000 },
  { id: "INV-102", payee: SHOP, amount: 400n * U, dueBy: T0 + 9_000 },
  { id: "INV-103", payee: VENDOR, amount: 90n * U, dueBy: T0 + 1_000 }, // never paid, overdue
];

export function demoStatement(): StatementExport {
  const last = rows[rows.length - 1]!;
  const closing = 60_000n * U - (250n + 1_200n + 1_200n + 480n + 4_000n + 4_000n + 3_000n + 15_000n + 75n + 75n) * U + 1n;
  return exportStatement(
    buildStatement({
      wallet: ME, transfers: rows, fromBlock: 5_000_000, toBlock: last.blockNumber + 10,
      invoices: demoInvoices, closingBalance: closing, now: T0 + 200_000,
      anomalyOptions: { largeAmount: 10_000n * U },
    }),
  );
}

export const demoInvoicesCsv = ["id,payee,amount,due", ...demoInvoices.map((i) => `${i.id},${i.payee},${fmt(i.amount)},${new Date((i.dueBy ?? 0) * 1000).toISOString().slice(0, 10)}`)].join("\n") + "\n";
