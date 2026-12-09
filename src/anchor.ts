import { createWalletClient, http, parseAbi, type PublicClient } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { aevum } from "./chain.js";
import { AEVUM_RPC, EXPLORER, type Hex } from "./types.js";
import type { StatementExport } from "./statement.js";

export const anchorAbi = parseAbi([
  "function anchor(address wallet, bytes32 root, uint64 fromBlock, uint64 toBlock, uint32 lineCount)",
  "error EmptyRoot()",
  "error BadRange()",
  "error AlreadyAnchored()",
  "error NotAnchored()",
  "error NotAnchorer()",
  "error AlreadyRetracted()",
  "error ReasonTooLong()",
  "function retract(address wallet, bytes32 root, string reason)",
  "function find(address wallet, bytes32 root) view returns (bool found, (address anchorer, uint64 anchoredAt, uint64 fromBlock, uint64 toBlock, uint32 lineCount, uint64 retractedAt) a)",
]);

export interface OnChainAnchor { anchorer: Hex; anchoredAt: number; fromBlock: number; toBlock: number; lineCount: number; retractedAt: number }

/** Look a statement root up on the StatementAnchor contract. Read-only. */
export async function findAnchor(client: PublicClient, contract: Hex, exp: StatementExport): Promise<OnChainAnchor | undefined> {
  const [found, a] = await client.readContract({ address: contract, abi: anchorAbi, functionName: "find", args: [exp.wallet, exp.root] });
  if (!found) return undefined;
  return { anchorer: a.anchorer, anchoredAt: Number(a.anchoredAt), fromBlock: Number(a.fromBlock), toBlock: Number(a.toBlock), lineCount: a.lineCount, retractedAt: Number(a.retractedAt) };
}

/** Write the root on chain. The key comes from the caller (environment), never from a file this tool reads. */
export async function sendAnchor(client: PublicClient, contract: Hex, privateKey: Hex, exp: StatementExport, rpc = AEVUM_RPC) {
  const account = privateKeyToAccount(privateKey);
  const wallet = createWalletClient({ account, chain: aevum, transport: http(rpc) });
  const hash = await wallet.writeContract({
    address: contract, abi: anchorAbi, functionName: "anchor",
    args: [exp.wallet, exp.root, BigInt(exp.fromBlock), BigInt(exp.toBlock), exp.lines.length],
  });
  const receipt = await client.waitForTransactionReceipt({ hash });
  if (receipt.status !== "success") throw new Error(`The anchor transaction was mined but reverted: ${EXPLORER}/tx/${hash}`);
  return { hash, url: `${EXPLORER}/tx/${hash}`, from: account.address };
}

/** Withdraw a statement you anchored. Only the original anchorer can. The anchor stays on record, marked retracted. */
export async function sendRetract(client: PublicClient, contract: Hex, privateKey: Hex, exp: StatementExport, reason: string, rpc = AEVUM_RPC) {
  const account = privateKeyToAccount(privateKey);
  const wallet = createWalletClient({ account, chain: aevum, transport: http(rpc) });
  const hash = await wallet.writeContract({ address: contract, abi: anchorAbi, functionName: "retract", args: [exp.wallet, exp.root, reason] });
  const receipt = await client.waitForTransactionReceipt({ hash });
  if (receipt.status !== "success") throw new Error(`The retract transaction was mined but reverted: ${EXPLORER}/tx/${hash}`);
  return { hash, url: `${EXPLORER}/tx/${hash}`, from: account.address };
}
