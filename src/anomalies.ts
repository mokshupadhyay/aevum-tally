import type { Flag, Hex, LedgerLine } from "./types.js";

export interface AnomalyOptions {
  /** Window for repeat_payment, in seconds. Default 86_400 (24 h). */
  repeatWindowSecs?: number;
  /** A payment at or above this is "large". Default 10_000_000_000n (10,000 tUSD8). */
  largeAmount?: bigint;
  /** Window for split_payment, in seconds. Default 172_800 (48 h). */
  splitWindowSecs?: number;
  /** A transfer at or below this is "dust". Default 1_000_000n (1 tUSD8). */
  dustMax?: bigint;
}

const DEFAULT_REPEAT_WINDOW_SECS = 86_400;
const DEFAULT_LARGE_AMOUNT = 10_000_000_000n;
const DEFAULT_SPLIT_WINDOW_SECS = 172_800;
const DEFAULT_DUST_MAX = 1_000_000n;

interface RankedFlag {
  firstBlock: number;
  firstLogIndex: number;
  flag: Flag;
}

function formatTusd8(amount: bigint): string {
  const negative = amount < 0n;
  const abs = negative ? -amount : amount;
  // Base units have 6 decimals; round half-up to 2 decimal places (10_000n = 0.01 tUSD8).
  const cents = (abs + 5_000n) / 10_000n;
  const whole = cents / 100n;
  const frac = (cents % 100n).toString().padStart(2, "0");
  return `${negative ? "-" : ""}${whole}.${frac} tUSD8`;
}

/** Exact amount, no rounding: 1n -> "0.000001". Dust would show as 0.00 with two decimals. */
function exactTusd8(amount: bigint): string {
  const whole = amount / 1_000_000n;
  const frac = (amount % 1_000_000n).toString().padStart(6, "0").replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : `${whole}`;
}

function shortAddr(addr: Hex): string {
  if (addr.length <= 10) return addr;
  return `0x${addr.slice(2, 6)}...${addr.slice(-4)}`;
}

function addrEdgesKey(addr: Hex): string | undefined {
  const hex = addr.slice(2).toLowerCase();
  if (hex.length < 8) return undefined;
  return `${hex.slice(0, 4)}:${hex.slice(-4)}`;
}

function isEarlier(a: LedgerLine, b: LedgerLine): boolean {
  return (
    a.blockNumber < b.blockNumber ||
    (a.blockNumber === b.blockNumber && a.logIndex < b.logIndex)
  );
}

