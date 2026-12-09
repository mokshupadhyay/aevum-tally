import type { Hex, LedgerLine, Transfer } from "./types.js";

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/**
 * One wallet's ledger from raw transfers. Lines are oldest first.
 * A transfer to yourself is one "out" line that does not change the balance, so line ids stay unique.
 */
export function buildLedger(transfers: Transfer[], wallet: Hex, openingBalance: bigint): LedgerLine[] {
  const mine = transfers
    .filter((t) => same(t.from, wallet) || same(t.to, wallet))
    .sort((a, b) => a.blockNumber - b.blockNumber || a.logIndex - b.logIndex);
  let balance = openingBalance;
  return mine.map((t) => {
    const out = same(t.from, wallet);
    const selfTransfer = out && same(t.to, wallet);
    if (!selfTransfer) balance += out ? -t.amount : t.amount;
    return {
      id: `${t.txHash}:${t.logIndex}`,
      blockNumber: t.blockNumber,
      timestamp: t.timestamp,
      txHash: t.txHash,
      logIndex: t.logIndex,
      direction: out ? "out" : "in",
      counterparty: out ? t.to : t.from,
      amount: t.amount,
      balanceAfter: balance,
      via: t.via,
    };
  });
}

/** Net change over a set of transfers for one wallet: used to derive an opening balance from a closing one. */
export function netChange(transfers: Transfer[], wallet: Hex): bigint {
  let net = 0n;
  for (const t of transfers) {
    if (same(t.from, wallet) && same(t.to, wallet)) continue;
    if (same(t.from, wallet)) net -= t.amount;
    else if (same(t.to, wallet)) net += t.amount;
  }
  return net;
}

/** tUSD8 with 2 decimals for sentences: 12_500_000n becomes "12.50". */
export function fmt(units: bigint): string {
  const neg = units < 0n;
  const abs = neg ? -units : units;
  const whole = abs / 1_000_000n;
  const cents = (abs % 1_000_000n) / 10_000n;
  return `${neg ? "-" : ""}${whole.toString()}.${cents.toString().padStart(2, "0")}`;
}
