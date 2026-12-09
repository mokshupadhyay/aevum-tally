import { describe, expect, it } from "vitest";
import { reconcile } from "../src/reconcile.js";
import type { Hex, Invoice, LedgerLine } from "../src/types.js";

const P1 = "0xAAAA000000000000000000000000000000000001" as Hex;
const P2 = "0xBBBB000000000000000000000000000000000002" as Hex;
const U = 1_000_000n;
const NOW = 10_000_000;
const line = (n: number, to: Hex, amount: bigint, dir: "in" | "out" = "out"): LedgerLine => ({
  id: `0x${n}:0`, blockNumber: n, timestamp: n, txHash: `0x${n}` as Hex, logIndex: 0, direction: dir,
  counterparty: to, amount, balanceAfter: 0n, via: "direct",
});
const inv = (id: string, payee: Hex, amount: bigint, dueBy?: number): Invoice => ({ id, payee, amount, ...(dueBy !== undefined ? { dueBy } : {}) });

describe("reconcile", () => {
  it("matches an exact payment and tags the line without touching the input", () => {
    const input = [line(1, P1, 50n * U)];
    const r = reconcile(input, [inv("A", P1, 50n * U)], { now: NOW });
    expect(r.matches).toEqual([{ invoiceId: "A", lineId: "0x1:0" }]);
    expect(r.lines[0]!.invoiceId).toBe("A");
    expect(input[0]!.invoiceId).toBeUndefined();
    expect(r.flags).toEqual([]);
  });
  it("compares addresses case-insensitively", () => {
    const r = reconcile([line(1, P1.toLowerCase() as Hex, U)], [inv("A", P1, U)], { now: NOW });
    expect(r.matches).toHaveLength(1);
  });
  it("accepts a payment within tolerance", () => {
    const r = reconcile([line(1, P1, 99_990_000n)], [inv("A", P1, 100n * U)], { now: NOW, toleranceUnits: 10_000n });
    expect(r.matches).toHaveLength(1);
    expect(r.flags).toEqual([]);
  });
  it("pays the earlier-due invoice first when two have the same amount", () => {
    const r = reconcile([line(1, P1, U)], [inv("late", P1, U, 900), inv("early", P1, U, 100)], { now: 50 });
    expect(r.matches[0]!.invoiceId).toBe("early");
  });
  it("flags a second payment of a paid invoice as high severity", () => {
    const r = reconcile([line(1, P1, U), line(2, P1, U)], [inv("A", P1, U)], { now: NOW });
    expect(r.flags.map((f) => [f.kind, f.severity, f.invoiceId])).toEqual([["duplicate_invoice_payment", "high", "A"]]);
  });
  it("flags over and under payment on a single open invoice", () => {
    const over = reconcile([line(1, P1, 120n * U)], [inv("A", P1, 100n * U)], { now: NOW });
    expect(over.flags[0]!.kind).toBe("overpayment");
    expect(over.flags[0]!.message).toContain("20.00 tUSD8");
    const under = reconcile([line(1, P1, 80n * U)], [inv("A", P1, 100n * U)], { now: NOW });
    expect(under.flags[0]!.kind).toBe("underpayment");
    expect(under.matches).toHaveLength(1);
  });
  it("flags a payment to an unknown payee", () => {
    const r = reconcile([line(1, P2, U)], [inv("A", P1, U)], { now: NOW });
    expect(r.flags.map((f) => f.kind)).toContain("unmatched_payment");
  });
  it("flags overdue unpaid invoices with whole days, but not ones not yet due", () => {
    const r = reconcile([], [inv("old", P1, U, NOW - 3 * 86_400 - 5), inv("future", P1, U, NOW + 100), inv("nodate", P1, U)], { now: NOW });
    expect(r.flags).toHaveLength(1);
    expect(r.flags[0]).toMatchObject({ kind: "unpaid_invoice", invoiceId: "old", lineIds: [] });
    expect(r.flags[0]!.message).toContain("3 days");
  });
  it("ignores incoming lines and handles empty inputs", () => {
    expect(reconcile([line(1, P1, U, "in")], [inv("A", P1, U)], { now: NOW }).matches).toEqual([]);
    expect(reconcile([], [], { now: NOW })).toEqual({ lines: [], matches: [], flags: [] });
  });
  it("processes lines in chain order even when given out of order", () => {
    const r = reconcile([line(5, P1, U), line(2, P1, U)], [inv("A", P1, U)], { now: NOW });
    expect(r.matches[0]!.lineId).toBe("0x2:0");
    expect(r.flags[0]!.lineIds).toEqual(["0x5:0"]);
  });
});
