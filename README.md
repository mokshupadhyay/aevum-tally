# Tally: the books for Aevum

[![CI](https://github.com/mokshupadhyay/aevum-tally/actions/workflows/ci.yml/badge.svg)](https://github.com/mokshupadhyay/aevum-tally/actions/workflows/ci.yml)

Who got paid, did it match what you owed, and has the record been touched?

Tally reads tUSD8 payments from the Aevum testnet, builds a ledger for one wallet, matches payments to invoices, flags the patterns an accountant would stop on, and writes a **fingerprint of the statement on chain** so nobody can quietly edit it later.

Built for the Aevum Builder Challenge #1 (QDay x DoraHacks). Aevum Testnet only. Test tokens, no real value.

**Live app:** https://aevum-tally.vercel.app (reads the public Aevum RPC from your browser; paste any wallet address)  
**Demo video (3 min):** https://youtu.be/8QkYmbWS2Og  
**Code:** https://github.com/mokshupadhyay/aevum-tally

## What is new

Everything in this repository was written for the Aevum Builder Challenge #1 during the build period: the repository was created on 2026-12-09 and its first commit is dated 2026-12-09. Nothing was brought in from an earlier project; third-party libraries are listed in [NOTICE](NOTICE).

## The problem

On Aevum, wallets and AI agents pay each other in tUSD8, often gasless (EIP-3009). Sending money is well covered: spending limits, session keys, quantum-safe signing. What is missing is the step after: *"what did we pay, to whom, did it match what we owed, and can an auditor trust this record?"*

Without it:
- an invoice gets paid twice and nobody notices;
- a large payment is split into small ones to stay under a limit;
- a lookalike address sends a 0.0001 tUSD8 "dust" transfer so that you copy the wrong address from your history later (address poisoning);
- a CSV exported for the auditor can be edited, and nobody can prove it.

## What it does

1. **Reads** every tUSD8 `Transfer` for a wallet, read-only, in windows the public RPC accepts (max 1,000 blocks per `eth_getLogs`). Gasless payments are marked via the `AuthorizationUsed` event.
2. **Builds a ledger** with a running balance. The opening balance is derived from the closing balance read on chain, so the statement always adds up.
3. **Matches payments to invoices** (CSV: `id,payee,amount,due`). Flags: duplicate payment of a paid invoice, overpayment, underpayment, payment with no invoice, invoice overdue.
4. **Flags suspicious patterns:** repeated payment, split payment, look-alike dust sender, large first payment to a new payee.
5. **Exports a tamper-evident statement.** Every line is hashed (keccak256 of a canonical JSON form); the hashes are folded into one Merkle root.
6. **Anchors the root on chain** with `StatementAnchor` (first write is final). The anchorer can later **retract** a statement they found wrong: the record stays, marked retracted, and the reason is logged on chain.
7. **Signs in your own wallet.** The web app can anchor and retract through a browser wallet. It shows exactly what will be written, dry-runs the call first, and only then opens the wallet. The page never sees a key.
8. **Verifies later:** recomputes every hash and names the exact line that was edited. On its own that only proves a file agrees with itself, so the check that matters compares the root with the one on chain: a forger who rewrites the lines *and* the hashes still fails there.

## Try it

Requires Node 22.

```bash
npm install
npm run build:web          # builds web/app.js
npx serve web              # or: python3 -m http.server -d web 8000
```

Open the page, paste a wallet address, choose how many recent blocks, press **Build statement**. It reads the public RPC straight from your browser; nothing is sent to us and nothing is signed.

Command line:

```bash
# Read-only: statement + flags for a wallet
npx tsx src/cli.ts report 0xYourWallet --blocks 20000 --invoices examples/invoices.csv --out out
# Check that nobody edited it
npx tsx src/cli.ts verify out/statement.json
# Write the root on chain (needs a TEST key in the environment; never commit it)
TALLY_PRIVATE_KEY=0x... npx tsx src/cli.ts anchor out/statement.json --contract 0xAnchorAddress
# Later: prove it is the anchored one
npx tsx src/cli.ts verify out/statement.json --contract 0xAnchorAddress
# Found a mistake? Only the wallet that anchored it can retract (the record stays, marked retracted)
TALLY_PRIVATE_KEY=0x... npx tsx src/cli.ts retract out/statement.json --contract 0xAnchorAddress --reason "wrong invoice file"
```

Docker (static page; not tested on the build machine, see Limits):

```bash
docker build -t aevum-tally . && docker run --rm -p 8080:80 aevum-tally
```

## Reproduce the on-chain demo

You need a **test** wallet with tQDAY (gas) and tUSD8 from the [faucet](https://faucet.qday.info). Never use a wallet that holds anything real, and never commit a key.

```bash
# 1. Deploy the contract (you type the test key and a password yourself; nothing is stored in the repo)
cast wallet import aevum-deployer --interactive
bash scripts/deploy.sh                    # prints "Deployed to: 0x..."

# 2. Send the demo payments: a duplicate, an overpayment, a split, a repeat, a large first payment
export TALLY_PRIVATE_KEY=0x...            # the test key, in your shell only
npx tsx scripts/demo-payments.ts          # dry run: prints the plan, sends nothing
npx tsx scripts/demo-payments.ts --send   # sends it (16.2 tUSD8; add --unit 0.05 to spend 0.81 tUSD8, which fits one faucet claim)

# 3. Build the statement from the real chain, anchor it, verify it
npx tsx src/cli.ts report <wallet> --to <block> --blocks <n> --invoices examples/demo-invoices.csv --large 5 --out out
npx tsx src/cli.ts anchor out/statement.json --contract <deployed address>
npx tsx src/cli.ts verify out/statement.json --contract <deployed address>
```

`scripts/demo-payments.ts` prints the exact `report` command to run at the end.

## Tests

102 TypeScript tests (unit, end to end, and 40 seeded randomized replays) and 5 Foundry tests for the contract.


```bash
npm test                  # vitest
npm run typecheck         # tsc for node code and the browser app
forge test                # Solidity (Foundry). On some machines `forge` is Atlassian's tool; Homebrew's Foundry is `forge-foundry`.
```

## Architecture

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md). In short:

```
Aevum RPC ──> chain.ts ──> ledger.ts ──> reconcile.ts ──> anomalies.ts ──> statement.ts ──> StatementAnchor
 (logs)      scan windows   running       match invoices    pattern flags    hash + Merkle     (on chain)
                            balance                                          export + verify
```

The same TypeScript modules run in the CLI and in the browser, so the page and the command line produce the same fingerprint for the same data.

## Testnet evidence

All of this ran on Aevum Testnet (chain 44005) on 2026-12-09, from a fresh test wallet that held only faucet tokens.

- StatementAnchor contract: [`0x9E356298285cf1b39e89F03d4C45137ea6BAb0d9`](https://explorer-test.qday.info/address/0x9E356298285cf1b39e89F03d4C45137ea6BAb0d9), block 5299972 ([deploy tx](https://explorer-test.qday.info/tx/0x14b2b336025b38e6fff5f8948317526b2bf3c5ff99439dfa35dfc9e1db96b5d0)). The deployed runtime code is byte-for-byte the output of `forge build` from this repo, retract included.
- Demo wallet: [`0x16E6f67157EAe5831619F551CAac5ccdC1348E0D`](https://explorer-test.qday.info/address/0x16E6f67157EAe5831619F551CAac5ccdC1348E0D). It started with 5.00 tUSD8 and sent 0.81 tUSD8 in 9 payments, each built to trigger one kind of finding:

| # | Payment | Block | Transaction |
| --- | --- | --- | --- |
| 1 | Pay INV-1 | 5300191 | [0xbbfabbb5…](https://explorer-test.qday.info/tx/0xbbfabbb58dbac7a4f496fd409700536bd8a3358654284471fbfd6121eae0c0b4) |
| 2 | Pay INV-1 again (duplicate) | 5300204 | [0x66f4aa6f…](https://explorer-test.qday.info/tx/0x66f4aa6fa7fb3ceb93e19ea7b226a0c3f6fb1a2e2e8ec7ca46d76fc597c45bb2) |
| 3 | Pay INV-2 with too much (overpayment) | 5300222 | [0xceabd8b5…](https://explorer-test.qday.info/tx/0xceabd8b5cc016ed65f79a8e4dc36fd97beea7fc0441781019c4111910f0df20d) |
| 4 | Split 1/3 | 5300229 | [0xc16e1eb6…](https://explorer-test.qday.info/tx/0xc16e1eb624017cf312b44240ea19669d4c5efa59b727281df051d9131eaddeaa) |
| 5 | Split 2/3 | 5300236 | [0xcff9f7f4…](https://explorer-test.qday.info/tx/0xcff9f7f4b75e3531a28a5c3e11cec94f0776d5231a515775e60946c136e86c50) |
| 6 | Split 3/3 | 5300753 | [0x8875acde…](https://explorer-test.qday.info/tx/0x8875acde0717ceb782faace5b19999ee657a08f16580c6c2ee8921108062d4db) |
| 7 | Coffee | 5300845 | [0xf5d1232e…](https://explorer-test.qday.info/tx/0xf5d1232e4a1ed0f7f9c61ef7957035d397450caa9030536bba06070318d2a60c) |
| 8 | Coffee again (repeat) | 5300875 | [0xf3b2298b…](https://explorer-test.qday.info/tx/0xf3b2298b1616e01a1903e4efd4051b3da26264b2ca9fa3d16892550aa61af580) |
| 9 | Large first payment | 5300961 | [0xdf0e8ae7…](https://explorer-test.qday.info/tx/0xdf0e8ae7328ce3302cf699f6cdca672db5e0db0e24cf460067f14248f29367ba) |

- Statement built from the chain: blocks 5300174 to 5300963, 9 payments, opening 5.00, closing 4.19 tUSD8. The payment count was cross-checked against a direct `eth_getLogs` query (9 out, 0 in). Files: [`examples/testnet-statement.json`](examples/testnet-statement.json), [`examples/testnet-report.md`](examples/testnet-report.md), invoices in [`examples/demo-invoices.csv`](examples/demo-invoices.csv).
- Tally flagged: the duplicate payment (high), the overpayment, the split payment, both repeats, the large first payment, and the unpaid overdue INV-3.
- Anchor transaction: [`0x6224417a…`](https://explorer-test.qday.info/tx/0x6224417a32aa8ed1ad2d7f3e0e4dc444ee2c9e7401b82c21ccae6e09f49b02b0), block 5301460. Merkle root `0xd197463b674891e9c522ac810e7ce872bf45802fd6ecedab29eeb435401a4982`.
- Verified: `npx tsx src/cli.ts verify examples/testnet-statement.json --contract 0x9E356298285cf1b39e89F03d4C45137ea6BAb0d9` prints `VERIFIED`.
- Forgery test: one payment amount edited. Edited by hand only, it fails the local check. With every line hash and the root recomputed, it passes the local check as `CONSISTENT` (a file can agree with itself) but prints `NOT ANCHORED` against the contract. Only the original is `VERIFIED`.
- Network note: the testnet RPC timed out several times during the run. Two sends (payment 6 and the anchor) timed out after the node had accepted them; they were confirmed by looking up the signed transaction's hash, not by sending again.

## Limits (read these)

- **Heuristics, not accusations.** Flags say "look here", not "this is fraud". Thresholds are defaults you can change in code.
- **Look-alike detection** compares the first and last 4 hex characters of an incoming dust sender with addresses you have already paid. It can miss other imitation styles.
- **Historical balance** relies on the RPC returning state for the chosen block. The closing balance is read from the node, not recomputed from genesis.
- **Public RPC speed:** about 60,000 blocks (roughly 16 hours) per statement is practical.
- **Docker image** is written but was not built on the development machine (Docker not installed there).
- **The opening balance is checked against the chain** (balance one block before the range). If the node cannot serve that old state, the check is skipped and the CLI says so.
- **Invoice matching is simple.** One open invoice for a payee plus a payment of a different amount is treated as an over- or underpayment of that invoice. Partial payments over several transfers are not modelled.
- **Anyone can anchor any wallet and root.** The contract does not check who anchors. An anchor proves that *someone* wrote this root on that date, not that the right party did. `verify --contract` therefore prints who anchored it, warns when that is not the statement's own wallet, and fails if you pass `--anchorer <address>` and it differs. It also fails if the block range or line count on chain differs from the file. A stranger could write your root first with a wrong range; your own anchor would then revert. The fix is a contract change (anchor only for `msg.sender`), left out so the deployed contract matches the evidence above.
- **The root covers the line hashes only.** Flags, opening and closing balance and the generated time are not in the root, so editing them does not change `verify`. Treat those as a convenience view; the lines are the evidence.
- **Not audited.** Testnet only.

## Security and privacy

- **No keys held.** The CLI reads a TEST key from the environment only for `anchor` and `retract`; the web app never sees a key and signs through your own wallet after a review screen. `.env` is git-ignored; `.env.example` lists names only. No key was found in any of the 25 commits.
- **Personal data:** none stored and no server of ours. Wallet addresses and payments are public chain data read from the RPC in your browser; the invoice CSV you paste stays in the page.
- **Review:** one agent read the whole repository (contract, hashing, browser app, inputs) and the author checked its main findings by hand against the code. They are listed above under Limits, plus hardening shipped: security headers with a content security policy, spreadsheet formula characters in the CSV export neutralised, a block-range cap on the CLI, and range and line-count checks in `verify`. These are leads from reading code, not a formal audit. Not reviewed a second time.

## AI assistance

Written with Claude Code. Some modules were drafted from written specs by helper agents: the anomaly detectors and the statement/verifier by Antigravity (Gemini), the Markdown report and the randomized property tests by free-pi. Every generated file was read, tested and edited before it was committed; for example the report was hardened against link injection, and the property tests were checked by deliberately breaking the code and confirming they fail. See [NOTICE](NOTICE) for third-party software.

## License

MIT. See [LICENSE](LICENSE) and [NOTICE](NOTICE).
