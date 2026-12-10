# Demo video script (target 3:30, limit 5:00)

Record this in your own voice. Screen: the browser app and a terminal. Keep the wallet used on screen to **your own test wallet**, not a stranger's.

## Before recording (everything below already exists on Aevum Testnet)

Use the live app: https://aevum-tally.vercel.app (or `npm run build:web` and serve `web/`).

| What | Value |
|---|---|
| Demo wallet (a throwaway test wallet) | `0x16E6f67157EAe5831619F551CAac5ccdC1348E0D` |
| Up to block | `5300963` |
| How many recent blocks | `790` |
| "Large" from | `0.25` |
| Invoices | paste the contents of `examples/demo-invoices.csv` |
| StatementAnchor contract | `0x9E356298285cf1b39e89F03d4C45137ea6BAb0d9` |
| Real statement | `examples/testnet-statement.json` (anchored, `VERIFIED`) |
| Hand-edited copy | `examples/demo-edited-statement.json` (one amount changed, fingerprints untouched: `FAILED`) |
| Forged copy | `examples/demo-forged-statement.json` (amount, hashes and root recomputed: `CONSISTENT` locally, `NOT ANCHORED` on chain) |

Expected numbers: 9 payments, opening 5.00, closing 4.19 tUSD8, 6 things to look at. The first flag is the duplicate payment of INV-1 (high).
Open these tabs first: the app, the explorer page of the contract, the explorer page of the anchor transaction `0x6224417a32aa8ed1ad2d7f3e0e4dc444ee2c9e7401b82c21ccae6e09f49b02b0`, and a terminal in the repo folder.
Do not open anything with a key or a password on screen.

## Script

| Time | Screen | Say |
|---|---|---|
| 0:00 | Title: "Tally" | "On Aevum, wallets and agents pay each other in tUSD8. Sending money is solved. This is about what comes after: did we pay the right people, the right amount, once, and can an auditor trust the record?" |
| 0:25 | Explorer: the demo payments | "These are real tUSD8 payments on Aevum Testnet, from my test wallet. Looks fine one by one." |
| 0:45 | App: paste wallet, set block range, paste invoices, press Build | "Tally reads the chain from the browser. Nothing is signed, nothing leaves the machine." |
| 1:15 | Flags list | Read three: the duplicate payment (high), the overpayment, the split payment. "Each one is a sentence a finance person can act on." |
| 2:00 | Ledger, click a flagged row to the explorer | "Every line links to the transaction." |
| 2:15 | Terminal or app: the anchored statement (`npx tsx src/cli.ts verify examples/testnet-statement.json --contract 0x9E35…b0d9` prints `VERIFIED`) | "Now I write the statement's fingerprint on chain." Show the anchor transaction on the explorer (already sent; say it was sent earlier). |
| 2:45 | Edited statement: `verify examples/demo-edited-statement.json` | "Someone changes one amount. Tally names the exact line." |
| 3:10 | Forged file: `verify examples/demo-forged-statement.json` without, then with `--contract` | "A careful forger edits the line and recomputes the fingerprints. The file looks perfect. Only the chain check catches it: the root was never anchored." |
| 3:40 | README "Limits" | "Flags are hints, not accusations. Testnet only. Not audited." |
| 3:55 | End card: repo link | One-line close. |

## Do not say

- That Tally "prevents fraud" or "detects all" anything. It flags patterns.
- Anything about the synthetic fixture as if it were chain data. If you show `examples/synthetic-statement.json`, say "synthetic".
