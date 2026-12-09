import { describe, expect, it } from "vitest";
import { renderMarkdown } from "../src/markdown.js";
import type { ExportLine, StatementExport } from "../src/statement.js";
import type { Flag, Hex } from "../src/types.js";

const WALLET: Hex = "0x1111111111111111111111111111111111111111";
const OTHER: Hex = "0x2222222222222222222222222222222222222222";
const THIRD: Hex = "0x3333333333333333333333333333333333333333";
const TX_A: Hex = "0xaaaa000000000000000000000000000000000001";
const TX_B: Hex = "0xbbbb000000000000000000000000000000000002";
const ROOT: Hex = "0x1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdef";

interface LineOverrides {
  id: string;
  txHash: Hex;
  logIndex: number;
  blockNumber: number;
  direction: "in" | "out";
  counterparty: Hex;
  amount: string;
  balanceAfter: string;
  via?: "direct" | "authorization";
  invoiceId?: string;
}

function line(over: LineOverrides): ExportLine {
  const out: ExportLine = {
    id: over.id,
    blockNumber: over.blockNumber,
    timestamp: 1_700_000_000,
    txHash: over.txHash,
    logIndex: over.logIndex,
    direction: over.direction,
    counterparty: over.counterparty,
    amount: over.amount,
    balanceAfter: over.balanceAfter,
    via: over.via ?? "direct",
  };
  if (over.invoiceId !== undefined) {
    out.invoiceId = over.invoiceId;
  }
  return out;
}

function statement(over: {
  lines?: ExportLine[];
  flags?: Flag[];
  openingBalance?: string;
  closingBalance?: string;
}): StatementExport {
  const lines = over.lines ?? [];
  return {
    version: 1,
    wallet: WALLET,
    fromBlock: 100,
    toBlock: 200,
    generatedAt: 1_700_000_000,
    openingBalance: over.openingBalance ?? "0",
    closingBalance: over.closingBalance ?? "0",
    lines,
    lineHashes: lines.map(() => ROOT),
    root: ROOT,
    flags: over.flags ?? [],
  };
}

