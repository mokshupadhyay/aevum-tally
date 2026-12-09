import { describe, expect, it } from "vitest";
import { buildLedger, fmt, netChange } from "../src/ledger.js";
import { windows } from "../src/chain.js";
import type { Hex, Transfer } from "../src/types.js";

const ME = "0x1111111111111111111111111111111111111111" as Hex;
const A = "0x2222222222222222222222222222222222222222" as Hex;
const t = (n: number, log: number, from: Hex, to: Hex, amount: bigint): Transfer => ({
  blockNumber: n, timestamp: 1_000 + n, txHash: `0x${n.toString(16).padStart(64, "0")}` as Hex, logIndex: log, from, to, amount, via: "direct",
});

describe("buildLedger", () => {
  it("keeps only this wallet's transfers, oldest first, with a running balance", () => {
    const rows = [t(5, 0, A, ME, 5_000_000n), t(3, 0, ME, A, 2_000_000n), t(4, 0, A, A, 9n)];
    const lines = buildLedger(rows, ME, 10_000_000n);
    expect(lines.map((l) => [l.direction, l.amount, l.balanceAfter])).toEqual([
      ["out", 2_000_000n, 8_000_000n],
      ["in", 5_000_000n, 13_000_000n],
    ]);
    expect(lines[0]!.counterparty).toBe(A);
  });
  it("matches addresses regardless of case", () => {
    const lines = buildLedger([t(1, 0, A, ME.toUpperCase().replace("0X", "0x") as Hex, 1n)], ME, 0n);
    expect(lines).toHaveLength(1);
  });
  it("a self-transfer is one line and leaves the balance alone", () => {
    const lines = buildLedger([t(1, 0, ME, ME, 7_000_000n)], ME, 3_000_000n);
    expect(lines).toHaveLength(1);
    expect(lines[0]!.balanceAfter).toBe(3_000_000n);
  });
  it("gives every line a unique id", () => {
    const lines = buildLedger([t(1, 0, A, ME, 1n), t(1, 1, A, ME, 1n)], ME, 0n);
    expect(new Set(lines.map((l) => l.id)).size).toBe(2);
  });
});

describe("netChange and fmt", () => {
  it("nets in and out and ignores self-transfers", () => {
    expect(netChange([t(1, 0, A, ME, 5n), t(2, 0, ME, A, 2n), t(3, 0, ME, ME, 100n)], ME)).toBe(3n);
  });
  it("formats with two decimals when exact, and never hides smaller amounts", () => {
    expect(fmt(12_500_000n)).toBe("12.50");
    expect(fmt(1n)).toBe("0.000001");
    expect(fmt(4_000n)).toBe("0.004");
    expect(fmt(999_999n)).toBe("0.999999");
    expect(fmt(0n)).toBe("0.00");
    expect(fmt(-1_230_000n)).toBe("-1.23");
  });
});

describe("windows", () => {
  it("splits a range into inclusive windows of at most 1000 blocks", () => {
    expect(windows(0, 2499)).toEqual([[0, 999], [1000, 1999], [2000, 2499]]);
    expect(windows(5, 5)).toEqual([[5, 5]]);
    expect(windows(10, 9)).toEqual([]);
  });
});
