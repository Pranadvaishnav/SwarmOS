# Partner integrations (submission form text)

Facts are from docs/EVIDENCE.md and deployments/. Public live evidence is from the V2 revision. V3 evidence (per-workload ENS records, consent updates, paid runs on several workloads) is from a local server with live ENS and Tachi.

## ENS

SwarmOS uses ENS on Sepolia (ENSv2) as each device's persistent identity. Devices opt in on the website and are discovered as ephemeral presence; identity lives in ENS. The coordinator, as centralized issuer, creates a subname when a device first joins, so no identity is hardcoded. The subname carries the Tachi payout address (ENSIP-11 `addr`), ENSIP-26 `agent-context` and `agent-endpoint[web]`, and the custom `swarmos.workloads`, `swarmos.price` and `swarmos.role` records. `swarmos.workloads` lists the workloads each device consents to run. Eligibility is per workload: a job goes only to devices whose list includes it, re-checked on accept. A consent change updates only that record, so the name and payout address stay the same. Devices prove control of their payout key with a BIP-340 signature, and returning devices re-claim their name without a new mint. Caveat: the scoped `ROLE_SET_TEXT` grant is resolver-wide per key, not per subname. Records: `deployments/ens-sepolia.json`.

## Tachi

SwarmOS settles tSWARM, a test ERC-20, on Tachi (Bitcoin Signet). Each job opens an escrow. Payouts go only for verified units, across all workloads, with one payout per (job, worker) and a unique receipt id on-chain. Unused budget returns as a separate refund transfer on finalize, so payouts and refund are never merged. Acceptance pays nothing. The UI shows a payment as confirmed only after its receipt status is verified. A real duplicate payout reverted on-chain with `receipt used`. Explorer links and deployment records: `docs/EVIDENCE.md` and `deployments/tachi-signet*.json`.
