import { describe, expect, it } from "vitest";
import { detectAnomalies } from "../src/anomalies.js";
import type { Hex, LedgerLine } from "../src/types.js";

const WALLET: Hex = "0x9999000000000000000000000000000000009999";
const VENDOR_A: Hex = "0x123400000000000000000000000000000000abcd";
const VENDOR_B: Hex = "0x567800000000000000000000000000000000ef01";
const VENDOR_C: Hex = "0xdead00000000000000000000000000000000beef";
const LOOKALIKE_A: Hex = "0x123499999999999999999999999999999999abcd";
const LOOKALIKE_B: Hex = "0x5678aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaef01";

let seq = 0;

function line(overrides: Partial<LedgerLine> = {}): LedgerLine {
  seq += 1;
  const blockNumber = overrides.blockNumber ?? seq;
  const logIndex = overrides.logIndex ?? 0;
  const txHash =
    overrides.txHash ?? (`0x${seq.toString(16).padStart(64, "0")}` as Hex);
  return {
    id: overrides.id ?? `${txHash}:${logIndex}`,
    blockNumber,
    timestamp: overrides.timestamp ?? 1_700_000_000 + blockNumber * 10,
    txHash,
    logIndex,
    direction: overrides.direction ?? "out",
    counterparty: overrides.counterparty ?? VENDOR_A,
    amount: overrides.amount ?? 100_000_000n,
    balanceAfter: overrides.balanceAfter ?? 50_000_000_000n,
    via: overrides.via ?? "direct",
    ...(overrides.invoiceId !== undefined
      ? { invoiceId: overrides.invoiceId }
      : {}),
  };
}

