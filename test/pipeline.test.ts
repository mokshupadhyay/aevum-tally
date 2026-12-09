import { describe, expect, it } from "vitest";
import { parseInvoicesCsv, parseTusd8 } from "../src/invoices.js";
import { buildStatement } from "../src/pipeline.js";
import { exportStatement, verifyStatement } from "../src/statement.js";
import type { Hex, Transfer } from "../src/types.js";

const ME = "0x1111111111111111111111111111111111111111" as Hex;
const SHOP = "0x2222222222222222222222222222222222222222" as Hex;
const tx = (n: number, from: Hex, to: Hex, amount: bigint): Transfer => ({
  blockNumber: n, timestamp: 1_000 + n, txHash: `0x${n.toString(16).padStart(64, "0")}` as Hex, logIndex: 0, from, to, amount, via: "direct",
});

describe("parseTusd8 and parseInvoicesCsv", () => {
  it("parses amounts exactly and rejects bad ones", () => {
    expect(parseTusd8("12.5")).toBe(12_500_000n);
    expect(parseTusd8("0.000001")).toBe(1n);
    expect(() => parseTusd8("1.0000001")).toThrow();
    expect(() => parseTusd8("-1")).toThrow();
    expect(() => parseTusd8("")).toThrow();
  });
  it("reads invoices, quoted ids and a due date", () => {
    const inv = parseInvoicesCsv(`id,payee,amount,due\n"INV,1",${SHOP},50,2026-12-31\nB,${SHOP},1.5,`);
    expect(inv[0]).toMatchObject({ id: "INV,1", amount: 50_000_000n, dueBy: Date.parse("2026-12-31T23:59:59Z") / 1000 });
    expect(inv[1]!.dueBy).toBeUndefined();
  });
  it("names the row of a bad invoice", () => {
    expect(() => parseInvoicesCsv(`id,payee,amount\nA,0x12,5`)).toThrow(/Row 2.*not an address/);
    expect(() => parseInvoicesCsv(`id,payee,amount\nA,${SHOP},5\nA,${SHOP},5`)).toThrow(/Row 3.*duplicate/);
    expect(() => parseInvoicesCsv(`id,amount\nA,5`)).toThrow(/header/);
  });
});

describe("buildStatement end to end", () => {
  it("derives the opening balance, matches an invoice, and the export verifies", () => {
    const transfers = [tx(10, SHOP, ME, 100_000_000n), tx(20, ME, SHOP, 40_000_000n)];
    const s = buildStatement({
      wallet: ME, transfers, fromBlock: 1, toBlock: 30, closingBalance: 75_000_000n, now: 5_000,
      invoices: [{ id: "INV-1", payee: SHOP, amount: 40_000_000n }],
    });
    expect(s.openingBalance).toBe(15_000_000n);
    expect(s.lines.map((l) => l.balanceAfter)).toEqual([115_000_000n, 75_000_000n]);
    expect(s.lines[1]!.invoiceId).toBe("INV-1");
    expect(s.flags).toEqual([]);
    const exp = exportStatement(s);
    expect(verifyStatement(exp, exp.root).ok).toBe(true);
  });
  it("raises no 'unmatched payment' noise when no invoices were supplied", () => {
    const s = buildStatement({ wallet: ME, transfers: [tx(20, ME, SHOP, 5_000_000n)], fromBlock: 1, toBlock: 30, closingBalance: 0n, now: 5_000, invoices: [] });
    expect(s.flags).toEqual([]);
  });
  it("flags a ledger that does not tie to the chain (a missing transfer)", () => {
    // Chain says the wallet held 15 before the range, but the transfers we read imply 15 + 50 = 65, as if one 50 payment was dropped.
    const s = buildStatement({
      wallet: ME, transfers: [tx(10, SHOP, ME, 100_000_000n)], fromBlock: 5, toBlock: 30, closingBalance: 65_000_000n,
      openingBalanceOnChain: 15_000_000n, now: 5_000, invoices: [],
    });
    expect(s.flags.map((f) => f.kind)).toEqual(["ledger_mismatch"]);
    expect(s.flags[0]!.severity).toBe("high");
  });
  it("is quiet when the independent opening balance agrees, or cannot be read", () => {
    const base = { wallet: ME, transfers: [tx(10, SHOP, ME, 100_000_000n)], fromBlock: 5, toBlock: 30, closingBalance: 115_000_000n, now: 5_000, invoices: [] };
    expect(buildStatement({ ...base, openingBalanceOnChain: 15_000_000n }).flags).toEqual([]);
    expect(buildStatement({ ...base, openingBalanceOnChain: undefined }).flags).toEqual([]);
  });
  it("flags an impossible negative opening balance even with no independent reading", () => {
    const s = buildStatement({ wallet: ME, transfers: [tx(10, ME, SHOP, 100_000_000n)], fromBlock: 5, toBlock: 30, closingBalance: 0n, now: 5_000, invoices: [] });
    expect(s.openingBalance).toBe(100_000_000n);
    const t = buildStatement({ wallet: ME, transfers: [tx(10, SHOP, ME, 100_000_000n)], fromBlock: 5, toBlock: 30, closingBalance: 10_000_000n, now: 5_000, invoices: [] });
    expect(t.flags.map((f) => f.kind)).toEqual(["ledger_mismatch"]);
  });
});
