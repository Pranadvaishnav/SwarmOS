# SwarmOS — current state

Updated 2026-12-05 (IST morning). Deadline: 2026-12-06 17:30 IST (12:00 UTC).

## Milestones
- A two-browser compute — LIVE VERIFIED (local + public Railway URL).
- B ENS live — LIVE VERIFIED: swarmos.eth registered (Sepolia ENSv2), orchestrator + worker subnames, records, scoped-permission demo (deployments/ens-*.json).
- C Tachi live — LIVE VERIFIED: VTXO boarding, tSWARM + SwarmSettlement deployed, smoke (payout, refund, on-chain duplicate revert) (deployments/tachi-signet*.json).
- D full live paid flow — LIVE VERIFIED locally (cb08ff1): fresh browsers → issued ENS subnames with own payout keys → Gemini plan → 64/64 verified tiles → Tachi payouts, independently verified (EVIDENCE.md).
- Public deploy — LIVE VERIFIED at https://swarmos-production.up.railway.app, revision 3a8769f (/api/version), ENS + Tachi + Gemini enabled; public paid run passed; escrow capacity 500 tSWARM.
- Worker failure recovery — LIVE VERIFIED (--drop-one).

- Key-ownership proof + returning-worker ENS re-claim — LIVE VERIFIED on public (30e448f).

## Deployed
- Public = repo HEAD 9862616 (/api/version verified), ENS + Tachi + Gemini enabled. Server code identical to the live-verified 30e448f (later commits docs/LICENSE/e2e only).

## Human (remaining submission blockers)
- Public GitHub repo (no remote yet; gh CLI not installed) — then push full history.
- Physical-device run on the public URL.
- Demo video (docs/DEMO_SCRIPT.md).
- Submission form: docs/PARTNERS.md text, docs/SUBMISSION.md checklist.
