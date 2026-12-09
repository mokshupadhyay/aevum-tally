import { detectAnomalies, type AnomalyOptions } from "./anomalies.js";
import { buildLedger, netChange } from "./ledger.js";
import { reconcile } from "./reconcile.js";
import { fmt } from "./ledger.js";
import type { Flag, Hex, Invoice, Statement, Transfer } from "./types.js";

export interface BuildInput {
  wallet: Hex;
  transfers: Transfer[];
  fromBlock: number;
  toBlock: number;
  invoices: Invoice[];
  /** Balance at the end of toBlock, read from chain. The opening balance is derived from it. */
  closingBalance: bigint;
  now: number;
  /** Balance read from chain just before fromBlock, when the node can give it. Used to prove the transfers read are complete. */
  openingBalanceOnChain?: bigint | undefined;
  /** Thresholds for the pattern flags (large payment, windows). Defaults suit real money; shrink them for a small test wallet. */
  anomalyOptions?: AnomalyOptions;
}

/** Chain data in, one Statement out: ledger, then invoice matching, then anomaly flags. */
export function buildStatement(i: BuildInput): Statement {
  const opening = i.closingBalance - netChange(i.transfers, i.wallet);
  const ledger = buildLedger(i.transfers, i.wallet, opening);
  const rec = reconcile(ledger, i.invoices, { now: i.now });
  const anomalies = detectAnomalies(rec.lines, i.wallet, i.anomalyOptions);
  // The opening balance above is derived, so on its own it always "ties". Compare it with what the chain says.
  const tie: Flag[] = [];
  if (i.openingBalanceOnChain !== undefined && i.openingBalanceOnChain !== opening) {
    tie.push({
      kind: "ledger_mismatch", severity: "high", lineIds: [],
      message: `The ledger does not tie to the chain: the balance just before block ${i.fromBlock} was ${fmt(i.openingBalanceOnChain)} tUSD8 on chain, but the transfers read imply ${fmt(opening)}. Some transfers may be missing or counted twice, so do not rely on this statement.`,
    });
  } else if (opening < 0n) {
    tie.push({
      kind: "ledger_mismatch", severity: "high", lineIds: [],
      message: `The transfers read imply a negative opening balance (${fmt(opening)} tUSD8), which is impossible. Some transfers are probably missing.`,
    });
  }
  return {
    wallet: i.wallet,
    fromBlock: i.fromBlock,
    toBlock: i.toBlock,
    generatedAt: i.now,
    openingBalance: opening,
    closingBalance: i.closingBalance,
    lines: rec.lines,
    // With no invoices loaded, "matches no invoice" would flag every payment: that is noise, not a finding.
    flags: [...tie, ...(i.invoices.length ? rec.flags : rec.flags.filter((f) => f.kind !== "unmatched_payment")), ...anomalies],
  };
}
