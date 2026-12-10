import { checkAnchor, findAnchor } from "../src/anchor.js";
import { balanceAt, headBlock, scanTransfers } from "../src/chain.js";
import { parseInvoicesCsv, parseTusd8 } from "../src/invoices.js";
import { fmt } from "../src/ledger.js";
import { buildStatement } from "../src/pipeline.js";
import { renderMarkdown } from "../src/markdown.js";
import { exportStatement, toCsv, verifyStatement, type StatementExport } from "../src/statement.js";
import { EXPLORER, type Flag, type Hex } from "../src/types.js";
import { anchorStatement, cfg, connect, plainError, readClient, retractStatement } from "./wallet.js";

// All page text goes in through textContent, never innerHTML: invoice ids and addresses are untrusted input.
type Kid = Node | string | null | undefined;
function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Record<string, string> = {}, ...kids: Kid[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) k === "class" ? (el.className = v) : el.setAttribute(k, v);
  for (const k of kids) if (k != null) el.append(k);
  return el;
}
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;
const isAddr = (s: string): s is Hex => /^0x[0-9a-fA-F]{40}$/.test(s);
const link = (path: string, text: string) => h("a", { href: `${EXPLORER}/${path}`, target: "_blank", rel: "noopener noreferrer" }, text);
const clear = (el: HTMLElement) => el.replaceChildren();

function download(name: string, text: string, type: string) {
  const a = h("a", { href: URL.createObjectURL(new Blob([text], { type })), download: name });
  document.body.append(a); a.click(); a.remove();
}

function renderFlags(box: HTMLElement, flags: Flag[], payments: number) {
  if (payments === 0) { box.append(h("h3", {}, "No payments in this range"), h("p", { class: "muted" }, "Try more blocks, or an earlier \"up to block\".")); return; }
  box.append(h("h3", {}, flags.length ? `${flags.length} finding${flags.length === 1 ? "" : "s"}, most serious first` : "Nothing suspicious found"));
  if (!flags.length) box.append(h("p", { class: "muted" }, "No repeats, split payments, look-alike senders, or invoice mismatches in this range."));
  const rank = { high: 0, warn: 1, info: 2 } as const;
  for (const f of [...flags].sort((x, y) => rank[x.severity] - rank[y.severity])) box.append(h("div", { class: `flag ${f.severity}` }, h("b", {}, f.severity.toUpperCase()), ` ${f.message}`));
}


/** Review first, sign second: shows exactly what will be written, and only a second click opens the wallet. */
function reviewThenSend(box: HTMLElement, lines: string[], label: string, act: (account: Hex) => Promise<{ hash: Hex; url: string }>) {
  const status = h("div", { class: "muted" });
  const go = h("button", {}, label);
  go.onclick = async () => {
    go.disabled = true; clear(status);
    try {
      status.textContent = "Open your wallet and confirm…";
      const account = await connect();
      const r = await act(account);
      clear(status); status.append(h("div", { class: "flag ok" }, h("b", {}, "DONE"), " ", h("a", { href: r.url, target: "_blank", rel: "noopener noreferrer" }, `View transaction ${short(r.hash)}`)));
    } catch (e) { clear(status); status.append(h("p", { class: "err" }, plainError(e))); go.disabled = false; }
  };
  box.append(h("div", { class: "review" }, h("b", {}, "Review before you sign"), ...lines.map((l) => h("div", {}, l)), h("div", { class: "row" }, go), status));
}

function renderAnchorPanel(box: HTMLElement, exp: StatementExport) {
  const panel = h("div", { id: "anchor-panel" }, h("h3", {}, "Anchor on chain (optional)"),
    h("p", { class: "muted" }, "Writes this fingerprint to a StatementAnchor contract so anyone can prove the statement was not changed later. Needs a browser wallet, a little tQDAY for gas, and Aevum Testnet. The first anchor for a wallet and root is final."));
  const input = h("input", { id: "anchor-contract", placeholder: "StatementAnchor contract 0x…", autocomplete: "off", spellcheck: "false", value: cfg().anchorContract ?? "" });
  const review = h("div");
  const start = h("button", { class: "alt" }, "Review anchor");
  start.onclick = () => {
    clear(review);
    const c = input.value.trim();
    if (!isAddr(c)) { review.append(h("p", { class: "err" }, "Enter the StatementAnchor contract address (0x and 40 hex characters).")); return; }
    reviewThenSend(review, [`Write root ${exp.root}`, `for wallet ${exp.wallet}`, `${exp.lines.length} lines, blocks ${exp.fromBlock} to ${exp.toBlock}`, `to contract ${c} on Aevum Testnet (chain 44005)`], "Confirm in wallet", (a) => anchorStatement(a, c, exp));
  };
  panel.append(input, h("div", { class: "row" }, start), review);
  box.append(panel);
}

