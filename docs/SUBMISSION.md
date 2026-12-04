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
| Automated tests | Done. Last recorded: 117 pass (`npm test`) | `tests/security/REPORT.md` |
| Evidence ledger with dated, verified facts | Done | `docs/EVIDENCE.md` |
| Partner descriptions for the form (ENS and Tachi) | Done | `docs/PARTNERS.md` |
| Demo walkthrough script (3 to 4 minutes, shot list, checklist) | Done as a script | `docs/DEMO_SCRIPT.md` |
| License | Done (MIT) | `LICENSE` (commit 056dc5c) |
| Lockfile | Done at this pass: `package-lock.json` shows no uncommitted changes in `git status`. Re-check at the final commit | `package-lock.json` |
| Public GitHub repository | **Pending (human)** | Not created by this work |
| Demo video | **Pending (human).** No video has been recorded | `docs/DEMO_SCRIPT.md` is the script only |
| Physical multi-device run | **Pending (human).** Evidence so far is two headless browsers plus public runs | EVIDENCE.md |
| Final-commit redeploy and `/api/version` check | **Pending.** Current public deployment is commit `30e448f` per EVIDENCE.md; redeploy if HEAD moves | EVIDENCE.md "Key-ownership proof" |
