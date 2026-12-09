import { fmt } from "./ledger.js";
import type { Flag, Hex, Invoice, LedgerLine } from "./types.js";

export interface ReconcileOptions {
  /** Allowed difference, in base units, for a payment to still match an invoice. Default 0n (exact). */
  toleranceUnits?: bigint;
  /** "now" in unix seconds, to decide whether an invoice is past due. */
  now: number;
}

export interface Match { invoiceId: string; lineId: string }

export interface ReconcileResult {
  lines: LedgerLine[];
  matches: Match[];
  flags: Flag[];
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const short = (a: Hex) => `${a.slice(0, 6)}...${a.slice(-4)}`;
const abs = (n: bigint) => (n < 0n ? -n : n);
const DAY = 86_400;
const cmp = (a: bigint, b: bigint) => (a < b ? -1 : a > b ? 1 : 0);

export function reconcile(lines: LedgerLine[], invoices: Invoice[], opts: ReconcileOptions): ReconcileResult {
  const tol = opts.toleranceUnits ?? 0n;
  const out = lines.map((l) => ({ ...l }));
  const order = out
    .map((l, i) => ({ l, i }))
    .sort((a, b) => a.l.blockNumber - b.l.blockNumber || a.l.logIndex - b.l.logIndex);
  const paid = new Set<string>(); // invoice ids already matched
  const matches: Match[] = [];
  const flags: Flag[] = [];

  const forPayee = (payee: Hex) => invoices.filter((inv) => same(inv.payee, payee));
  const dueKey = (inv: Invoice) => inv.dueBy ?? Number.POSITIVE_INFINITY;

  for (const { l } of order) {
    if (l.direction !== "out") continue;
    const mine = forPayee(l.counterparty);
    const near = (inv: Invoice) => abs(inv.amount - l.amount) <= tol;

    // 1. an unpaid invoice of about this size: exact first, then nearest, then earliest due
    const open = mine
      .filter((inv) => !paid.has(inv.id) && near(inv))
      .sort((a, b) => cmp(abs(a.amount - l.amount), abs(b.amount - l.amount)) || dueKey(a) - dueKey(b));
    const hit = open[0];
    if (hit) {
      paid.add(hit.id);
      l.invoiceId = hit.id;
      matches.push({ invoiceId: hit.id, lineId: l.id });
      continue;
    }

    // 2. the same size as an invoice that was already paid: a second payment
    const again = mine.find((inv) => paid.has(inv.id) && near(inv));
    if (again) {
      flags.push({
        kind: "duplicate_invoice_payment", severity: "high", lineIds: [l.id], invoiceId: again.id,
        message: `Invoice ${again.id} (${fmt(again.amount)} tUSD8) was already paid, and ${fmt(l.amount)} tUSD8 went to ${short(l.counterparty)} again.`,
      });
      continue;
    }

    // 3. exactly one open invoice for this payee, but a different amount
    const openAny = mine.filter((inv) => !paid.has(inv.id));
    if (openAny.length === 1) {
      const inv = openAny[0]!;
      paid.add(inv.id);
      l.invoiceId = inv.id;
      matches.push({ invoiceId: inv.id, lineId: l.id });
      const over = l.amount > inv.amount;
      flags.push({
        kind: over ? "overpayment" : "underpayment", severity: "warn", lineIds: [l.id], invoiceId: inv.id,
        message: `Invoice ${inv.id} was ${over ? "overpaid" : "underpaid"} by ${fmt(abs(l.amount - inv.amount))} tUSD8 (${fmt(l.amount)} paid, ${fmt(inv.amount)} due).`,
      });
      continue;
    }

    // 4. nothing to explain this payment
    flags.push({
      kind: "unmatched_payment", severity: "info", lineIds: [l.id],
      message: `${fmt(l.amount)} tUSD8 sent to ${short(l.counterparty)} matches no invoice.`,
    });
  }

  for (const inv of invoices) {
    if (paid.has(inv.id) || inv.dueBy === undefined || inv.dueBy >= opts.now) continue;
    const days = Math.floor((opts.now - inv.dueBy) / DAY);
    flags.push({
      kind: "unpaid_invoice", severity: "warn", lineIds: [], invoiceId: inv.id,
      message: `Invoice ${inv.id} (${fmt(inv.amount)} tUSD8 to ${short(inv.payee)}) is ${days} day${days === 1 ? "" : "s"} overdue and unpaid.`,
    });
  }
  return { lines: out, matches, flags };
}
