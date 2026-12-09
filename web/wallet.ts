// Browser-wallet actions for Tally. The page never sees a key: every transaction is signed inside the user's wallet,
// and every action goes through a review-and-confirm step in main.ts before it gets here.
import { createWalletClient, custom, parseAbi } from "viem";
import { anchorAbi } from "../src/anchor.js";
import { aevum, makeClient } from "../src/chain.js";
import type { StatementExport } from "../src/statement.js";
import { AEVUM_CHAIN_ID, AEVUM_RPC, EXPLORER, TUSD8, type Hex } from "../src/types.js";

export interface Eip1193 { request(args: { method: string; params?: unknown[] | object }): Promise<unknown> }
declare global {
  interface Window {
    ethereum?: Eip1193;
    /** Set in web/config.js. `anchorContract` pre-fills the contract box; `rpc` and `provider` are for local rehearsal only (a stand-in wallet); production leaves them unset. */
    TALLY_CONFIG?: { rpc?: string; anchorContract?: string; provider?: Eip1193 };
  }
}

export const cfg = () => window.TALLY_CONFIG ?? {};
export const readClient = () => makeClient(cfg().rpc);

const erc20 = parseAbi(["function transfer(address to, uint256 value) returns (bool)", "function balanceOf(address) view returns (uint256)"]);
const CHAIN_HEX = `0x${AEVUM_CHAIN_ID.toString(16)}`;

const provider = (): Eip1193 => {
  const eth = cfg().provider ?? window.ethereum;
  if (!eth) throw new Error("No browser wallet found. Install a wallet such as MetaMask, then reload this page.");
  return eth;
};

async function ensureAevum(eth: Eip1193): Promise<void> {
  const now = async () => parseInt((await eth.request({ method: "eth_chainId" })) as string, 16);
  if ((await now()) === AEVUM_CHAIN_ID) return;
  try {
    await eth.request({ method: "wallet_switchEthereumChain", params: [{ chainId: CHAIN_HEX }] });
  } catch (e) {
    const code = (e as { code?: number }).code;
    if (code === 4001) throw e; // the user said no: do not ask again behind their back
    await eth.request({
      method: "wallet_addEthereumChain",
      params: [{
        chainId: CHAIN_HEX, chainName: "QDay Aevum Testnet",
        nativeCurrency: { name: "tQDAY", symbol: "tQDAY", decimals: 18 },
        rpcUrls: [AEVUM_RPC], blockExplorerUrls: [EXPLORER],
      }],
    });
  }
  if ((await now()) !== AEVUM_CHAIN_ID) throw new Error("Your wallet is not on Aevum Testnet (chain 44005). Switch network in the wallet and try again.");
}

export async function connect(): Promise<Hex> {
  const eth = provider();
  const accounts = (await eth.request({ method: "eth_requestAccounts" })) as string[];
  const account = accounts[0];
  if (!account) throw new Error("The wallet did not share an account.");
  await ensureAevum(eth);
  return account as Hex;
}

export async function tusd8Balance(account: Hex): Promise<bigint> {
  return (await readClient().readContract({ address: TUSD8, abi: erc20, functionName: "balanceOf", args: [account] })) as bigint;
}

async function send(account: Hex, request: (w: ReturnType<typeof createWalletClient>) => Promise<Hex>): Promise<{ hash: Hex; url: string }> {
  const eth = provider();
  await ensureAevum(eth); // the network can change between connecting and confirming
  const wallet = createWalletClient({ account, chain: aevum, transport: custom(eth) });
  const hash = await request(wallet);
  const receipt = await readClient().waitForTransactionReceipt({ hash });
  if (receipt.status !== "success") throw new Error(`The transaction was mined but failed on chain: ${EXPLORER}/tx/${hash}`);
  return { hash, url: `${EXPLORER}/tx/${hash}` };
}

export const payInvoice = (account: Hex, to: Hex, amount: bigint) =>
  send(account, (w) => w.writeContract({ address: TUSD8, abi: erc20, functionName: "transfer", args: [to, amount], account, chain: aevum }));

/** Dry-run on the node first: a call that would revert is explained in words and never reaches the wallet. */
async function dryRun(account: Hex, address: Hex, functionName: "anchor" | "retract", args: readonly unknown[]) {
  await readClient().simulateContract({ address, abi: anchorAbi, functionName, args, account } as never);
}

export async function anchorStatement(account: Hex, contract: Hex, exp: StatementExport) {
  const args = [exp.wallet, exp.root, BigInt(exp.fromBlock), BigInt(exp.toBlock), exp.lines.length] as const;
  await dryRun(account, contract, "anchor", args);
  return send(account, (w) => w.writeContract({ address: contract, abi: anchorAbi, functionName: "anchor", account, chain: aevum, args }));
}

export async function retractStatement(account: Hex, contract: Hex, exp: StatementExport, reason: string) {
  const args = [exp.wallet, exp.root, reason] as const;
  await dryRun(account, contract, "retract", args);
  return send(account, (w) => w.writeContract({ address: contract, abi: anchorAbi, functionName: "retract", account, chain: aevum, args }));
}

/** Wallet and contract errors in plain words. Nothing here is guessed: unknown errors are shown as they came. */
export function plainError(e: unknown): string {
  const err = e as { code?: number; message?: string; shortMessage?: string };
  const m = `${err.shortMessage ?? ""} ${err.message ?? ""}`;
  if (err.code === 4001 || /user rejected|user denied/i.test(m)) return "You cancelled in your wallet. Nothing was sent.";
  if (/AlreadyAnchored/.test(m)) return "This wallet and root are already anchored on that contract. The first anchor is final.";
  if (/NotAnchorer/.test(m)) return "Only the wallet that anchored this statement can retract it.";
  if (/AlreadyRetracted/.test(m)) return "This statement was already retracted.";
  if (/NotAnchored/.test(m)) return "This statement is not anchored on that contract.";
  if (/ReasonTooLong/.test(m)) return "The reason is too long (280 bytes at most).";
  if (/insufficient funds|exceeds balance|transfer amount exceeds/i.test(m)) return "Not enough balance: you need tUSD8 for the payment and a little tQDAY for gas. Claim both at the faucet.";
  return err.shortMessage ?? err.message ?? "Something went wrong.";
}
