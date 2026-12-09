import { detectAnomalies, type AnomalyOptions } from "./anomalies.js";
import { buildLedger, netChange } from "./ledger.js";
import { reconcile } from "./reconcile.js";
import type { Hex, Invoice, Statement, Transfer } from "./types.js";

export interface BuildInput {
  wallet: Hex;
  transfers: Transfer[];
  fromBlock: number;
  toBlock: number;
  invoices: Invoice[];
  /** Balance at the end of toBlock, read from chain. The opening balance is derived from it. */
  closingBalance: bigint;
  now: number;
  /** Thresholds for the pattern flags (large payment, windows). Defaults suit real money; shrink them for a small test wallet. */
  anomalyOptions?: AnomalyOptions;
}

/** Chain data in, one Statement out: ledger, then invoice matching, then anomaly flags. */
export function buildStatement(i: BuildInput): Statement {
  const opening = i.closingBalance - netChange(i.transfers, i.wallet);
  const ledger = buildLedger(i.transfers, i.wallet, opening);
  const rec = reconcile(ledger, i.invoices, { now: i.now });
  const anomalies = detectAnomalies(rec.lines, i.wallet, i.anomalyOptions);
  return {
    wallet: i.wallet,
    fromBlock: i.fromBlock,
    toBlock: i.toBlock,
    generatedAt: i.now,
    openingBalance: opening,
    closingBalance: i.closingBalance,
    lines: rec.lines,
    // With no invoices loaded, "matches no invoice" would flag every payment: that is noise, not a finding.
    flags: [...(i.invoices.length ? rec.flags : rec.flags.filter((f) => f.kind !== "unmatched_payment")), ...anomalies],
  };
}
