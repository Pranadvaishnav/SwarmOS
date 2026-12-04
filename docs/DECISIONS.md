# Decisions

1. **Workload = mandelbrot-v1**, results are raw Uint16 iteration counts (not RGBA). float64 escape-time is deterministic across JS engines → exact sampled spot-checks; owner colours locally.
2. **npm workspaces, TS source exports** (no build step for packages); Vite for web, tsx for server.
3. **Single Node process** serves built web + Socket.IO → one deploy target with WebSocket support.
4. **Settlement granularity:** one Tachi payout per (job, worker) receipt, not per tile — each Tachi tx consumes VTXOs/sats; contract enforces unique receiptId + per-job ceiling.
5. **ENS payout address** stored as ENSIP-11/ENSIP-9 multichain address for Tachi chain (chainId 0x54434849) if confirmed by ENS agent; capability/price as text records.
6. **Tachi address derivation ≠ viem address.** Tachi msg.sender for a key is derived from the BIP-340 even-Y x-only pubkey, so it differs from viem's `privateKeyToAccount` address. All ownership/coordinator/approval logic and any payout address a worker must later *spend from* must use the SDK-derived address (packages/tachi handles this). ENS payout records publish the Tachi-derived address.
7. **Contract tests run on local @ethereumjs/evm (cancun)**, not on Tachi; on-chain negative cases are simulated via evmCall unless funds allow real reverts.
