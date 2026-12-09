#!/usr/bin/env bash
# Deploys StatementAnchor to Aevum Testnet (chain 44005). Run it yourself, with a TEST wallet.
#
# One time, before this script (you type the test key and choose a password; nothing is stored in this repo):
#   cast wallet import aevum-deployer --interactive
#
# Then:   bash scripts/deploy.sh
set -euo pipefail
cd "$(dirname "$0")/.."

# On some Macs `forge` is Atlassian's tool; Homebrew's Foundry may be called forge-foundry.
FORGE="$(command -v forge-foundry || command -v forge)"
"$FORGE" --version | grep -qi "forge Version" || { echo "Could not find Foundry's forge. Install Foundry: https://getfoundry.sh"; exit 1; }

RPC="${TALLY_RPC:-https://rpc-test.qday.info}"
ACCOUNT="${TALLY_KEYSTORE_ACCOUNT:-aevum-deployer}"

CHAIN="$(cast chain-id --rpc-url "$RPC")"
[ "$CHAIN" = "44005" ] || { echo "Expected chain 44005, the RPC says $CHAIN. Nothing deployed."; exit 1; }

"$FORGE" build
echo "Deploying with keystore account '$ACCOUNT' (it will ask for your keystore password)..."
"$FORGE" create contracts/StatementAnchor.sol:StatementAnchor --rpc-url "$RPC" --account "$ACCOUNT" --broadcast
echo
echo "Copy the 'Deployed to' address above. Then anchor a statement with:"
echo "  TALLY_PRIVATE_KEY=0x... npx tsx src/cli.ts anchor out/statement.json --contract <that address>"
