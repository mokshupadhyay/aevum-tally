import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { checkAnchor, findAnchor, sendAnchor, sendRetract } from "./anchor.js";
import { balanceAt, headBlock, makeClient, scanTransfers } from "./chain.js";
import { parseInvoicesCsv, parseTusd8 } from "./invoices.js";
import { fmt } from "./ledger.js";
import { buildStatement } from "./pipeline.js";
import { renderMarkdown } from "./markdown.js";
import { exportStatement, toCsv, verifyStatement, type StatementExport } from "./statement.js";
import { AEVUM_CHAIN_ID, type Hex } from "./types.js";

const HELP = `tally: the books for Aevum (tUSD8)

  tally report <wallet> [--blocks 20000] [--to <block>] [--invoices file.csv] [--large 10000] [--dust 1] [--out dir]
      Read the chain (read-only), build the ledger, match invoices, flag oddities,
      (--large / --dust set what counts as a large payment / dust, in tUSD8), and write statement.json + statement.csv + a plain summary.
  tally verify <statement.json> [--root <0x..>] [--contract <0x..>]
      Check nobody edited the statement. --root compares to an anchored root;
      --contract looks the root up on a StatementAnchor contract.
  tally markdown <statement.json> [--out report.md]
      An auditor-readable report (summary, flags, ledger, fingerprint). Warns if the statement does not verify.
  tally anchor <statement.json> --contract <0x..>
      Write the root on chain. Needs TALLY_PRIVATE_KEY in the environment (a TEST key only).
  tally retract <statement.json> --contract <0x..> --reason "why"
      Withdraw a statement you anchored and now think is wrong. Only the original anchorer can. The record stays, marked retracted.
`;

function flags(args: string[]) {
  const pos: string[] = [];
  const f: Record<string, string> = {};
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a.startsWith("--")) f[a.slice(2)] = args[++i] ?? "";
    else pos.push(a);
  }
  return { pos, f };
}

const isAddr = (s: string | undefined): s is Hex => !!s && /^0x[0-9a-fA-F]{40}$/.test(s);
const load = (p: string) => JSON.parse(readFileSync(p, "utf8")) as StatementExport;

// TALLY_RPC points the tool at another node (for example a local test chain). Default is the public Aevum RPC.
const RPC = process.env.TALLY_RPC || undefined;

async function report(pos: string[], f: Record<string, string>) {
  const wallet = pos[0];
  if (!isAddr(wallet)) throw new Error("Give a wallet address: tally report 0x...");
  const client = makeClient(RPC);
  const head = await headBlock(client);
  const toBlock = f.to ? Number(f.to) : head;
  if (f.blocks && !(Number(f.blocks) >= 1 && Number(f.blocks) <= 200_000)) throw new Error("--blocks must be between 1 and 200000 (the public RPC is slow beyond about 60,000)");
  const fromBlock = Math.max(0, toBlock - (f.blocks ? Number(f.blocks) : 20_000) + 1);
  const invoices = f.invoices ? parseInvoicesCsv(readFileSync(f.invoices, "utf8")) : [];
  const closing = await balanceAt(client, wallet, toBlock);
  if (closing === undefined) throw new Error("The node has no balance for that block. Use a more recent --to.");

  const openingOnChain = fromBlock > 0 ? await balanceAt(client, wallet, fromBlock - 1) : 0n;
  if (openingOnChain === undefined) process.stderr.write("Note: the node has no state for the block before this range, so the opening balance could not be checked independently.\n");
  process.stderr.write(`Scanning blocks ${fromBlock}-${toBlock}...\n`);
  const all = await scanTransfers(client, { fromBlock, toBlock, onProgress: (d, t) => d % 5 === 0 && process.stderr.write(`  ${d}/${t} windows\n`) });
  const s = buildStatement({ wallet, transfers: all, fromBlock, toBlock, invoices, closingBalance: closing, openingBalanceOnChain: openingOnChain, now: Math.floor(Date.now() / 1000),
    anomalyOptions: { ...(f.large ? { largeAmount: parseTusd8(f.large) } : {}), ...(f.dust ? { dustMax: parseTusd8(f.dust) } : {}) } });
  const exp = exportStatement(s);

  const dir = f.out ?? "out";
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "statement.json"), JSON.stringify(exp, null, 2));
  writeFileSync(join(dir, "statement.csv"), toCsv(exp));
  console.log(`Wallet ${wallet}  blocks ${fromBlock}-${toBlock}`);
  const urgent = s.flags.filter((x) => x.severity !== "info").length;
  console.log(`Opening ${fmt(s.openingBalance)}  Closing ${fmt(s.closingBalance)} tUSD8  |  ${s.lines.length} payments, ${urgent} to look at, ${s.flags.length - urgent} notes`);
  for (const fl of s.flags) console.log(`  [${fl.severity}] ${fl.message}`);
  console.log(`Root ${exp.root}\nWrote ${dir}/statement.json and ${dir}/statement.csv`);
}

