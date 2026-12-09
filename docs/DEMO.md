# Demo video script (target 3:30, limit 5:00)

Record this in your own voice. Screen: the browser app and a terminal. Keep the wallet used on screen to **your own test wallet**, not a stranger's.

## Before recording

1. `npm install && npm run build:web`, serve `web/` (`python3 -m http.server -d web 8000`).
2. Deploy the contract and send the demo payments (see README, "Reproduce the on-chain demo"). Keep the explorer links.
3. Run the report once so you know the numbers: `npx tsx src/cli.ts report <wallet> --to <block> --blocks <n> --invoices examples/demo-invoices.csv --large 5 --out out`.
4. Have `out/statement.json` open, and a copy edited by hand ready (change one amount).

## Script

| Time | Screen | Say |
|---|---|---|
| 0:00 | Title: "Tally" | "On Aevum, wallets and agents pay each other in tUSD8. Sending money is solved. This is about what comes after: did we pay the right people, the right amount, once, and can an auditor trust the record?" |
| 0:25 | Explorer: the demo payments | "These are real tUSD8 payments on Aevum Testnet, from my test wallet. Looks fine one by one." |
| 0:45 | App: paste wallet, set block range, paste invoices, press Build | "Tally reads the chain from the browser. Nothing is signed, nothing leaves the machine." |
| 1:15 | Flags list | Read three: the duplicate payment (high), the overpayment, the split payment. "Each one is a sentence a finance person can act on." |
| 2:00 | Ledger, click a flagged row to the explorer | "Every line links to the transaction." |
| 2:15 | Terminal: `tally anchor` | "Now I write the statement's fingerprint on chain." Show the explorer tx. |
| 2:45 | Edited statement: `tally verify` | "Someone changes one amount. Tally names the exact line." |
| 3:10 | Forged file: `verify` without, then with `--contract` | "A careful forger edits the line and recomputes the fingerprints. The file looks perfect. Only the chain check catches it: the root was never anchored." |
| 3:40 | README "Limits" | "Flags are hints, not accusations. Testnet only. Not audited." |
| 3:55 | End card: repo link | One-line close. |

## Do not say

- That Tally "prevents fraud" or "detects all" anything. It flags patterns.
- Anything about the synthetic fixture as if it were chain data. If you show `examples/synthetic-statement.json`, say "synthetic".
