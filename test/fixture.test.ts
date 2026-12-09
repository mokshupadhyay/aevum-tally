import { describe, expect, it } from "vitest";
import { demoInvoicesCsv, demoStatement } from "../src/demoFixture.js";
import { parseInvoicesCsv } from "../src/invoices.js";
import { verifyStatement } from "../src/statement.js";

describe("synthetic demo fixture", () => {
  const s = demoStatement();
  it("raises every kind of flag the demo talks about", () => {
    const kinds = new Set(s.flags.map((f) => f.kind));
    for (const k of ["duplicate_invoice_payment", "overpayment", "unpaid_invoice", "repeat_payment", "split_payment", "lookalike_dust", "new_payee_large"])
      expect(kinds, `missing ${k}`).toContain(k);
  });
  it("has a verifying export and a closing balance that matches its lines", () => {
    expect(verifyStatement(s, s.root).ok).toBe(true);
    expect(BigInt(s.lines.at(-1)!.balanceAfter)).toBe(BigInt(s.closingBalance));
  });
  it("round-trips its invoices through the CSV reader", () => {
    expect(parseInvoicesCsv(demoInvoicesCsv)).toHaveLength(4);
  });
});
