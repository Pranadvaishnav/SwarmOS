# SwarmOS — current state

Updated 2026-12-06. Internal target 2026-12-06 22:30 IST; final deadline 2026-12-07 05:30 IST.

## Deployed
- https://swarmos-production.up.railway.app — V3 + wallet, `/api/version` = `06c123f`. ENS issuing, Tachi enabled, Gemini planner. Escrow capacity 400 tSWARM (bounded allowance).
- GitHub https://github.com/Pranadvaishnav/SwarmOS: `main` = V3; branch `v3` kept; rollback tag `v2-known-good` (V2 server 0ee371f).

## Milestones (LIVE VERIFIED, evidence in EVIDENCE.md)
- V2: compute, ENS identities + key proof, Tachi escrow/payout/refund, AirDrop-style recruitment, returning identity (public + owner's physical devices, 11/11 checklist reported).
- V3 public: recruitment (Mandelbrot) and image-filter jobs paid and independently verified.
- V3 local with live ENS/Tachi/Gemini: matmul, Monte Carlo π, Leave job (real button), consent change updates only `swarmos.workloads`, identity persists across recruit → QR, pipelining.

- V3 physical devices (owner-reported): image filter on 2 phones, Monte Carlo, matmul; wallets persisted.
- Wallet send mechanism verified on-chain (treasury one-off, tx bbebc60d…); full faucet → boarding → browser send not run end to end.

## Tests
- `npm test` 320 pass; typecheck clean; security adversarial 121/0/6, payments 12/0, recruit 26/0.

## Human (remaining)
- Demo video (docs/DEMO_SCRIPT.md).
- Submission form (docs/PARTNERS.md, docs/SUBMISSION.md).
