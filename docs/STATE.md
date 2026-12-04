# SwarmOS — current state

Updated 2026-12-05 (IST morning). Deadline: 2026-12-06 17:30 IST (12:00 UTC).

## Milestones
- A two-browser compute — LIVE VERIFIED (local + public Railway URL).
- B ENS live — LIVE VERIFIED: swarmos.eth registered (Sepolia ENSv2), orchestrator + worker subnames, records, scoped-permission demo (deployments/ens-*.json).
- C Tachi live — LIVE VERIFIED: VTXO boarding, tSWARM + SwarmSettlement deployed, smoke (payout, refund, on-chain duplicate revert) (deployments/tachi-signet*.json).
- D full live paid flow — LIVE VERIFIED locally (cb08ff1): fresh browsers → issued ENS subnames with own payout keys → Gemini plan → 64/64 verified tiles → Tachi payouts, independently verified (EVIDENCE.md).
- Public deploy — LIVE at https://swarmos-production.up.railway.app, but running an OLD revision (pre-ENS/Tachi config). Needs redeploy with ENS_PARENT_NAME/ORCHESTRATOR_NAME and final HEAD + /api/version check.

## In flight
- Backend agent: escrow-capacity guard (bounded 200 tSWARM approval), public job rate limits, /api/version build provenance, dup log fix, `--drop-one` worker-failure e2e.
- ENS agent: orchestrator agent-endpoint[web] = public URL; ETH remaining; full tx hashes in deployments.
- Frontend agent: live-flow screenshots (owner desktop, worker phone) + visual fixes.

## Next (architect)
1. Review + commit agent work; final Railway redeploy (clean HEAD snapshot + build-info.json) and verify /api/version commit hash, ENS+settlement enabled on public infra.
2. Public live paid run against the Railway URL; physical-device procedure for the human.
3. Security regression on ENS/payment boundaries; README/SECURITY live-evidence update; Sonnet judge review; demo script; partner descriptions; submission checklist.
