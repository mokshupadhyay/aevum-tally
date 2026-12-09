import type { Hex, Invoice } from "./types.js";

/** "12.5" -> 12_500_000n. At most 6 decimals; anything else is an error, never a silent rounding. */
export function parseTusd8(text: string): bigint {
  const m = /^(\d+)(?:\.(\d{1,6}))?$/.exec(text.trim());
  if (!m) throw new Error(`Not a tUSD8 amount: "${text}"`);
  return BigInt(m[1]!) * 1_000_000n + BigInt((m[2] ?? "").padEnd(6, "0") || "0");
}

/** Split one CSV line, honouring "quoted, cells" and "" escapes. */
function cells(line: string): string[] {
  const out: string[] = [];
  let cur = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!;
    if (quoted) {
      if (c === '"' && line[i + 1] === '"') { cur += '"'; i++; }
      else if (c === '"') quoted = false;
      else cur += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") { out.push(cur); cur = ""; }
    else cur += c;
  }
  out.push(cur);
  return out.map((s) => s.trim());
}

/**
 * Invoices from CSV with the header `id,payee,amount[,due]`; `due` is an ISO date (2026-12-31).
 * Bad rows throw with the row number, so a typo in a payee address is never silently skipped.
 */
export function parseInvoicesCsv(csv: string): Invoice[] {
  const rows = csv.split(/\r?\n/).filter((l) => l.trim() !== "");
  const head = cells(rows[0] ?? "").map((h) => h.toLowerCase());
  const col = (name: string) => head.indexOf(name);
  const [iId, iPayee, iAmount, iDue] = [col("id"), col("payee"), col("amount"), col("due")];
  if (iId < 0 || iPayee < 0 || iAmount < 0) throw new Error("Invoice CSV needs a header with id, payee and amount");
  const seen = new Set<string>();
  return rows.slice(1).map((line, n) => {
    const c = cells(line);
    const row = n + 2;
    const id = c[iId] ?? "";
    const payee = c[iPayee] ?? "";
    if (!id) throw new Error(`Row ${row}: missing id`);
    if (seen.has(id)) throw new Error(`Row ${row}: duplicate invoice id "${id}"`);
    seen.add(id);
    if (!/^0x[0-9a-fA-F]{40}$/.test(payee)) throw new Error(`Row ${row}: payee is not an address: "${payee}"`);
    const inv: Invoice = { id, payee: payee as Hex, amount: parseTusd8(c[iAmount] ?? "") };
    const due = iDue >= 0 ? c[iDue] : "";
    if (due) {
      const t = Date.parse(`${due}T23:59:59Z`);
      if (Number.isNaN(t)) throw new Error(`Row ${row}: bad due date "${due}"`);
      inv.dueBy = Math.floor(t / 1000);
    }
    return inv;
  });
}
