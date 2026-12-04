# Resource index

## Tachi (verified from docs.tachibtc.com/evm, 2026-12-05)
- Chain ID `0x54434849` ("TCHI"), used in EIP-712 domains. RPC `https://rpc-signet.tachibtc.com`. Explorer `https://signet.tachibtcscan.com`.
- npm: `@tachibtc/tachi-sdk-ts@0.3.0`, `@tachibtc/tachi-mcp-server@0.10.0` (read-only).
- Deploy/call via SDK `buildDeployTx`/`buildCallTx` → `signEVMTx` → `sendEvmTx`; viem for encoding. solc `evmVersion: cancun` (no Prague).
- Gas in sats from VTXOs: `gasLimit*gasPrice/1000` sats; max 1M gas/tx; no native value in contracts; `evmCall` ~60/min/IP.
- `sendEvmTx` code 0 = mempool only; must poll `getEvmReceipt` and check status. Use `getEvmNonce` for nonce.
- Details: docs/research/tachi.md

## ENS
- Details: docs/research/ens.md
