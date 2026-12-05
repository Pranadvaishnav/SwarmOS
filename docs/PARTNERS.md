# Partner integrations (submission form text)

Facts are from docs/EVIDENCE.md and deployments/. Both integrations have live evidence on the public deployment.

## ENS

SwarmOS uses ENS on Sepolia (ENSv2) as the persistent identity of each device. Devices opt in on the website and are discovered as ephemeral presence, but identity lives in ENS. The coordinator, as centralized issuer, creates a subname at runtime when a device first joins, so no identity is hardcoded. The subname carries the device's Tachi payout address (ENSIP-11 `addr`, coin type `0xD4434849`), ENSIP-26 `agent-context` and `agent-endpoint[web]` records, and `swarmos.workloads`, `swarmos.price` and `swarmos.role` records. Selection and acceptance both re-resolve these records, and a device is recruited only if they advertise `mandelbrot-v1`. Each device signs a BIP-340 proof of its payout key, and returning devices re-claim their name without a new mint. Verified on the public deployment. Caveat: the scoped `ROLE_SET_TEXT` grant is resolver-wide per key, not per subname. Records: `deployments/ens-sepolia.json`, `deployments/ens-permission-demo.json`.

## Tachi

SwarmOS settles tSWARM, a test ERC-20, on Tachi (Bitcoin Signet). Recruited devices receive estimated rewards, but acceptance pays nothing. `SwarmSettlement` escrows the job budget, pays each (job, worker) once with a unique receipt id, and refunds the remainder on finalize. Faucet BTC was boarded as VTXOs, and gas is paid in sats. Measured cost per job is about 185 + 110 x N sats for N payouts. Public recruitment runs confirmed payouts with receipt status 1. A real duplicate payout reverted on-chain with `receipt used`. Explorer links: docs/EVIDENCE.md and `deployments/tachi-signet*.json`.
