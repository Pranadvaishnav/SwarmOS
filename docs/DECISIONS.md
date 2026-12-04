# Decisions

1. **Workload = mandelbrot-v1**, results are raw Uint16 iteration counts (not RGBA). float64 escape-time is deterministic across JS engines → exact sampled spot-checks; owner colours locally.
2. **npm workspaces, TS source exports** (no build step for packages); Vite for web, tsx for server.
3. **Single Node process** serves built web + Socket.IO → one deploy target with WebSocket support.
4. **Settlement granularity:** one Tachi payout per (job, worker) receipt, not per tile — each Tachi tx consumes VTXOs/sats; contract enforces unique receiptId + per-job ceiling.
5. **ENS payout address** stored as ENSIP-11/ENSIP-9 multichain address for Tachi chain (chainId 0x54434849) if confirmed by ENS agent; capability/price as text records.
6. **Tachi address derivation ≠ viem address.** Tachi msg.sender for a key is derived from the BIP-340 even-Y x-only pubkey, so it differs from viem's `privateKeyToAccount` address. All ownership/coordinator/approval logic and any payout address a worker must later *spend from* must use the SDK-derived address (packages/tachi handles this). ENS payout records publish the Tachi-derived address.
7. **Contract tests run on local @ethereumjs/evm (cancun)**, not on Tachi; on-chain negative cases are simulated via evmCall unless funds allow real reverts.
8. **Worker-held payout keys.** Each worker browser generates its own Tachi test key (localStorage), derives its Tachi EVM address (BIP-340 x-only → `evmAddressFromPubKey`), and sends only the address. The server's ENS issuer publishes it as the worker subname's ENSIP-11 addr; settlement pays the address *resolved from ENS*, snapshotted at first accepted tile.
9. **ENS = ENSv2 on Sepolia** (v1 legacy). Worker subnames are PermissionedResolver wildcard records under the parent (one multicall tx per worker). Records: ENSIP-11 addr(coinType 0xD4434849), ENSIP-26 `agent-context`/`agent-endpoint[web]`, custom `swarmos.workloads|price|role`.
10. **Runtime planner:** Gemini (`gemini-3.1-flash-lite` default, plain fetch, responseJsonSchema) → Anthropic → deterministic. One call per job; deterministic validation always applied.
11. **Escrow capacity guard.** `InfraStatus.settlement.escrowCapacity?` (optional, base units) added to packages/shared: min(funder allowance, funder balance) minus in-flight escrows. Server rejects a job whose budget exceeds it before planning (each `openJob` consumes allowance; refunds do not restore it). Re-approval is a bounded local operator action (`packages/tachi/scripts/approve.ts`).