function renderStatement(box: HTMLElement, exp: StatementExport) {
  clear(box);
  const stat = (label: string, value: string) => h("div", { class: "stat" }, h("div", { class: "num" }, value), h("div", { class: "muted" }, label));
  box.append(h("div", { class: "stats" },
    stat("opening balance", `${fmt(BigInt(exp.openingBalance))} tUSD8`),
    stat("closing balance", `${fmt(BigInt(exp.closingBalance))} tUSD8`),
    stat("payments", String(exp.lines.length)),
    stat("to look at", String(exp.flags.filter((f) => f.severity !== "info").length)),
    stat("notes", String(exp.flags.filter((f) => f.severity === "info").length))));
  renderFlags(box, exp.flags, exp.lines.length);

  const wallet = exp.wallet;
  const head = h("tr", {}, ...["Block", "", "Counterparty", "Amount", "Balance", "Invoice", "Via"].map((t) => h("th", {}, t)));
  const body = h("tbody");
  const flagged = new Set(exp.flags.flatMap((f) => f.lineIds));
  for (const l of exp.lines) {
    body.append(h("tr", { class: flagged.has(l.id) ? "hot" : "" },
      h("td", {}, link(`tx/${l.txHash}`, String(l.blockNumber))),
      h("td", {}, l.direction === "in" ? "in" : "out"),
      h("td", {}, link(`address/${l.counterparty}`, short(l.counterparty))),
      h("td", { class: "r" }, fmt(BigInt(l.amount))),
      h("td", { class: "r" }, fmt(BigInt(l.balanceAfter))),
      h("td", {}, l.invoiceId ?? ""),
      h("td", { class: "muted" }, l.via === "authorization" ? "gasless" : "direct")));
  }
  box.append(h("h3", {}, `Ledger for ${short(wallet)}`), h("div", { class: "scroll" }, h("table", {}, h("thead", {}, head), body)));
  box.append(h("h3", {}, "Fingerprint of this statement"),
    h("p", {}, "Each line is hashed and the hashes are folded into one root. If anyone edits a line later, the root no longer matches."),
    h("code", { class: "root" }, exp.root),
    h("div", { class: "row" },
      h("button", { id: "dl-json" }, "Download statement.json"),
      h("button", { id: "dl-csv", class: "alt" }, "Download CSV"),
      h("button", { id: "dl-md", class: "alt" }, "Download audit report (.md)")));
  $("dl-json").onclick = () => download("statement.json", JSON.stringify(exp, null, 2), "application/json");
  $("dl-md").onclick = () => download("report.md", renderMarkdown(exp), "text/markdown");
  $("dl-csv").onclick = () => download("statement.csv", toCsv(exp), "text/csv");
  renderAnchorPanel(box, exp);
}

async function onBuild() {
  const out = $("build-out");
  const btn = $<HTMLButtonElement>("build-go");
  const wallet = $<HTMLInputElement>("wallet").value.trim();
  const blocks = Math.min(Math.max(Number($<HTMLInputElement>("blocks").value) || 5000, 1), 60_000);
  clear(out);
  if (!isAddr(wallet)) { out.append(h("p", { class: "err" }, "Enter a wallet address that starts with 0x and has 40 hex characters.")); return; }
  btn.disabled = true;
  const status = h("p", { class: "muted" }, "Reading the chain…");
  out.append(status);
  try {
    const invoices = parseInvoicesCsv($<HTMLTextAreaElement>("invoices").value.trim() ? $<HTMLTextAreaElement>("invoices").value : "id,payee,amount");
    const client = readClient();
    const head = await headBlock(client);
    const wanted = Number($<HTMLInputElement>("toblock").value);
    const toBlock = wanted > 0 ? Math.min(wanted, head) : head;
    const fromBlock = Math.max(0, toBlock - blocks + 1);
    const closing = await balanceAt(client, wallet, toBlock);
    if (closing === undefined) throw new Error("The node would not return this wallet's balance.");
    const openingOnChain = fromBlock > 0 ? await balanceAt(client, wallet, fromBlock - 1) : 0n;
    const transfers = await scanTransfers(client, { fromBlock, toBlock, onProgress: (d, t) => (status.textContent = `Reading the chain… ${d}/${t} windows`) });
    const s = buildStatement({ wallet, transfers, fromBlock, toBlock, invoices, closingBalance: closing, openingBalanceOnChain: openingOnChain, now: Math.floor(Date.now() / 1000), anomalyOptions: { largeAmount: parseTusd8($<HTMLInputElement>("large").value || "10000") } });
    renderStatement(out, exportStatement(s));
  } catch (e) {
    clear(out); out.append(h("p", { class: "err" }, (e as Error).message));
  } finally { btn.disabled = false; }
}