describe("detectAnomalies", () => {
  it("returns no flags for empty input", () => {
    expect(detectAnomalies([], WALLET)).toEqual([]);
  });

  it("does not mutate the input array", () => {
    const later = line({ blockNumber: 20, timestamp: 2_000, amount: 250_000_000n });
    const earlier = line({ blockNumber: 10, timestamp: 1_000, amount: 250_000_000n });
    const input = [later, earlier];

    const flags = detectAnomalies(input, WALLET);

    expect(flags).toHaveLength(1);
    expect(input).toEqual([later, earlier]);
    expect(input[0]).toBe(later);
    expect(input[1]).toBe(earlier);
  });

  it("flags repeat_payment runs in time order with formatted amount and shortened address", () => {
    const l1 = line({ blockNumber: 1, timestamp: 1_000, amount: 250_000_000n });
    const l2 = line({ blockNumber: 2, timestamp: 61_000, amount: 250_000_000n });
    // Within 86_400s of l2, even though > 86_400s after l1.
    const l3 = line({ blockNumber: 3, timestamp: 121_000, amount: 250_000_000n });

    const flags = detectAnomalies([l1, l2, l3], WALLET);

    expect(flags).toHaveLength(1);
    expect(flags[0]?.kind).toBe("repeat_payment");
    expect(flags[0]?.severity).toBe("warn");
    expect(flags[0]?.lineIds).toEqual([l1.id, l2.id, l3.id]);
    expect(flags[0]?.message).toContain("250.00 tUSD8");
    expect(flags[0]?.message).toContain("0x1234...abcd");
  });

  it("skips lines with an invoiceId in repeat_payment", () => {
    const paid1 = line({ blockNumber: 1, timestamp: 1_000, amount: 300_000_000n });
    const invoiced = line({
      blockNumber: 2,
      timestamp: 1_100,
      amount: 300_000_000n,
      invoiceId: "INV-100",
    });

    expect(detectAnomalies([paid1, invoiced], WALLET)).toEqual([]);

    const paid3 = line({ blockNumber: 3, timestamp: 1_200, amount: 300_000_000n });
    const flags = detectAnomalies([paid1, invoiced, paid3], WALLET);

    expect(flags).toHaveLength(1);
    expect(flags[0]?.kind).toBe("repeat_payment");
    expect(flags[0]?.lineIds).toEqual([paid1.id, paid3.id]);
  });

  it("emits two flags for two separate repeat_payment runs far apart", () => {
    const a1 = line({ blockNumber: 1, timestamp: 1_000, amount: 200_000_000n });
    const a2 = line({ blockNumber: 2, timestamp: 1_000 + 86_400, amount: 200_000_000n });
    const b1 = line({
      blockNumber: 3,
      timestamp: 1_000 + 86_400 + 86_401,
      amount: 200_000_000n,
    });
    const b2 = line({
      blockNumber: 4,
      timestamp: 1_000 + 86_400 + 86_500,
      amount: 200_000_000n,
    });

    const flags = detectAnomalies([a1, a2, b1, b2], WALLET);

    expect(flags).toHaveLength(2);
    expect(flags[0]?.kind).toBe("repeat_payment");
    expect(flags[0]?.lineIds).toEqual([a1.id, a2.id]);
    expect(flags[1]?.kind).toBe("repeat_payment");
    expect(flags[1]?.lineIds).toEqual([b1.id, b2.id]);
  });

  it("flags split_payment and reports both repeat_payment and split_payment when both apply", () => {
    const s1 = line({ blockNumber: 1, timestamp: 1_000, amount: 4_000_000_000n });
    const s2 = line({ blockNumber: 2, timestamp: 2_000, amount: 4_000_000_000n });
    const s3 = line({ blockNumber: 3, timestamp: 3_000, amount: 4_000_000_000n });

    const flags = detectAnomalies([s1, s2, s3], WALLET);

    expect(flags.map((f) => f.kind)).toEqual(["repeat_payment", "split_payment"]);
    expect(flags[1]?.severity).toBe("warn");
    expect(flags[1]?.lineIds).toEqual([s1.id, s2.id, s3.id]);
    expect(flags[1]?.message).toContain("12000.00 tUSD8");
    expect(flags[1]?.message).toContain("0x1234...abcd");
  });

  it("handles exact threshold boundaries for largeAmount, dustMax, and split_payment", () => {
    // new_payee_large: exact largeAmount (10,000 tUSD8) triggers; 1 base unit below does not.
    const exactLarge = line({
      blockNumber: 1,
      timestamp: 1_000,
      counterparty: VENDOR_A,
      amount: 10_000_000_000n,
    });
    const belowLarge = line({
      blockNumber: 2,
      timestamp: 1_100,
      counterparty: VENDOR_B,
      amount: 9_999_999_999n,
    });
    const secondToB = line({
      blockNumber: 3,
      timestamp: 1_200,
      counterparty: VENDOR_B,
      amount: 25_000_000_000n,
    });

    const largeFlags = detectAnomalies([exactLarge, belowLarge, secondToB], WALLET);
    expect(largeFlags).toHaveLength(1);
    expect(largeFlags[0]?.kind).toBe("new_payee_large");
    expect(largeFlags[0]?.severity).toBe("info");
    expect(largeFlags[0]?.lineIds).toEqual([exactLarge.id]);
    expect(largeFlags[0]?.message).toContain("10000.00 tUSD8");

    // split_payment: 3 lines strictly below largeAmount summing to exact largeAmount at exact window edge.
    const sp1 = line({ blockNumber: 10, timestamp: 10_000, amount: 3_000_000_000n });
    const sp2 = line({
      blockNumber: 11,
      timestamp: 10_000 + 100_000,
      amount: 3_000_000_000n,
    });
    const sp3 = line({
      blockNumber: 12,
      timestamp: 10_000 + 172_800,
      amount: 4_000_000_000n,
    });
    const splitExact = detectAnomalies([sp1, sp2, sp3], WALLET);
    expect(splitExact).toHaveLength(1);
    expect(splitExact[0]?.kind).toBe("split_payment");
    expect(splitExact[0]?.lineIds).toEqual([sp1.id, sp2.id, sp3.id]);

    // split_payment: sum 1 unit below largeAmount does not trigger, nor does a line at largeAmount.
    const spUnder = line({
      blockNumber: 12,
      timestamp: 10_000 + 172_800,
      amount: 3_999_999_999n,
    });
    expect(detectAnomalies([sp1, sp2, spUnder], WALLET)).toEqual([]);

    const atLarge = line({ blockNumber: 20, timestamp: 20_000, amount: 10_000_000_000n });
    const small1 = line({ blockNumber: 21, timestamp: 20_100, amount: 1_000_000_000n });
    const small2 = line({ blockNumber: 22, timestamp: 20_200, amount: 2_000_000_000n });
    expect(
      detectAnomalies([atLarge, small1, small2], WALLET).map((f) => f.kind),
    ).toEqual(["new_payee_large"]);

    // lookalike_dust: exact dustMax (1.00 tUSD8) triggers; dustMax + 1n does not.
    const paid = line({
      blockNumber: 30,
      timestamp: 30_000,
      counterparty: VENDOR_A,
      amount: 50_000_000n,
    });
    const exactDust = line({
      blockNumber: 31,
      timestamp: 30_100,
      direction: "in",
      counterparty: LOOKALIKE_A,
      amount: 1_000_000n,
    });
    const overDust = line({
      blockNumber: 32,
      timestamp: 30_200,
      direction: "in",
      counterparty: LOOKALIKE_A,
      amount: 1_000_001n,
    });

    const dustFlags = detectAnomalies([paid, exactDust, overDust], WALLET);
    expect(dustFlags).toHaveLength(1);
    expect(dustFlags[0]?.kind).toBe("lookalike_dust");
    expect(dustFlags[0]?.severity).toBe("high");
    expect(dustFlags[0]?.lineIds).toEqual([exactDust.id]);
    expect(dustFlags[0]?.message).toContain("1.00 tUSD8");
  });

  it("does not flag dust from an address that was itself paid, nor lookalikes before any matching payment", () => {
    const paidVendor = line({
      blockNumber: 10,
      logIndex: 1,
      timestamp: 1_000,
      counterparty: VENDOR_A,
      amount: 50_000_000n,
    });
    const refundFromVendor = line({
      blockNumber: 11,
      logIndex: 0,
      timestamp: 1_100,
      direction: "in",
      counterparty: VENDOR_A,
      amount: 500_000n,
    });
    const dustBeforePay = line({
      blockNumber: 10,
      logIndex: 0,
      timestamp: 1_000,
      direction: "in",
      counterparty: LOOKALIKE_A,
      amount: 500_000n,
    });

    expect(
      detectAnomalies([paidVendor, refundFromVendor, dustBeforePay], WALLET),
    ).toEqual([]);

    const dustSameBlockAfterPay = line({
      blockNumber: 10,
      logIndex: 2,
      timestamp: 1_000,
      direction: "in",
      counterparty: LOOKALIKE_A,
      amount: 500_000n,
    });

    const flags = detectAnomalies([paidVendor, dustSameBlockAfterPay], WALLET);
    expect(flags).toHaveLength(1);
    expect(flags[0]?.kind).toBe("lookalike_dust");
    expect(flags[0]?.lineIds).toEqual([dustSameBlockAfterPay.id]);
  });

  it("compares addresses case-insensitively across all detectors and mentions both addresses on lookalike_dust", () => {
    const upperPaid: Hex = "0xABCD00000000000000000000000000000000EF12";
    const lowerPaid: Hex = "0xabcd00000000000000000000000000000000ef12";
    const mixedLookalike: Hex = "0xaBcD99999999999999999999999999999999Ef12";

    const p1 = line({
      blockNumber: 1,
      timestamp: 1_000,
      counterparty: upperPaid,
      amount: 250_000_000n,
    });
    const p2 = line({
      blockNumber: 2,
      timestamp: 1_500,
      counterparty: lowerPaid,
      amount: 250_000_000n,
    });
    const selfDustDifferentCase = line({
      blockNumber: 3,
      timestamp: 1_600,
      direction: "in",
      counterparty: lowerPaid,
      amount: 100_000n,
    });
    const poisonDust = line({
      blockNumber: 4,
      timestamp: 1_700,
      direction: "in",
      counterparty: mixedLookalike,
      amount: 250_000n,
    });

    const flags = detectAnomalies(
      [p1, p2, selfDustDifferentCase, poisonDust],
      WALLET,
    );

    expect(flags.map((f) => f.kind)).toEqual(["repeat_payment", "lookalike_dust"]);
    expect(flags[0]?.lineIds).toEqual([p1.id, p2.id]);
    expect(flags[1]?.lineIds).toEqual([poisonDust.id]);
    // Full addresses, so the reader can see the part that differs.
    expect(flags[1]?.message).toContain(mixedLookalike);
    expect(flags[1]?.message).toContain("0.25 tUSD8");
  });

  it("handles unsorted input and sorts returned flags by first line blockNumber then kind", () => {
    const b5Pay = line({
      blockNumber: 5,
      logIndex: 0,
      timestamp: 500,
      counterparty: VENDOR_B,
      amount: 100_000_000n,
    });
    const b10Split0 = line({
      blockNumber: 10,
      logIndex: 0,
      timestamp: 1_000,
      counterparty: VENDOR_A,
      amount: 4_000_000_000n,
    });
    const b10Split1 = line({
      blockNumber: 10,
      logIndex: 1,
      timestamp: 1_000,
      counterparty: VENDOR_A,
      amount: 4_000_000_000n,
    });
    const b10Split2 = line({
      blockNumber: 10,
      logIndex: 2,
      timestamp: 1_000,
      counterparty: VENDOR_A,
      amount: 4_000_000_000n,
    });
    const b10Dust = line({
      blockNumber: 10,
      logIndex: 5,
      timestamp: 1_000,
      direction: "in",
      counterparty: LOOKALIKE_B,
      amount: 100_000n,
    });
    const b50Large = line({
      blockNumber: 50,
      logIndex: 0,
      timestamp: 5_000,
      counterparty: VENDOR_C,
      amount: 15_000_000_000n,
    });

    const shuffled = [
      b50Large,
      b10Dust,
      b10Split2,
      b5Pay,
      b10Split0,
      b10Split1,
    ];

    const flags = detectAnomalies(shuffled, WALLET);

    expect(flags.map((f) => f.kind)).toEqual([
      "lookalike_dust",
      "repeat_payment",
      "split_payment",
      "new_payee_large",
    ]);
    expect(flags[1]?.lineIds).toEqual([b10Split0.id, b10Split1.id, b10Split2.id]);
    expect(flags[2]?.lineIds).toEqual([b10Split0.id, b10Split1.id, b10Split2.id]);
    expect(flags[3]?.lineIds).toEqual([b50Large.id]);
  });

  it("respects custom AnomalyOptions overrides", () => {
    const p1 = line({ blockNumber: 1, timestamp: 1_000, amount: 500_000_000n });
    const p2 = line({ blockNumber: 2, timestamp: 1_020, amount: 500_000_000n });
    const dust = line({
      blockNumber: 3,
      timestamp: 1_030,
      direction: "in",
      counterparty: LOOKALIKE_A,
      amount: 200_000n,
    });

    const flags = detectAnomalies([p1, p2, dust], WALLET, {
      repeatWindowSecs: 10,
      largeAmount: 500_000_000n,
      splitWindowSecs: 30,
      dustMax: 100_000n,
    });

    expect(flags).toHaveLength(1);
    expect(flags[0]?.kind).toBe("new_payee_large");
    expect(flags[0]?.lineIds).toEqual([p1.id]);
  });
});
