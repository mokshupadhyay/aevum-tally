// Shared types for Tally. Every module imports from here. Amounts are tUSD8 base units
// (6 decimals) held as bigint; 1_000_000n is 1.00 tUSD8. Times are unix seconds.

export type Hex = `0x${string}`;

/** One tUSD8 `Transfer` event, with its block time. */
export interface Transfer {
  blockNumber: number;
  timestamp: number;
  txHash: Hex;
  logIndex: number;
  from: Hex;
  to: Hex;
  amount: bigint;
  /** "authorization" when the same transaction also carries an EIP-3009 AuthorizationUsed event (a gasless payment). */
  via: "direct" | "authorization";
}

/** One line of a wallet's ledger. `id` is `${txHash}:${logIndex}` and is unique. */
export interface LedgerLine {
  id: string;
  blockNumber: number;
  timestamp: number;
  txHash: Hex;
  logIndex: number;
  direction: "in" | "out";
  /** The other side of the transfer. */
  counterparty: Hex;
  amount: bigint;
  /** Wallet balance after this line, counting only the scanned range plus the opening balance. */
  balanceAfter: bigint;
  via: "direct" | "authorization";
  /** Set by reconcile when this payment was matched to an invoice. */
  invoiceId?: string;
}

export interface Invoice {
  id: string;
  payee: Hex;
  amount: bigint;
  /** Unix seconds. An unpaid invoice is only flagged once this has passed. */
  dueBy?: number;
}

export type FlagKind =
  | "repeat_payment" // same payee, same amount, close together, with no invoice to explain it
  | "split_payment" // several small payments to one payee that together reach a large one
  | "lookalike_dust" // tiny incoming transfer from an address that imitates one we paid (address poisoning)
  | "new_payee_large" // a large first payment to a payee never paid before
  | "duplicate_invoice_payment" // an invoice that was already paid is paid again
  | "overpayment"
  | "underpayment"
  | "unmatched_payment" // an outgoing payment that matches no invoice
  | "unpaid_invoice" // past its due date with no matching payment
  | "ledger_mismatch"; // the transfers read do not add up to the balances on chain: some may be missing or doubled

export type Severity = "info" | "warn" | "high";

export interface Flag {
  kind: FlagKind;
  severity: Severity;
  /** Ledger line ids the flag is about (may be empty for unpaid_invoice). */
  lineIds: string[];
  /** Invoice id when the flag is about an invoice. */
  invoiceId?: string;
  /** One plain sentence a finance person can read. */
  message: string;
}

export interface Statement {
  wallet: Hex;
  fromBlock: number;
  toBlock: number;
  generatedAt: number;
  openingBalance: bigint;
  closingBalance: bigint;
  lines: LedgerLine[];
  flags: Flag[];
}

export const TUSD8 = "0x456569838f1d43009A91ebA4263147Afd7233483" as const;
export const AEVUM_CHAIN_ID = 44005;
export const AEVUM_RPC = "https://rpc-test.qday.info";
export const EXPLORER = "https://explorer-test.qday.info";
