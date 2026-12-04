# STATE (source of truth — replace, don't append)

Updated 2026-12-05 ~03:30 IST. Deadline: 2026-12-06 17:30 IST (12:00 UTC).

| Milestone | Status | Evidence |
|---|---|---|
| A. 2 independent browser contexts compute via Web Workers | **PASS locally** (2 headless Edge profiles, 64/64 tiles, byte-identical) | EVIDENCE.md; physical 2-device test pending |
| B. ENS registration + records + independent resolution | code + 19 tests; live read-only works; **blocked on Sepolia ETH** | packages/ens/scripts/* ready |
| C. Tachi deploy + state-changing tx | code + 6 local EVM tests; signet deploy simulated; **blocked on signet sats** | packages/tachi/scripts/* ready |
| D. ENS-verified recruitment → compute → Tachi payout | **wired in server** (identity gating, budget check, escrow, per-worker payout, finalize); untested live | apps/server/src/{identity,settlement,pricing,orchestrator}.ts |

Components:
- Planner: Gemini `gemini-3.1-flash-lite` LIVE-verified (1.8 s, injection-resistant); Anthropic optional; deterministic fallback.
- Security: adversarial suite 121 PASS / 0 FAIL (tests/security/REPORT.md).
- Worker wallet: browser-generated Tachi test key (apps/web/src/wallet.ts); address sent as payoutAddress; published to ENS by issuer.
- Frontend: polished owner (orb, swarm, canvas above fold, infra chips, payments) + worker (consent, arrival card, identity, wallet, earnings); screenshots in docs/screenshots. Payment/ENS-issuing states not yet seen live.
- Deploy: Dockerfile (Railway auto-detect; railway.json removed as deprecated); docker image builds + serves SPA, API, Socket.IO locally (verified). Railway WS support verified from docs.

Run: `npm run dev -w apps/server` + `npm run dev -w apps/web`; prod: `npm run build -w apps/web && npm start -w apps/server`.
Tests: `npm test`; e2e `node --import tsx tests/e2e/loop.mjs --browser --browsers=2 --size=1024`.

Next actions (in order):
1. When Sepolia ETH lands (cd packages/ens): `npx tsx scripts/register-parent.ts --label swarmos` → `npx tsx scripts/seed.ts --worker1 <addr> --worker2 <addr> [--orchestrator <addr>]` → set ENS_PARENT_NAME / ORCHESTRATOR_NAME in .env → `npx tsx scripts/resolve.ts worker-alpha.swarmos.eth` → `npx tsx scripts/permission-demo.ts worker-alpha.swarmos.eth` (scoped ROLE_SET_TEXT on swarmos.workloads; caveat: resolver-wide per key).
2. When signet sats land: `npx tsx packages/tachi/scripts/balance.ts` → deploy.ts → smoke.ts.
3. Live D run with 2 browsers; then Railway deploy; physical phone test.