export function detectAnomalies(
  lines: LedgerLine[],
  wallet: Hex,
  opts?: AnomalyOptions,
): Flag[] {
  void wallet;

  const repeatWindowSecs = opts?.repeatWindowSecs ?? DEFAULT_REPEAT_WINDOW_SECS;
  const largeAmount = opts?.largeAmount ?? DEFAULT_LARGE_AMOUNT;
  const splitWindowSecs = opts?.splitWindowSecs ?? DEFAULT_SPLIT_WINDOW_SECS;
  const dustMax = opts?.dustMax ?? DEFAULT_DUST_MAX;

  const sorted = [...lines].sort((a, b) =>
    a.blockNumber !== b.blockNumber
      ? a.blockNumber - b.blockNumber
      : a.logIndex - b.logIndex,
  );

  const ranked: RankedFlag[] = [];

  const repeatGroups = new Map<string, LedgerLine[]>();
  for (const l of sorted) {
    if (l.direction !== "out" || l.invoiceId !== undefined) continue;
    const key = `${l.counterparty.toLowerCase()}:${l.amount.toString()}`;
    const group = repeatGroups.get(key);
    if (group) {
      group.push(l);
    } else {
      repeatGroups.set(key, [l]);
    }
  }

  for (const group of repeatGroups.values()) {
    const initial = group[0];
    if (!initial) continue;
    let run: LedgerLine[] = [initial];

    const flushRepeatRun = (currentRun: LedgerLine[]): void => {
      const first = currentRun[0];
      if (!first || currentRun.length < 2) return;
      const total = first.amount * BigInt(currentRun.length);
      ranked.push({
        firstBlock: first.blockNumber,
        firstLogIndex: first.logIndex,
        flag: {
          kind: "repeat_payment",
          severity: "warn",
          lineIds: currentRun.map((item) => item.id),
          message: `Repeated payment of ${formatTusd8(first.amount)} sent ${currentRun.length} times (${formatTusd8(total)} total) to ${shortAddr(first.counterparty)}.`,
        },
      });
    };

    for (let i = 1; i < group.length; i++) {
      const curr = group[i];
      const prev = run[run.length - 1];
      if (!curr || !prev) continue;
      if (curr.timestamp - prev.timestamp <= repeatWindowSecs) {
        run.push(curr);
      } else {
        flushRepeatRun(run);
        run = [curr];
      }
    }
    flushRepeatRun(run);
  }

  const splitGroups = new Map<string, LedgerLine[]>();
  for (const l of sorted) {
    if (l.direction !== "out" || l.amount >= largeAmount) continue;
    const key = l.counterparty.toLowerCase();
    const group = splitGroups.get(key);
    if (group) {
      group.push(l);
    } else {
      splitGroups.set(key, [l]);
    }
  }

  for (const group of splitGroups.values()) {
    let i = 0;
    while (i < group.length) {
      const first = group[i];
      if (!first) break;
      let j = i + 1;
      let sum = first.amount;
      while (j < group.length) {
        const next = group[j];
        if (!next || next.timestamp - first.timestamp > splitWindowSecs) break;
        sum += next.amount;
        j++;
      }
      if (j - i >= 3 && sum >= largeAmount) {
        const run = group.slice(i, j);
        const parts = run.map((item) => formatTusd8(item.amount)).join(", ");
        ranked.push({
          firstBlock: first.blockNumber,
          firstLogIndex: first.logIndex,
          flag: {
            kind: "split_payment",
            severity: "warn",
            lineIds: run.map((item) => item.id),
            message: `Split payment totaling ${formatTusd8(sum)} across ${run.length} transfers (${parts}) to ${shortAddr(first.counterparty)}.`,
          },
        });
        // Consume the matched run so overlapping subsets do not emit duplicate flags.
        i = j;
      } else {
        i++;
      }
    }
  }

  const allPaidCounterparties = new Set<string>();
  for (const l of sorted) {
    if (l.direction === "out") {
      allPaidCounterparties.add(l.counterparty.toLowerCase());
    }
  }

  // Keep the earliest outgoing line per (first4, last4) key so any strictly later lookalike matches.
  const paidByEdges = new Map<string, LedgerLine>();
  const seenPayees = new Set<string>();

  for (const l of sorted) {
    const counterpartyLower = l.counterparty.toLowerCase();
    if (l.direction === "out") {
      if (!seenPayees.has(counterpartyLower)) {
        seenPayees.add(counterpartyLower);
        if (l.amount >= largeAmount) {
          ranked.push({
            firstBlock: l.blockNumber,
            firstLogIndex: l.logIndex,
            flag: {
              kind: "new_payee_large",
              severity: "info",
              lineIds: [l.id],
              message: `First payment to ${shortAddr(l.counterparty)} is a large transfer of ${formatTusd8(l.amount)}.`,
            },
          });
        }
      }
      const edges = addrEdgesKey(l.counterparty);
      if (edges !== undefined && !paidByEdges.has(edges)) {
        paidByEdges.set(edges, l);
      }
    } else if (l.amount <= dustMax && !allPaidCounterparties.has(counterpartyLower)) {
      const edges = addrEdgesKey(l.counterparty);
      const earlierPaid = edges !== undefined ? paidByEdges.get(edges) : undefined;
      if (earlierPaid && isEarlier(earlierPaid, l)) {
        ranked.push({
          firstBlock: l.blockNumber,
          firstLogIndex: l.logIndex,
          flag: {
            kind: "lookalike_dust",
            severity: "high",
            lineIds: [l.id],
            // Full addresses on purpose: a look-alike is built to be identical in its first and last characters, so a shortened form hides the difference.
            message: `Incoming dust transfer of ${exactTusd8(l.amount)} tUSD8 from ${l.counterparty} imitates the address you paid earlier, ${earlierPaid.counterparty}. Do not copy addresses from your history.`,
          },
        });
      }
    }
  }

  ranked.sort((a, b) => {
    if (a.firstBlock !== b.firstBlock) return a.firstBlock - b.firstBlock;
    if (a.flag.kind !== b.flag.kind) return a.flag.kind < b.flag.kind ? -1 : 1;
    return a.firstLogIndex - b.firstLogIndex;
  });

  return ranked.map((entry) => entry.flag);
}
