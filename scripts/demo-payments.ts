// Sends the demo scenario as REAL transactions on Aevum Testnet. Run it yourself, with a TEST wallet.
//
//   TALLY_PRIVATE_KEY=0x... npx tsx scripts/demo-payments.ts            # dry run: prints the plan, sends nothing
//   TALLY_PRIVATE_KEY=0x... npx tsx scripts/demo-payments.ts --send     # sends the payments
//   add  --unit 0.1  to make every amount 10x smaller (the whole run then costs 1.62 tUSD8)
//
// The key is read from the environment only. It is never printed, written or sent anywhere except to sign.
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { createWalletClient, http, parseAbi } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { aevum, makeClient } from "../src/chain.js";
import { invoicesCsv, scenario } from "../src/demoScenario.js";
import { parseTusd8 } from "../src/invoices.js";
import { fmt } from "../src/ledger.js";
import { AEVUM_CHAIN_ID, AEVUM_RPC, EXPLORER, TUSD8, type Hex } from "../src/types.js";

const erc20 = parseAbi(["function transfer(address to, uint256 value) returns (bool)", "function balanceOf(address) view returns (uint256)"]);
const args = process.argv.slice(2);
const send = args.includes("--send");
const unitIdx = args.indexOf("--unit");
const unit = unitIdx >= 0 ? parseTusd8(args[unitIdx + 1] ?? "") : 1_000_000n;

const key = process.env.TALLY_PRIVATE_KEY as Hex | undefined;
if (!key || !/^0x[0-9a-fA-F]{64}$/.test(key)) throw new Error("Set TALLY_PRIVATE_KEY (a TEST wallet key) in the environment.");
const account = privateKeyToAccount(key);
const sc = scenario(unit);
const RPC = process.env.TALLY_RPC || undefined; // lets you rehearse on a local test chain
const client = makeClient(RPC);

const chainId = await client.getChainId();
if (chainId !== AEVUM_CHAIN_ID) throw new Error(`Wrong chain: expected ${AEVUM_CHAIN_ID}, the RPC says ${chainId}. Nothing sent.`);
const balance = (await client.readContract({ address: TUSD8, abi: erc20, functionName: "balanceOf", args: [account.address] })) as bigint;

console.log(`Wallet   ${account.address}`);
console.log(`Balance  ${fmt(balance)} tUSD8   Needs ${fmt(sc.total)} tUSD8 (plus a little tQDAY for gas)`);
console.log(`Large-payment line for the report: ${fmt(sc.large)} tUSD8\n`);
sc.steps.forEach((s, i) => console.log(`${String(i + 1).padStart(2)}. ${s.label.padEnd(24)} ${fmt(s.amount).padStart(6)} tUSD8 -> ${s.to}\n    ${s.why}`));

writeFileSync("examples/demo-invoices.csv", invoicesCsv(sc.invoices));
console.log("\nWrote examples/demo-invoices.csv (the invoices these payments are checked against).");

if (!send) { console.log("\nDry run. Nothing was sent. Add --send to send these payments."); process.exit(0); }
if (balance < sc.total) throw new Error("Balance is too low for the whole scenario. Nothing sent. Use --unit 0.1 or claim more from the faucet.");

// A record of what was already sent, written BEFORE each send. A crash or a re-run must never pay a step twice.
type Step = { i: number; state: "pending" | "sent" | "done"; hash?: string; block?: number };
const PROGRESS = ".demo-progress.json";
type Progress = { wallet: string; unit: string; steps: Step[] };
const save = (p: Progress) => { writeFileSync(`${PROGRESS}.tmp`, JSON.stringify(p, null, 2)); renameSync(`${PROGRESS}.tmp`, PROGRESS); };
let prog: Progress = { wallet: account.address, unit: unit.toString(), steps: [] };
if (existsSync(PROGRESS)) {
  const old = JSON.parse(readFileSync(PROGRESS, "utf8")) as Progress;
  if (old.wallet.toLowerCase() === account.address.toLowerCase() && old.unit === unit.toString()) {
    for (const st of old.steps.filter((x) => x.state !== "done")) {
      // A step that was sent but not confirmed: the chain can tell us what happened to it.
      const rcpt = st.hash ? await client.getTransactionReceipt({ hash: st.hash as Hex }).catch(() => undefined) : undefined;
      if (rcpt?.status === "success") { st.state = "done"; st.block = Number(rcpt.blockNumber); console.log(`Step ${st.i + 1} was confirmed on chain while the script was away: ${EXPLORER}/tx/${st.hash}`); continue; }
      if (rcpt) throw new Error(`Step ${st.i + 1} reverted on chain: ${EXPLORER}/tx/${st.hash}. Nothing sent.`);
      throw new Error(`Step ${st.i + 1} was started but not confirmed${st.hash ? ` (tx ${st.hash} is not mined yet; wait and re-run)` : " and no transaction hash was saved, so it may or may not have been sent. Check the wallet's recent transactions in the explorer, then fix or delete " + PROGRESS + " by hand"}. Nothing sent.`);
    }
    save(old);
    if (old.steps.length === sc.steps.length && !args.includes("--again")) throw new Error(`This scenario was already sent in full from this wallet (see ${PROGRESS}). Add --again to send it a second time on purpose.`);
    if (!args.includes("--again")) prog = old; // resume: skip the steps already done
  }
}
const sentBefore = new Set(prog.steps.map((st) => st.i));

const wallet = createWalletClient({ account, chain: aevum, transport: http(RPC ?? AEVUM_RPC) });
for (const [i, s] of sc.steps.entries()) {
  if (sentBefore.has(i)) { console.log(`skip ${i + 1}/${sc.steps.length}  already sent earlier`); continue; }
  const st: Step = { i, state: "pending" };
  prog.steps.push(st); save(prog);                       // intent is on disk before the money moves
  const hash = await wallet.writeContract({ address: TUSD8, abi: erc20, functionName: "transfer", args: [s.to, s.amount] });
  st.state = "sent"; st.hash = hash; save(prog);
  const r = await client.waitForTransactionReceipt({ hash });
  if (r.status !== "success") throw new Error(`Step ${i + 1} reverted on chain: ${EXPLORER}/tx/${hash}`);
  st.state = "done"; st.block = Number(r.blockNumber); save(prog);
  console.log(`sent ${i + 1}/${sc.steps.length}  block ${r.blockNumber}  ${EXPLORER}/tx/${hash}`);
}
const blocks = prog.steps.map((st) => st.block ?? 0).filter(Boolean);
const first = Math.min(...blocks), last = Math.max(...blocks);
console.log(`\nDone. Now build the statement from real chain data:\n  npx tsx src/cli.ts report ${account.address} --to ${last + 2} --blocks ${last - first + 20} --invoices examples/demo-invoices.csv --large ${fmt(sc.large)} --out out`);