async function onVerify() {
  const out = $("verify-out");
  clear(out);
  let exp: StatementExport;
  try { exp = JSON.parse($<HTMLTextAreaElement>("stmt").value) as StatementExport; }
  catch { out.append(h("p", { class: "err" }, "That is not valid JSON. Paste the contents of statement.json.")); return; }
  const contract = $<HTMLInputElement>("contract").value.trim();
  let anchoredRoot: Hex | undefined;
  let retractPanel: HTMLElement | undefined;
  if (contract) {
    if (!isAddr(contract)) { out.append(h("p", { class: "err" }, "The contract must be an address.")); return; }
    try {
      const a = await findAnchor(readClient(), contract, exp);
      if (!a) { out.append(h("div", { class: "flag high" }, h("b", {}, "NOT ANCHORED"), " This wallet and root are not recorded on that contract.")); return; }
      out.append(h("p", {}, `Anchored by ${short(a.anchorer)} on ${new Date(a.anchoredAt * 1000).toUTCString()}, blocks ${a.fromBlock}–${a.toBlock}, ${a.lineCount} lines.`));
      if (a.retractedAt) { out.append(h("div", { class: "flag high" }, h("b", {}, "RETRACTED"), ` The anchorer withdrew this statement on ${new Date(a.retractedAt * 1000).toUTCString()}. Do not rely on it. The reason is in the contract's StatementRetracted event on the explorer.`)); return; }
      const chk = checkAnchor(exp, a);
      for (const w of chk.warnings) out.append(h("div", { class: "flag warn" }, h("b", {}, "CHECK THE ANCHORER"), ` ${w.replace(/ \(--anchorer[^)]*\)/, "")}`));
      if (chk.problems.length) { out.append(h("div", { class: "flag high" }, h("b", {}, "FAILED"), " The file does not match the chain record.")); for (const p of chk.problems) out.append(h("div", { class: "flag warn" }, p)); return; }
      anchoredRoot = exp.root;
      const reason = h("input", { placeholder: "Why it is wrong (written to the chain, 280 bytes max)", maxlength: "280" });
      const rbox = h("div"); const rstart = h("button", { class: "alt" }, "Retract this statement…");
      rstart.onclick = () => {
        clear(rbox);
        if (!reason.value.trim()) { rbox.append(h("p", { class: "err" }, "Write a reason: auditors will read it on the chain.")); return; }
        reviewThenSend(rbox, [`Retract root ${exp.root}`, `on contract ${contract}`, `Reason: ${reason.value.trim()}`, "The anchor stays on record, marked retracted. Only the wallet that anchored it can do this."], "Confirm retract in wallet", (acc) => retractStatement(acc, contract as Hex, exp, reason.value.trim()));
      };
      retractPanel = h("div", {}, h("h3", {}, "Found a mistake?"), reason, h("div", { class: "row" }, rstart), rbox);
    } catch (e) { out.append(h("p", { class: "err" }, `Could not read the contract: ${(e as Error).message}`)); return; }
  }
  const r = verifyStatement(exp, anchoredRoot);
  const note = !r.ok ? "" : anchoredRoot
    ? " No line was edited, and the root is the one anchored on chain."
    : " Every line matches its fingerprint, but this only proves the file agrees with itself. Someone who rewrote the lines and the fingerprints would pass too. Add the contract address to prove it is the original.";
  out.append(h("div", { class: `flag ${r.ok ? (anchoredRoot ? "ok" : "warn") : "high"}` }, h("b", {}, r.ok ? (anchoredRoot ? "VERIFIED" : "CONSISTENT") : "FAILED"), note));
  for (const p of r.problems) out.append(h("div", { class: "flag warn" }, p));
  if (retractPanel && r.ok) out.append(retractPanel);
}

$("build-go").onclick = () => void onBuild();
$("verify-go").onclick = () => void onVerify();
$("sample-invoices").onclick = () => {
  $<HTMLTextAreaElement>("invoices").value = "id,payee,amount,due\nINV-1001,0x0000000000000000000000000000000000000001,25.00,2026-12-31";
};
