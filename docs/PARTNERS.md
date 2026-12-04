# Partner integrations (submission form text)

Facts are from docs/EVIDENCE.md and deployments/. Both integrations have live evidence.

## ENS

SwarmOS uses ENS on Sepolia (ENSv2). The coordinator issues a subname per joining device under `swarmos.eth`. Each subname carries that device's own Tachi payout address (ENSIP-11 `addr`, coin type `0xD4434849`), ENSIP-26 `agent-context` and `agent-endpoint[web]` records, and custom `swarmos.workloads`, `swarmos.price` and `swarmos.role` records. The coordinator resolves these live, and a device is recruited only if its ENS records advertise `mandelbrot-v1`. The payout address is snapshotted from ENS at the first accepted tile. A scoped `ROLE_SET_TEXT` permission demo lets an operator change one workload record. Caveat: the grant is resolver-wide per key, not per subname. Records: `deployments/ens-sepolia.json`, `deployments/ens-permission-demo.json`.

## Tachi

SwarmOS settles tSWARM, a test ERC-20, on Tachi (Bitcoin Signet). `SwarmSettlement` escrows a job budget, pays each (job, worker) once with a unique receipt id, and refunds the remainder on finalize. Measured cost per job is about 185 + 110 x N sats for N payouts (openJob 135, payout 110, finalize 50). The live run confirmed two payouts with status 1, and a real duplicate payout reverted with `receipt used`. Explorer links: docs/EVIDENCE.md and `deployments/tachi-signet*.json`.
