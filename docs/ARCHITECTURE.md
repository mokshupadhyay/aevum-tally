# Architecture

## Goals

1. Give a finance person (or an auditor) a plain-language view of one wallet's tUSD8 payments on Aevum.
2. Make the exported record tamper-evident, with proof that lives on chain.
3. Never hold a key in the app that reads data. Only `tally anchor` signs, and the key comes from the environment of whoever runs it.

## Components

| File | Job |
|---|---|
| `src/types.ts` | Shared types: `Transfer`, `LedgerLine`, `Invoice`, `Flag`, `Statement`; chain constants |
| `src/chain.ts` | viem client for Aevum; `scanTransfers` splits a block range into 1,000-block windows, reads `Transfer` and `AuthorizationUsed` logs, fetches each distinct block's timestamp once |
| `src/ledger.ts` | Wallet ledger with running balance; `netChange`; `fmt` (6-decimal base units to 2 decimals) |
| `src/invoices.ts` | Strict CSV reader (`id,payee,amount,due`); a bad row stops with its row number |
| `src/reconcile.ts` | Matches outgoing payments to invoices; emits duplicate / over / under / unmatched / overdue flags |
| `src/anomalies.ts` | Pattern flags: repeat, split, look-alike dust, large new payee |
| `src/pipeline.ts` | `buildStatement`: opening balance from closing balance, then ledger, reconcile, anomalies |
| `src/statement.ts` | Canonical line JSON, keccak256 line hashes, Merkle root, `verifyStatement`, CSV export |
| `src/anchor.ts` | `findAnchor` (read) and `sendAnchor` (write) for the contract |
| `src/cli.ts` | `report`, `verify`, `anchor` |
| `web/` | Browser app (esbuild bundle of the same modules) |
| `contracts/StatementAnchor.sol` | Stores who anchored which root for which wallet, when, and over which blocks |

## Core workflows

**Build a statement.** wallet + block range -> `scanTransfers` -> `buildLedger` (opening balance = on-chain closing balance minus net change) -> `reconcile` against invoices -> `detectAnomalies` -> `exportStatement` (hash each line, Merkle root).

**Anchor.** `anchor(wallet, root, fromBlock, toBlock, lineCount)`. The key is `(wallet, root)`. The first write is final: it cannot be replaced or removed, so the anchorer and time on record cannot be rewritten. The contract judges nothing; a verifier decides whether the anchorer is the party they expected.

**Verify.** Recompute every line hash from the exported JSON. Report lines whose content no longer matches their published hash, a root that does not match its hashes, and (optionally) a root that is not on the contract. If a forger edits a line *and* its hash *and* the root, the on-chain anchor still disagrees.

## Merkle construction

Leaf = `keccak256(canonicalLine)`; canonical form is JSON with a fixed key order, amounts as decimal strings, `invoiceId` omitted when empty. Parent = `keccak256(left || right)`; an odd node is carried up unchanged. Empty list = 32 zero bytes. Leaves hash UTF-8 JSON while inner nodes hash exactly 64 bytes, so the two cannot be confused.

## Why these choices

- **Read-only core.** Reading needs no key and no trust, so judges can try it on any wallet.
- **Same code in browser and CLI.** One source of truth; the fingerprint matches byte for byte.
- **Windows of 1,000 blocks.** The public RPC rejects larger `eth_getLogs` ranges.
- **No MCOPY/TSTORE.** The contract compiles with `evm_version = "shanghai"` because Aevum Testnet runs Shanghai opcodes.

## Threats considered

- Edited CSV/JSON: caught by line hashes and root.
- Edited hash and root together: caught by the on-chain anchor.
- Address poisoning: flagged as look-alike dust.
- Malicious invoice text (HTML in an invoice id): the browser app writes text with `textContent`, never `innerHTML`.
- Anchoring a statement that does not verify: the CLI refuses.

## Not covered

Key management, multi-sig anchoring, and authenticating *who* should anchor are out of scope for the challenge. A production version would add them.
