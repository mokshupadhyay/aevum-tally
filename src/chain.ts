import { createPublicClient, defineChain, http, parseAbi, toEventSelector, type PublicClient } from "viem";
import { AEVUM_CHAIN_ID, AEVUM_RPC, TUSD8, type Hex, type Transfer } from "./types.js";

export const aevum = defineChain({
  id: AEVUM_CHAIN_ID,
  name: "QDay Aevum Testnet",
  nativeCurrency: { name: "tQDAY", symbol: "tQDAY", decimals: 18 },
  rpcUrls: { default: { http: [AEVUM_RPC] } },
});

export const makeClient = (rpc: string = AEVUM_RPC): PublicClient =>
  createPublicClient({ chain: aevum, transport: http(rpc, { retryCount: 4, retryDelay: 400, timeout: 30_000 }) });

const abi = parseAbi([
  "event Transfer(address indexed from, address indexed to, uint256 value)",
  "event AuthorizationUsed(address indexed authorizer, bytes32 indexed nonce)",
  "function balanceOf(address) view returns (uint256)",
]);
const TRANSFER = toEventSelector("Transfer(address,address,uint256)");
const AUTH_USED = toEventSelector("AuthorizationUsed(address,bytes32)");

/** The Aevum RPC refuses getLogs over more than 1,000 blocks: this is the window size. */
export const MAX_WINDOW = 1000;

export interface ScanOptions {
  fromBlock: number;
  toBlock: number;
  /** Windows fetched at the same time. The public RPC is small, so keep this low. */
  concurrency?: number;
  onProgress?: (doneWindows: number, totalWindows: number) => void;
}

/** Split an inclusive block range into windows the RPC accepts. */
export function windows(fromBlock: number, toBlock: number, size = MAX_WINDOW): Array<[number, number]> {
  if (fromBlock > toBlock) return [];
  const out: Array<[number, number]> = [];
  for (let start = fromBlock; start <= toBlock; start += size) out.push([start, Math.min(start + size - 1, toBlock)]);
  return out;
}

/** Every tUSD8 Transfer in the range, oldest first. Gasless (EIP-3009) payments are marked by the AuthorizationUsed event in the same transaction. */
export async function scanTransfers(client: PublicClient, opts: ScanOptions): Promise<Transfer[]> {
  const wins = windows(opts.fromBlock, opts.toBlock);
  const results: Transfer[][] = new Array(wins.length);
  const stamps = new Map<number, number>();
  let next = 0;
  let done = 0;

  const stampOf = async (n: number): Promise<number> => {
    const hit = stamps.get(n);
    if (hit !== undefined) return hit;
    const b = await client.getBlock({ blockNumber: BigInt(n) });
    const t = Number(b.timestamp);
    stamps.set(n, t);
    return t;
  };

  const worker = async () => {
    for (;;) {
      const i = next++;
      if (i >= wins.length) return;
      const [from, to] = wins[i]!;
      const [transfers, auths] = await Promise.all([
        client.getLogs({ address: TUSD8, event: abi[0], fromBlock: BigInt(from), toBlock: BigInt(to) }),
        client.getLogs({ address: TUSD8, event: abi[1], fromBlock: BigInt(from), toBlock: BigInt(to) }),
      ]);
      const gasless = new Set(auths.map((l) => l.transactionHash));
      const found = transfers.filter((l) => l.blockNumber !== null && l.transactionHash !== null && l.logIndex !== null); // drop pending logs
      // One timestamp lookup per distinct block, a few at a time, instead of one per log in a row.
      const blocks = [...new Set(found.map((l) => Number(l.blockNumber)))].filter((n) => !stamps.has(n));
      let nb = 0;
      await Promise.all(Array.from({ length: Math.min(8, blocks.length) }, async () => {
        for (;;) {
          const n = blocks[nb++];
          if (n === undefined) return;
          await stampOf(n);
        }
      }));
      const rows: Transfer[] = found.map((l) => ({
        blockNumber: Number(l.blockNumber),
        timestamp: stamps.get(Number(l.blockNumber))!,
        txHash: l.transactionHash!,
        logIndex: l.logIndex!,
        from: l.args.from as Hex,
        to: l.args.to as Hex,
        amount: l.args.value as bigint,
        via: gasless.has(l.transactionHash!) ? "authorization" : "direct",
      }));
      results[i] = rows;
      opts.onProgress?.(++done, wins.length);
    }
  };

  await Promise.all(Array.from({ length: Math.max(1, opts.concurrency ?? 4) }, worker));
  return results.flat().sort((a, b) => a.blockNumber - b.blockNumber || a.logIndex - b.logIndex);
}

export async function headBlock(client: PublicClient): Promise<number> {
  return Number(await client.getBlockNumber());
}

/** tUSD8 balance at a block. Returns undefined when the node does not keep state that old. */
export async function balanceAt(client: PublicClient, wallet: Hex, block: number): Promise<bigint | undefined> {
  try {
    return await client.readContract({ address: TUSD8, abi, functionName: "balanceOf", args: [wallet], blockNumber: BigInt(block) });
  } catch {
    return undefined;
  }
}

export const TOPICS = { TRANSFER, AUTH_USED };
