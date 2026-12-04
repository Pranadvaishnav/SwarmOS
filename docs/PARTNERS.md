# Partner integrations (submission form text)

Facts are from docs/EVIDENCE.md and deployments/. Both integrations have live evidence, including the public deployment.

## ENS

SwarmOS uses ENS on Sepolia (ENSv2). The coordinator is the centralized issuer: it registers `swarmos.eth` and issues one subname per joining device at runtime, so no identity is hardcoded. Each subname carries the device's Tachi payout address (ENSIP-11 `addr`, coin type `0xD4434849`), ENSIP-26 `agent-context` and `agent-endpoint[web]` records, and `swarmos.workloads`, `swarmos.price` and `swarmos.role` records. The coordinator resolves these live. A device is recruited only if they advertise `mandelbrot-v1`, and its payout address is snapshotted from ENS at its first accepted tile. Each device signs a BIP-340 proof of its payout key, and returning devices re-claim their name without a new mint. Both were verified in two public paid runs. A scoped `ROLE_SET_TEXT` demo ran live; its grant is resolver-wide per key, not per subname. Records: `deployments/ens-sepolia.json`, `deployments/ens-permission-demo.json`.

## Tachi

SwarmOS settles tSWARM, a test ERC-20, on Tachi (Bitcoin Signet). `SwarmSettlement` escrows a job budget, pays each (job, worker) once with a unique receipt id, and refunds the remainder on finalize. Faucet BTC was boarded as VTXOs, and gas is paid in sats. Measured cost per job is about 185 + 110 x N sats for N payouts. Live runs confirmed payouts with receipt status 1, including the public deployment. A real duplicate payout reverted on-chain with `receipt used`. Explorer links: docs/EVIDENCE.md and `deployments/tachi-signet*.json`.
