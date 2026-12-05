# SwarmOS — current state

Updated 2026-12-05. Deadline: 2026-12-06 17:30 IST (12:00 UTC).

## Milestones (all LIVE VERIFIED, evidence in EVIDENCE.md)
- A two-browser compute (local + public).
- B ENS live: swarmos.eth (Sepolia ENSv2), orchestrator + worker subnames, records, scoped-permission demo.
- C Tachi live: VTXO boarding, tSWARM + SwarmSettlement, smoke (payout, refund, duplicate revert).
- D full paid flow, local and public; worker failure recovery (--drop-one).
- Key-ownership proof + returning-worker ENS re-claim (public, 30e448f).
- AirDrop-style recruitment (DECISIONS #13): local with Gemini, and public at 77ae2af (2 payouts, receipts status 1).

## Deployed
- https://swarmos-production.up.railway.app — recruitment verified on 77ae2af. Later commits are docs/evidence/e2e only; redeploy to HEAD and check /api/version before submitting.
- GitHub: https://github.com/Pranadvaishnav/SwarmOS (main pushed; feature/recruitment frozen at 58c2600).

## Tests
- `npm test`: 184 pass (5 + 19 + 6 + 154). Security suites: adversarial 121/0/6, payments 12, recruit 26.

## Human (remaining submission items)
- Demo video (docs/DEMO_SCRIPT.md).
- Submission form: docs/PARTNERS.md text, docs/SUBMISSION.md checklist.
- Physical-device run: reported passed by owner (no tx details recorded).
