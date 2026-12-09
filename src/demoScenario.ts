import { keccak256, toBytes } from "viem";
import { fmt } from "./ledger.js";
import type { Hex, Invoice } from "./types.js";

/**
 * The on-chain demo: a short run of real tUSD8 payments that a bookkeeper would stop on.
 * Recipients are derived from a label, so nobody holds a key for them and the run is repeatable.
 * Amounts are in tenths of `unit` (the size of 1.0 in base units), so a small faucet balance still works.
 */
export const recipient = (label: string): Hex => `0x${keccak256(toBytes(`tally-demo:${label}`)).slice(-40)}` as Hex;

export interface Step { label: string; to: Hex; amount: bigint; why: string }

export function scenario(unit: bigint) {
  const t = (tenths: bigint) => (unit * tenths) / 10n;
  const [R1, R2, R3, R4, R5, R6] = ["supplier-a", "supplier-b", "contractor", "cafe", "new-vendor", "ghost-supplier"].map(recipient) as [Hex, Hex, Hex, Hex, Hex, Hex];
  const steps: Step[] = [
    { label: "Pay INV-1", to: R1, amount: t(10n), why: "matches invoice INV-1" },
    { label: "Pay INV-1 again", to: R1, amount: t(10n), why: "duplicate payment of a paid invoice" },
    { label: "Pay INV-2 with too much", to: R2, amount: t(25n), why: "overpayment (2.5 vs 2.0 due)" },
    { label: "Split 1/3", to: R3, amount: t(17n), why: "three payments that together pass the large-payment line" },
    { label: "Split 2/3", to: R3, amount: t(17n), why: "same" },
    { label: "Split 3/3", to: R3, amount: t(17n), why: "same" },
    { label: "Coffee", to: R4, amount: t(3n), why: "repeat payment, no invoice" },
    { label: "Coffee again", to: R4, amount: t(3n), why: "same" },
    { label: "Large first payment", to: R5, amount: t(60n), why: "large payment to a payee never paid before" },
  ];
  const long_ago = Date.parse("2026-11-01T23:59:59Z") / 1000;
  const invoices: Invoice[] = [
    { id: "INV-1", payee: R1, amount: t(10n), dueBy: long_ago },
    { id: "INV-2", payee: R2, amount: t(20n), dueBy: long_ago },
    { id: "INV-3", payee: R6, amount: t(30n), dueBy: long_ago }, // never paid: overdue
  ];
  const total = steps.reduce((a, s) => a + s.amount, 0n);
  return { steps, invoices, large: t(50n), total };
}

export function invoicesCsv(invoices: Invoice[]): string {
  const row = (i: Invoice) => `${i.id},${i.payee},${fmt(i.amount)},${new Date((i.dueBy ?? 0) * 1000).toISOString().slice(0, 10)}`;
  return ["id,payee,amount,due", ...invoices.map(row)].join("\n") + "\n";
}
