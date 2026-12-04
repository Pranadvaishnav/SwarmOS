# Partner integrations (submission form text)

Facts are from docs/EVIDENCE.md and deployments/. Both integrations have live evidence, on Sepolia and Signet respectively, and on the public deployment.

## ENS

SwarmOS uses ENS on Sepolia (ENSv2). The coordinator is the centralized issuer: it registers `swarmos.eth` and issues one subname per joining device. Each subname carries that device's own Tachi payout address (ENSIP-11 `addr`, coin type `0xD4434849`), ENSIP-26 `agent-context` and `agent-endpoint[web]` records, and custom `swarmos.workloads`, `swarmos.price` and `swarmos.role` records. The coordinator resolves these records live, and a device is recruited only if they advertise `mandelbrot-v1`. The payout address is snapshotted from ENS at the device's first accepted tile. Proof that a device controls its payout key (BIP-340 signature over a single-use nonce) is in progress, and returning devices re-claim their name; neither is verified yet. A scoped `ROLE_SET_TEXT` permission demo ran live. Caveat: the grant is resolver-wide per key, not per subname. Records: `deployments/ens-sepolia.json`, `deployments/ens-permission-demo.json`.

## Tachi

SwarmOS settles tSWARM, a test ERC-20, on Tachi (Bitcoin Signet). `SwarmSettlement` escrows a job budget, pays each (job, worker) once with a unique receipt id, and refunds the remainder on finalize. Faucet BTC was boarded as VTXOs, and gas is paid in sats. Measured cost per job is about 185 + 110 x N sats for N payouts (openJob 135, payout 110, finalize 50). Live runs confirmed payouts with receipt status 1, including the public deployment and a worker-failure run. A real duplicate payout reverted on-chain with `receipt used`. Explorer links: docs/EVIDENCE.md and `deployments/tachi-signet*.json`.
