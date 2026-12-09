import { describe, expect, it } from "vitest";
import { invoicesCsv, recipient, scenario } from "../src/demoScenario.js";
import { parseInvoicesCsv } from "../src/invoices.js";
import { buildStatement } from "../src/pipeline.js";
import type { Hex, Transfer } from "../src/types.js";

const ME = "0x1111111111111111111111111111111111111111" as Hex;

describe("on-chain demo scenario", () => {
  const sc = scenario(1_000_000n);
  // Replay the steps as transfers, 20 seconds apart, the way the script will send them.
  const rows: Transfer[] = sc.steps.map((s, i) => ({
    blockNumber: 100 + i * 20, timestamp: 1_800_000_000 + i * 20, txHash: `0x${(i + 1).toString(16).padStart(64, "0")}` as Hex,
    logIndex: 0, from: ME, to: s.to, amount: s.amount, via: "direct",
  }));
  const st = buildStatement({
    wallet: ME, transfers: rows, fromBlock: 1, toBlock: 1000, invoices: sc.invoices, closingBalance: 0n, now: 1_800_100_000,
    anomalyOptions: { largeAmount: sc.large },
  });
  const kinds = new Set(st.flags.map((f) => f.kind));

  it("raises each flag the video explains, from real-looking payments", () => {
    for (const k of ["duplicate_invoice_payment", "overpayment", "split_payment", "repeat_payment", "new_payee_large", "unpaid_invoice"])
      expect(kinds, `missing ${k}`).toContain(k);
  });
  it("matches the clean payment and does not call it a problem", () => {
    expect(st.lines[0]!.invoiceId).toBe("INV-1");
    expect(st.flags.some((f) => f.lineIds.includes(st.lines[0]!.id) && f.severity !== "info")).toBe(false);
  });
  it("needs only 16.2 tUSD8 at unit 1, and scales down", () => {
    expect(sc.total).toBe(16_200_000n);
    expect(scenario(100_000n).total).toBe(1_620_000n);
  });
  it("uses stable recipients and a CSV the reader accepts", () => {
    expect(recipient("cafe")).toBe(recipient("cafe"));
    expect(recipient("cafe")).not.toBe(recipient("supplier-a"));
    expect(parseInvoicesCsv(invoicesCsv(sc.invoices))).toHaveLength(3);
  });
});