async function verify(pos: string[], f: Record<string, string>) {
  const exp = load(pos[0] ?? "");
  if (f.anchorer && !isAddr(f.anchorer)) throw new Error("--anchorer must be an address");
  if (f.root && isAddr(f.root)) throw new Error("--root takes a 32-byte root (0x + 64 hex), not an address");
  let root = isAddr(f.root) ? undefined : (f.root as Hex | undefined);
  if (f.contract) {
    if (!isAddr(f.contract)) throw new Error("--contract must be an address");
    const a = await findAnchor(makeClient(RPC), f.contract, exp);
    if (!a) { console.log("NOT ANCHORED: this wallet and root are not on that contract."); process.exitCode = 1; return; }
    console.log(`Anchored by ${a.anchorer} at ${new Date(a.anchoredAt * 1000).toISOString()} (blocks ${a.fromBlock}-${a.toBlock}, ${a.lineCount} lines)`);
    if (a.retractedAt) { console.log(`RETRACTED: the anchorer withdrew this statement on ${new Date(a.retractedAt * 1000).toISOString()}. Do not rely on it. The reason is in the contract's StatementRetracted event on the explorer.`); process.exitCode = 1; return; }
    const c = checkAnchor(exp, a, f.anchorer);
    for (const w of c.warnings) console.log(`WARNING: ${w}`);
    if (c.problems.length) { console.log("FAILED: the file does not match the chain record:"); for (const p of c.problems) console.log(`  - ${p}`); process.exitCode = 1; return; }
    root = exp.root; // the contract answered for exactly this root
  }
  const r = verifyStatement(exp, root);
  if (r.ok && root === undefined) console.log("CONSISTENT: every line matches its fingerprint.\nThis only proves the file agrees with itself. Someone who rewrote the lines AND the fingerprints would pass too.\nTo prove it is the original, check the on-chain anchor: add --contract <address>.");
  else console.log(r.ok ? "VERIFIED: no line was edited, and the root is the one anchored on chain." : "FAILED:");
  for (const p of r.problems) console.log(`  - ${p}`);
  if (!r.ok) process.exitCode = 1;
}

async function markdown(pos: string[], f: Record<string, string>) {
  const exp = load(pos[0] ?? "");
  const v = verifyStatement(exp);
  if (!v.ok) console.error(`Warning: this statement does not verify (${v.problems[0] ?? "unknown problem"}). The report shows what the file says, not what is true.`);
  const md = renderMarkdown(exp);
  if (f.out) { writeFileSync(f.out, md); console.log(`Wrote ${f.out}`); } else process.stdout.write(md);
}

async function anchor(pos: string[], f: Record<string, string>) {
  const key = process.env.TALLY_PRIVATE_KEY as Hex | undefined;
  if (!key || !/^0x[0-9a-fA-F]{64}$/.test(key)) throw new Error("Set TALLY_PRIVATE_KEY (a TEST wallet key) in the environment.");
  if (!isAddr(f.contract)) throw new Error("--contract <address> is required");
  const exp = load(pos[0] ?? "");
  const chainId = await makeClient(RPC).getChainId();
  if (chainId !== AEVUM_CHAIN_ID) throw new Error(`Wrong chain: expected ${AEVUM_CHAIN_ID} (Aevum Testnet), the node says ${chainId}. Nothing signed.`);
  const v = verifyStatement(exp);
  if (!v.ok) throw new Error(`Refusing to anchor a statement that does not verify: ${v.problems[0]}`);
  let r: Awaited<ReturnType<typeof sendAnchor>>;
  try { r = await sendAnchor(makeClient(RPC), f.contract, key, exp, RPC); }
  catch (e) {
    if (/AlreadyAnchored/.test((e as Error).message)) throw new Error("This wallet and root were already anchored on that contract. The first anchor is final; nothing to do.");
    throw e;
  }
  console.log(`Anchored root ${exp.root}\n  tx ${r.hash}\n  ${r.url}`);
}

async function retract(pos: string[], f: Record<string, string>) {
  const key = process.env.TALLY_PRIVATE_KEY as Hex | undefined;
  if (!key || !/^0x[0-9a-fA-F]{64}$/.test(key)) throw new Error("Set TALLY_PRIVATE_KEY (a TEST wallet key) in the environment.");
  if (!isAddr(f.contract)) throw new Error("--contract <address> is required");
  if (!f.reason?.trim()) throw new Error('--reason "why" is required: the reason is written to the chain for auditors.');
  const chainId = await makeClient(RPC).getChainId();
  if (chainId !== AEVUM_CHAIN_ID) throw new Error(`Wrong chain: expected ${AEVUM_CHAIN_ID} (Aevum Testnet), the node says ${chainId}. Nothing signed.`);
  try {
    const r = await sendRetract(makeClient(RPC), f.contract, key, load(pos[0] ?? ""), f.reason.trim(), RPC);
    console.log(`Retracted. The anchor stays on record, marked retracted.\n  tx ${r.hash}\n  ${r.url}`);
  } catch (e) {
    const m = (e as Error).message;
    if (/NotAnchorer/.test(m)) throw new Error("Only the wallet that anchored this statement can retract it.");
    if (/NotAnchored/.test(m)) throw new Error("This statement is not anchored on that contract, so there is nothing to retract.");
    if (/AlreadyRetracted/.test(m)) throw new Error("This statement was already retracted.");
    if (/ReasonTooLong/.test(m)) throw new Error("The reason is too long (280 bytes at most).");
    throw e;
  }
}

const [cmd, ...rest] = process.argv.slice(2);
const { pos, f } = flags(rest);
const run = cmd === "report" ? report : cmd === "verify" ? verify : cmd === "anchor" ? anchor : cmd === "markdown" ? markdown : cmd === "retract" ? retract : undefined;
if (!run) { console.log(HELP); process.exit(cmd ? 1 : 0); }
run(pos, f).catch((e: Error) => { console.error(`Error: ${e.message}`); process.exit(1); });
