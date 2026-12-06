# SwarmOS submission checklist

Status key: **Done** = in the repo and backed by evidence. **Pending** = needs a human action or a later run. Evidence pointers are to files in this repo.

## ENS track

| Item | Status | Evidence |
|---|---|---|
| ENS drives identity, eligibility and payout address (not client claims) | Done | README "ENS integration"; `packages/ens/src`, `apps/server/src/identity.ts` |
| Parent `swarmos.eth` registered on Sepolia (ENSv2) | Done | `deployments/ens-sepolia.json` (registrar and resolver recorded) |
| Subnames issued at runtime; no hardcoded worker identities | Done | EVIDENCE.md "Milestone D", "Public deployment with ENS + Tachi" |
| ENSIP-11 multichain `addr` at coin type `0xD4434849` | Done | `packages/ens/src/constants.ts`; `deployments/ens-sepolia.json` |
| ENSIP-26 `agent-context` and `agent-endpoint[web]` | Done | EVIDENCE.md "ENS follow-up" (orchestrator endpoint set) |
| Custom `swarmos.workloads`, `swarmos.price`, `swarmos.role` records gate recruitment and price | Done | README "ENS integration"; EVIDENCE.md "Milestone D" (eligible=true) |
| Live resolution command for judges | Done | `packages/ens/scripts/resolve.ts <name>` |
| Key-ownership proof (BIP-340) and returning-worker re-claim, live on public deployment | Done | EVIDENCE.md "Key-ownership proof + returning-worker ENS re-claim" |
| Scoped `ROLE_SET_TEXT` permission demo, with resolver-wide caveat stated | Done | `deployments/ens-permission-demo.json`; SECURITY.md limitation 4 |
| ENS limitations stated (centralized issuer, proof shows key not person) | Done | README "ENS limitations"; SECURITY.md |

## Tachi track

| Item | Status | Evidence |
|---|---|---|
| Test ERC-20 tSWARM and SwarmSettlement deployed on Tachi Signet | Done | `deployments/tachi-signet.json`; README "Contracts" |
| Successful deploy, approve, and escrow transactions linked to the explorer | Done | README "Successful transactions" |
| Escrow → per-worker payout (unique receiptId) → finalize refund, live | Done | `deployments/tachi-signet-smoke.json`; EVIDENCE.md "Tachi (Bitcoin Signet)" |
| On-chain duplicate payout revert (status 0, `receipt used`) | Done | README reverted-transaction link; EVIDENCE.md |
| Live paid runs with receipts verified (status 1) and balances checked | Done | EVIDENCE.md "Milestone D", "Public deployment with ENS + Tachi", "Worker failure recovery", "Key-ownership proof" |
| Independent read-only verification script | Done | `packages/tachi/scripts/verify.ts` |
| Agent autonomy stated (planning, recruitment, replanning, verification, payment initiation) | Done | README "What the agent does on its own" |
| Off-chain components stated | Done | README "What is off-chain" |
| Key custody, spending controls, trusted services, limitations | Done | README "Tachi integration"; SECURITY.md |
| Per-job cost measured | Done | EVIDENCE.md "Tachi (Bitcoin Signet)" (185 + 110 x N sats) |

## Recruitment (AirDrop-style, consent-first)

| Item | Status | Evidence |
|---|---|---|
| Devices opt in on the website ("Offer computing power" → "Make me available"); presence is ephemeral | Done | Screenshots `docs/screenshots/provider-mobile-consent.png`, `provider-mobile-waiting.png`; DECISIONS.md #13 |
| Agent filters deterministically, Gemini selects, devices get an accept/decline invitation | Done | EVIDENCE.md "AirDrop-style recruitment with Gemini planner"; `docs/screenshots/provider-mobile-invitation.png` |
| Accepted devices join automatically; acceptance pays nothing | Done | EVIDENCE.md "AirDrop-style recruitment — LIVE VERIFIED on the PUBLIC deployment"; DECISIONS.md #13 |
| Live public recruitment run (2 fresh browsers, 64/64 tiles, identical image, payouts status 1) | Done | EVIDENCE.md (public section); README "Live evidence" |
| Recruitment protocol and abuse controls under attack | Done. R-1 and R-2 fixed; R-3 to R-6 informational | `tests/security/REPORT.md` "Recruitment"; SECURITY.md "Recruitment findings" |
| Honest scope: not a native AirDrop integration; no Bluetooth, proximity or OS notifications | Done | README (top), SECURITY.md limitations 12 to 16 |
| Public wall time documented as network-bound | Done | README "Recruitment timing"; EVIDENCE.md |

## V3 (multi-workload engine, branch `v3`)

V3 evidence is local (one machine, live ENS Sepolia, Tachi Signet and Gemini, headless browsers). It is not yet on the public deployment.

