# SwarmOS — current state

Updated 2026-12-05 (IST morning). Deadline: 2026-12-06 17:30 IST (12:00 UTC).

## Milestones
- A two-browser compute — LIVE VERIFIED (local + public Railway URL).
- B ENS live — LIVE VERIFIED: swarmos.eth registered (Sepolia ENSv2), orchestrator + worker subnames, records, scoped-permission demo (deployments/ens-*.json).
- C Tachi live — LIVE VERIFIED: VTXO boarding, tSWARM + SwarmSettlement deployed, smoke (payout, refund, on-chain duplicate revert) (deployments/tachi-signet*.json).
- D full live paid flow — LIVE VERIFIED locally (cb08ff1): fresh browsers → issued ENS subnames with own payout keys → Gemini plan → 64/64 verified tiles → Tachi payouts, independently verified (EVIDENCE.md).
- Public deploy — LIVE VERIFIED at https://swarmos-production.up.railway.app, revision 3a8769f (/api/version), ENS + Tachi + Gemini enabled; public paid run passed; escrow capacity 500 tSWARM.
- Worker failure recovery — LIVE VERIFIED (--drop-one).

## In flight
- Backend: P8 receiptUsed-first journal recovery, P9 room TTL, P10 ENS issuance caps, DECISIONS #12 server-side key-ownership proof (web side committed 11f2597).
- Public deploy at 6bedf5c (security fixes P1–P7 live, /api/version verified).

## Next (architect)
1. Commit backend work → redeploy → public 2-browser paid run (--require-payments) → evidence.
2. Human: physical-device run and demo video (docs/DEMO_SCRIPT.md).
3. Final docs pass (P8–P10 + proof status), submission checklist.