describe("renderMarkdown", () => {
  it("renders an empty statement", () => {
    const md = renderMarkdown(statement({}));

    expect(md.startsWith(`# Statement for ${WALLET}\n`)).toBe(true);
    expect(md).toContain(
      "Blocks 100 to 200, generated 2023-11-14T22:13:20.000Z.",
    );
    expect(md).toContain("## Summary");
    expect(md).toContain("| Opening balance | 0.00 tUSD8 |");
    expect(md).toContain("| Closing balance | 0.00 tUSD8 |");
    expect(md).toContain("| Payments (count) | 0 |");
    expect(md).toContain("| Payments in (count) | 0 |");
    expect(md).toContain("| Payments out (count) | 0 |");
    expect(md).toContain("| Total in | 0.00 tUSD8 |");
    expect(md).toContain("| Total out | 0.00 tUSD8 |");
    expect(md).toContain("| Flags (count) | 0 |");
    expect(md).toContain("## Flags\n\nNo flags.");
    expect(md).toContain(`\`${ROOT}\``);
    expect(md).toMatch(/changes the root/);
    expect(md.endsWith("\n")).toBe(true);
  });

  it("orders flags high, warn, info and links each line id", () => {
    const lines = [
      line({
        id: `${TX_A}:1`,
        txHash: TX_A,
        logIndex: 1,
        blockNumber: 110,
        direction: "out",
        counterparty: OTHER,
        amount: "5000000",
        balanceAfter: "5000000",
      }),
      line({
        id: `${TX_A}:2`,
        txHash: TX_A,
        logIndex: 2,
        blockNumber: 120,
        direction: "in",
        counterparty: THIRD,
        amount: "2000000",
        balanceAfter: "7000000",
        via: "authorization",
      }),
      line({
        id: `${TX_B}:0`,
        txHash: TX_B,
        logIndex: 0,
        blockNumber: 130,
        direction: "out",
        counterparty: OTHER,
        amount: "12500000",
        balanceAfter: "-5500000",
        invoiceId: "INV-7",
      }),
    ];
    const flags: Flag[] = [
      {
        kind: "unmatched_payment",
        severity: "warn",
        lineIds: [`${TX_B}:0`],
        message: "Payment has no matching invoice.",
      },
      {
        kind: "duplicate_invoice_payment",
        severity: "high",
        lineIds: [`${TX_A}:1`, `${TX_A}:2`],
        invoiceId: "INV-7",
        message: "Invoice INV-7 was paid twice.",
      },
    ];

    const md = renderMarkdown(statement({ lines, flags }));
    const flagsSection = md.slice(md.indexOf("## Flags"), md.indexOf("## Ledger"));

    expect(flagsSection).toContain("| Severity | What happened | Lines |");
    expect(flagsSection.indexOf("| high |")).toBeGreaterThan(-1);
    expect(flagsSection.indexOf("| warn |")).toBeGreaterThan(-1);
    expect(flagsSection.indexOf("| high |")).toBeLessThan(
      flagsSection.indexOf("| warn |"),
    );
    // Each line id becomes a link to its transaction, with the logIndex in the text.
    expect(flagsSection).toContain(
      `[0xaaaa...0001:1](https://explorer-test.qday.info/tx/${TX_A})`,
    );
    expect(flagsSection).toContain(
      `[0xaaaa...0001:2](https://explorer-test.qday.info/tx/${TX_A})`,
    );
    expect(flagsSection).toContain("<br>");
    // Ledger rows keep the given order.
    const ledger = md.slice(md.indexOf("## Ledger"));
    expect(ledger.indexOf("| 110 | out |")).toBeLessThan(
      ledger.indexOf("| 120 | in |"),
    );
    expect(ledger.indexOf("| 120 | in |")).toBeLessThan(
      ledger.indexOf("| 130 | out |"),
    );
  });

  it("escapes pipes and angle brackets in invoice ids", () => {
    const md = renderMarkdown(
      statement({
        lines: [
          line({
            id: `${TX_A}:0`,
            txHash: TX_A,
            logIndex: 0,
            blockNumber: 111,
            direction: "out",
            counterparty: OTHER,
            amount: "1000000",
            balanceAfter: "0",
            invoiceId: "INV-1|7<b>",
          }),
        ],
        flags: [
          {
            kind: "overpayment",
            severity: "info",
            lineIds: [`${TX_A}:0`],
            message: "Paid | more than <script>billed</script>",
          },
        ],
      }),
    );

    expect(md).toContain("INV-1\\|7&lt;b&gt;");
    expect(md).toContain("Paid \\| more than &lt;script&gt;");
    expect(md).not.toContain("<b>");
    expect(md).not.toContain("<script>");
    // The table cells must not gain extra columns.
    const ledgerRow = md
      .split("\n")
      .find((row) => row.includes("INV-1"));
    expect(ledgerRow?.split(" | ").length).toBe(7);
  });

  it("honours the explorer option", () => {
    const md = renderMarkdown(
      statement({
        lines: [
          line({
            id: `${TX_B}:4`,
            txHash: TX_B,
            logIndex: 4,
            blockNumber: 150,
            direction: "in",
            counterparty: THIRD,
            amount: "1000000",
            balanceAfter: "1000000",
          }),
        ],
        flags: [
          {
            kind: "lookalike_dust",
            severity: "warn",
            lineIds: [`${TX_B}:4`],
            message: "Dust from an address that looks like a payee.",
          },
        ],
      }),
      { explorer: "https://scan.example/" },
    );

    expect(md).toContain("\](https://scan.example/tx/");
    expect(md).toContain("\](https://scan.example/address/");
    expect(md).not.toContain("explorer-test.qday.info");
    expect(md).not.toContain("scan.example//");
  });

  it("computes totals and counts", () => {
    const md = renderMarkdown(
      statement({
        lines: [
          line({
            id: `${TX_A}:0`,
            txHash: TX_A,
            logIndex: 0,
            blockNumber: 110,
            direction: "in",
            counterparty: OTHER,
            amount: "30000000",
            balanceAfter: "30000000",
          }),
          line({
            id: `${TX_A}:1`,
            txHash: TX_A,
            logIndex: 1,
            blockNumber: 111,
            direction: "out",
            counterparty: THIRD,
            amount: "12500000",
            balanceAfter: "17500000",
            via: "authorization",
          }),
          line({
            id: `${TX_B}:0`,
            txHash: TX_B,
            logIndex: 0,
            blockNumber: 112,
            direction: "in",
            counterparty: OTHER,
            amount: "2500000",
            balanceAfter: "20000000",
          }),
        ],
        openingBalance: "0",
        closingBalance: "20000000",
      }),
    );

    expect(md).toContain("| Opening balance | 0.00 tUSD8 |");
    expect(md).toContain("| Closing balance | 20.00 tUSD8 |");
    expect(md).toContain("| Payments (count) | 3 |");
    expect(md).toContain("| Payments in (count) | 2 |");
    expect(md).toContain("| Payments out (count) | 1 |");
    expect(md).toContain("| Total in | 32.50 tUSD8 |");
    expect(md).toContain("| Total out | 12.50 tUSD8 |");
    expect(md).toContain(
      `[0x3333...3333](https://explorer-test.qday.info/address/${THIRD})`,
    );
    expect(md).toContain("| gasless |");
    expect(md).toContain("| direct |");
    expect(md.endsWith("\n")).toBe(true);
  });
});

describe("renderMarkdown with a tampered statement file", () => {
  const base = (): StatementExport => ({
    version: 1, wallet: "0x1111111111111111111111111111111111111111", fromBlock: 1, toBlock: 2, generatedAt: 1_800_000_000,
    openingBalance: "0", closingBalance: "0", lines: [], lineHashes: [], root: `0x${"0".repeat(64)}`, flags: [],
  });
  it("does not let a hostile address or tx id break out of a link", () => {
    const exp = base();
    exp.lines = [{ id: "0xabc)[x](javascript:alert(1)):0", blockNumber: 1, timestamp: 1, txHash: "0xabc", logIndex: 0, direction: "out",
      counterparty: "0xdead)[evil](https://evil.example)" as `0x${string}`, amount: "1", balanceAfter: "0", via: "direct" }];
    exp.flags = [{ kind: "repeat_payment", severity: "warn", lineIds: ["0xabc)[x](javascript:alert(1)):0"], message: "m" }];
    const md = renderMarkdown(exp);
    expect(md).not.toContain("](https://evil.example)");
    expect(md).not.toContain("](javascript:");
  });
  it("escapes HTML in the wallet heading and survives a bad timestamp", () => {
    const exp = base();
    exp.wallet = "0x<script>alert(1)</script>" as `0x${string}`;
    exp.generatedAt = Number.NaN;
    const md = renderMarkdown(exp);
    expect(md).not.toContain("<script>");
    expect(md).toContain("an unknown time");
  });
});