| Item | Status | Evidence |
|---|---|---|
| Four audited workloads (`mandelbrot-v1`, `image-filter-v1`, `matmul-v1`, `montecarlo-pi-v1`); no user code is executed; unknown ids are rejected | Done (local) | DECISIONS.md #14; `packages/shared/src/workloads.ts`; SECURITY.md invariants 15 to 16 |
| Image-filter full flow: owner upload with consent, Gemini picks the workload, recruited devices, paid, refund shown separately | Done (local) | EVIDENCE.md "V3 integration" |
| Matmul-v1 and Monte Carlo live and paid | Done (local) | EVIDENCE.md "V3 integration" |
| Per-device workload consent, published to ENS `swarmos.workloads`; a consent change updates only that record | Done (local) | EVIDENCE.md "Returning identity + consent change"; `packages/ens/src/index.ts` |
| Eligibility per workload, re-checked on accept | Done (local) | README "ENS integration"; DECISIONS.md #14 |
| Planner refusal stands only if the deterministic classifier also finds no workload (fix 7a24c37) | Done | EVIDENCE.md "V3 integration" |
| Telemetry: measured phases and per-device contributions; device compute labelled self-reported; refund as a separate transfer | Done (local) | DECISIONS.md #14; job summary (`apps/web/src/components/owner/JobSummary.tsx`) |
| Leave job: verified units paid, in-flight units not paid | Done (local, live ENS/Tachi): real "Leave job" button, 4 in-flight tiles reassigned, leaver paid exactly for its 1 verified tile | EVIDENCE.md "V3 final-pass checks" |
| Pipelining (persistent pool, bounded prefetch) and the task-packet limiter fix | Done (local) | EVIDENCE.md "V3 integration", "Pipelining merged"; README "Performance" |
| Recruit job waits up to 60 s for an eligible device (commit `edb118f`) | Done (local) | EVIDENCE.md "V3 integration" |
| Automated tests: `npm test` 320 pass, typecheck clean | Done | EVIDENCE.md "Wallet persistence + My Wallet" |
| Security suites against V3: adversarial 121 PASS / 0 FAIL / 6 INFO; payments 12/0; recruit 26/0 | Done (local) | SECURITY.md "V3 integration run" |
| Physical multi-device run on V3 | Done (owner-reported, public): image filter on 2 phones 96/96, Monte Carlo 10M samples, matmul 2×3·3×2; wallets persisted; per-device earnings bug found and fixed (`010f448`) | EVIDENCE.md "V3 physical-device test" |
| **Public V3 deployment** (Railway, `/api/version`, public V3 paid runs) | **Done.** Current `/api/version` = `06c123f`; public recruitment and image-filter runs paid and independently verified on V3 | README "Live evidence"; EVIDENCE.md "V3 public deployment" |
| Demo video (3 to 4 min, V3 order) | Pending (human). Script is in `docs/DEMO_SCRIPT.md` | `docs/DEMO_SCRIPT.md` |
| Wallet: persistence (address → ENS name reuse), My Wallet (balance, history, send, backup/restore, fee funding address) | Done; send mechanism verified on-chain with a funded treasury key (tx bbebc60d…); full faucet → boarding → browser send not run end to end | EVIDENCE.md "Wallet persistence + My Wallet", "Wallet: fund transaction fees" |

## General

| Item | Status | Evidence |
|---|---|---|
| Tagline and one-paragraph description | Done | README top |
| Live demo URL | Done (public, ENS and Tachi enabled). Check `/api/version` for the commit; redeploy the final commit before submitting | README "Live demo"; EVIDENCE.md "Public deployment with ENS + Tachi" |
| Architecture diagram | Done | README "Architecture" (Mermaid) |
| Repository layout | Done | README "Repository layout" |
| Run instructions (`npm install`, `npm run dev`, `npm test`) | Done | README "Run locally" |
| Environment variables documented, no secret values | Done | `.env.example` (names, comments, no values) |
| Deployment manifests | Done | `deployments/ens-sepolia.json`, `deployments/ens-permission-demo.json`, `deployments/tachi-signet.json`, `deployments/tachi-signet-smoke.json` |
| Security threat model, invariants, test results, limitations | Done | SECURITY.md; `tests/security/REPORT.md` (121 PASS, 0 FAIL, 6 INFO) |
| Payments and ENS boundary regression (P1 to P10 fixed; P11 accepted) | Done. P8 to P10 unit-tested, not exercised on-chain | `tests/security/REPORT.md`; SECURITY.md |
| Automated tests | Done. Last recorded: 185 pass (`npm test`: 5 + 19 + 6 + 155 across workspaces) | `tests/security/REPORT.md` |
| Evidence ledger with dated, verified facts | Done | `docs/EVIDENCE.md` |
| Partner descriptions for the form (ENS and Tachi) | Done | `docs/PARTNERS.md` |
| Demo walkthrough script (3 to 4 minutes, shot list, checklist) | Done as a script | `docs/DEMO_SCRIPT.md` |
| License | Done (MIT) | `LICENSE` (commit 056dc5c) |
| Lockfile | Done at this pass: `package-lock.json` shows no uncommitted changes in `git status`. Re-check at the final commit | `package-lock.json` |
| Public GitHub repository | Done | https://github.com/Pranadvaishnav/SwarmOS (full history; secret scan of all history clean before push) |
| Demo video | **Pending (human).** No video has been recorded | `docs/DEMO_SCRIPT.md` is the script only |
| Physical multi-device run | **Reported passed by the owner** (human-reported; no tx hashes recorded for it). Automated evidence is headless browsers on the public deployment | EVIDENCE.md |
| Final-commit redeploy and `/api/version` check | **Re-check before submitting.** Recruitment was live-verified on `77ae2af`; later commits are docs, evidence and e2e only. Redeploy if HEAD moves and confirm `/api/version` | EVIDENCE.md "AirDrop-style recruitment — LIVE VERIFIED on the PUBLIC deployment" |
