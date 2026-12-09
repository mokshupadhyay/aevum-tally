import { fmt } from "./ledger.js";
import type { ExportLine, StatementExport } from "./statement.js";
import type { Flag, Severity } from "./types.js";

export interface MarkdownOptions {
  /** Base explorer URL; defaults to https://explorer-test.qday.info */
  explorer?: string;
}

const DEFAULT_EXPLORER = "https://explorer-test.qday.info";
// A statement file can be edited by anyone, so only well-formed hex is allowed into a link.
const HEX = /^0x[0-9a-fA-F]+$/;
const SEVERITY_ORDER: readonly Severity[] = ["high", "warn", "info"];

/** Cell-safe text: no pipes, newlines, angle brackets, or link/code syntax. */
function escapeCell(value: string): string {
  return value
    .replace(/\\/g, "\\\\")
    .replace(/\r\n|\r|\n/g, " ")
    .replace(/\|/g, "\\|")
    .replace(/[[\]()`]/g, "\\$&") // no link or code syntax from untrusted text
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

/** 0x1234...abcd */
function shorten(value: string): string {
  if (value.length <= 12) {
    return value;
  }
  return `${value.slice(0, 6)}...${value.slice(-4)}`;
}

function money(raw: string): string {
  return `${fmt(BigInt(raw))} tUSD8`;
}

function tableRow(cells: readonly string[]): string {
  return `| ${cells.join(" | ")} |`;
}

function table(headers: readonly string[], rows: readonly string[][]): string[] {
  const lines: string[] = [];
  lines.push(tableRow(headers));
  lines.push(`| ${headers.map(() => "---").join(" | ")} |`);
  for (const row of rows) {
    lines.push(tableRow(row));
  }
  return lines;
}

/** `0xabc...:3` linked to the transaction that produced the line. */
function lineLink(id: string, explorer: string): string {
  const colon = id.indexOf(":");
  const txHash = colon === -1 ? id : id.slice(0, colon);
  const logIndex = colon === -1 ? "" : id.slice(colon + 1);
  const text = logIndex === "" ? shorten(txHash) : `${shorten(txHash)}:${logIndex}`;
  if (!HEX.test(txHash)) return escapeCell(id);
  return `[${escapeCell(text)}](${explorer}/tx/${txHash})`;
}

function counterpartyCell(address: string, explorer: string): string {
  if (!HEX.test(address)) return escapeCell(address);
  return `[${escapeCell(shorten(address))}](${explorer}/address/${address})`;
}

function severityRank(severity: Severity): number {
  const index = SEVERITY_ORDER.indexOf(severity);
  return index === -1 ? SEVERITY_ORDER.length : index;
}

function sortFlags(flags: readonly Flag[]): Flag[] {
  // Stable: Array.prototype.sort is stable, so order within a severity is kept.
  return [...flags].sort((a, b) => severityRank(a.severity) - severityRank(b.severity));
}

function summaryRows(exp: StatementExport): string[][] {
  let inCount = 0;
  let outCount = 0;
  let totalIn = 0n;
  let totalOut = 0n;
  for (const line of exp.lines) {
    const amount = BigInt(line.amount);
    if (line.direction === "in") {
      inCount += 1;
      totalIn += amount;
    } else {
      outCount += 1;
      totalOut += amount;
    }
  }
  return [
    ["Opening balance", money(exp.openingBalance)],
    ["Closing balance", money(exp.closingBalance)],
    ["Payments (count)", String(exp.lines.length)],
    ["Payments in (count)", String(inCount)],
    ["Payments out (count)", String(outCount)],
    ["Total in", `${fmt(totalIn)} tUSD8`],
    ["Total out", `${fmt(totalOut)} tUSD8`],
    ["Flags (count)", String(exp.flags.length)],
  ];
}

function flagRows(exp: StatementExport, explorer: string): string[][] {
  return sortFlags(exp.flags).map((flag) => {
    const links = flag.lineIds.map((id) => lineLink(id, explorer));
    return [
      escapeCell(flag.severity),
      escapeCell(flag.message),
      links.length === 0 ? "-" : links.join("<br>"),
    ];
  });
}

function ledgerRows(exp: StatementExport, explorer: string): string[][] {
  return exp.lines.map((line: ExportLine) => {
    const invoice =
      line.invoiceId === undefined ? "-" : escapeCell(line.invoiceId);
    return [
      String(line.blockNumber),
      escapeCell(line.direction),
      counterpartyCell(line.counterparty, explorer),
      money(line.amount),
      money(line.balanceAfter),
      invoice,
      line.via === "authorization" ? "gasless" : "direct",
    ];
  });
}

export function renderMarkdown(exp: StatementExport, opts?: MarkdownOptions): string {
  const explorer = (opts?.explorer ?? DEFAULT_EXPLORER).replace(/\/+$/, "");
  const when = new Date(exp.generatedAt * 1000);
  const generated = Number.isNaN(when.getTime()) ? "an unknown time" : when.toISOString();
  const out: string[] = [];

  out.push(`# Statement for ${escapeCell(exp.wallet)}`);
  out.push("");
  out.push(`Blocks ${exp.fromBlock} to ${exp.toBlock}, generated ${generated}.`);
  out.push("");

  out.push("## Summary");
  out.push("");
  out.push(...table(["Item", "Value"], summaryRows(exp)));
  out.push("");

  out.push("## Flags");
  out.push("");
  if (exp.flags.length === 0) {
    out.push("No flags.");
  } else {
    out.push(...table(["Severity", "What happened", "Lines"], flagRows(exp, explorer)));
  }
  out.push("");

  out.push("## Ledger");
  out.push("");
  if (exp.lines.length === 0) {
    out.push("No lines.");
  } else {
    out.push(
      ...table(
        ["Block", "Dir", "Counterparty", "Amount", "Balance", "Invoice", "Via"],
        ledgerRows(exp, explorer),
      ),
    );
  }
  out.push("");

  out.push("## Fingerprint");
  out.push("");
  out.push(HEX.test(exp.root) ? `\`${exp.root}\`` : escapeCell(exp.root));
  out.push("");
  out.push(
    "Any edit to a line changes the root, so a root that matches the anchored value proves the lines were not edited.",
  );

  return `${out.join("\n")}\n`;
}
