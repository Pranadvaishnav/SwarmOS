# Adversarial test report (real server, real socket.io clients)

Run: `node --import tsx tests/security/adversarial.mjs` — 2026-12-05, server on :8795 with `ENS_DISABLED=1 SETTLEMENT_DISABLED=1`.
Result: **121 PASS, 0 FAIL, 6 INFO** (full output: `run.log`, machine-readable: `results.json`).

| Group | Result | Key evidence |
|---|---|---|
| 1 Owner-only actions / owner token | PASS | worker job:create/cancel → `owner only`; wrong/missing/other-room tokens rejected; no role upgrade |
| 2 Malformed payloads | PASS | 18 bad job:create (incl. budget 26 > demo cap 25, 1.5 MB prompt), 11 bad roomIds, 9 bad register payloads rejected; extra fields stripped; /healthz alive |
| 3 Replayed completion | PASS | duplicate assignmentId → `duplicate`; accepted count unchanged; image byte-identical |
| 4 Cross-worker injection | PASS | `wrong_worker`; victim's assignment not burned |
| 5 Forged results | PASS | wrong length → `bad_length`; zero/random buffers → `spot_check_failed`; tiles redone honestly |
| 6 Stale assignment | PASS | revoked at 30.2 s (`timeout`), reassigned; late completion → `stale` |
| 7 Disconnect mid-task | PASS | tiles reassigned, job completes |
| 8 Rate limiting | PASS | flooder 124/2000 processed, 1876 explicit `rate_limited` acks; other socket latency ≤69 ms |
| 9 Payload cap (2 MB) | PASS | 3 MB binary / JSON → transport closed; server healthy |
| 10 Consent / stop sharing | PASS | sharing without benchmark rejected; stop sharing revokes tiles in ~1 ms |
| 11 Non-member sockets | PASS | no effect; cross-room assignmentId → `unknown_assignment` |
| 12 Origin | INFO | polling from foreign Origin gets no ACAO header; raw WebSocket connects but has no privileges |

## Findings and fixes
| ID | Severity | Finding | Status |
|---|---|---|---|
| F1 | Low | `wrong_worker` rejection leaked the tile's taskId | Fixed (scheduler.ts) — re-run PASS |
| F2 | Low | throttled events silently dropped; client ack hung | Fixed: ack `{ok:false,error:'rate_limited'}` or throttled `error` event — re-run PASS |
| F3 | Info | budget cap only in orchestrator (schema allowed 1000) | Fixed: `LIMITS.maxBudgetUnits = 25`, env may only lower it |

## Not covered here (honest limits)
- ENS spoofing / payout-recipient / payment-confirmation paths (ENS + settlement disabled in this run) — covered by contract tests (packages/tachi) and to be exercised live.
- Spot-check is sampled (24 px/tile): a mostly-correct forgery can pass with probability (1−f)^24. Probabilistic, coordinator-based verification — not proof of computation.
- sessionToken rebinding not attacked. Timing-based checks may flake on slow machines.

---

# Payments / ENS boundary regression (2026-12-05)

Scope: ENS/settlement boundary and `apps/server/src/{orchestrator,settlement,journal,jobLimits,identity,pricing,rooms}.ts`.
Evidence: `apps/server/test/payments.test.ts` (40 vitest tests, mocked ENS + Tachi clients, real Orchestrator/Scheduler/SettlementService/Journal/JobLimiter, real mandelbrot tiles) and `tests/security/payments.mjs` (live server with ENS + settlement enabled against unreachable RPCs whose URLs carry canary secrets; 12 checks).
Regression: `npm test` 117 pass (was 77), typecheck clean, `adversarial.mjs` still 121 PASS / 0 FAIL / 6 INFO. No live chain txs were needed.
Pre-fix check: with the fixes stashed, 14 payments tests and the live canary check FAIL (leaked RPC URL in room log).

| ID | Sev | Finding | Status |
|---|---|---|---|
| P1 | High | Cancelled job never finalized escrow: `openJob` locks the budget on-chain at start, `cancelJob` never called settle/finalize, so each create+cancel locked up to 5-25 tSWARM of the funder allowance forever (drain loop limited only by 30 jobs/h). Same for a completed job with no payees | Fixed: cancel settles verified work and finalizes (refund); completion always settles (`orchestrator.ts`) |
| P2 | High | `job:create` TOCTOU: `room.job` and limiter were set only after `await reserveEscrow`; N concurrent creates all passed "already active", per-room and global caps, each opened its own escrow and orphaned the previous job (locked funds) | Fixed: synchronous per-room `creating` guard + limiter slot recorded before first await, refunded if escrow guard refuses (`orchestrator.ts`, `jobLimits.ts`) |
| P3 | Medium | `reserveEscrow` read-then-reserve across an await: concurrent callers each saw full capacity and over-reserved the allowance | Fixed: serialized (`settlement.ts`) |
| P4 | Medium | Info leak: ENS issue/resolve, escrow, payout, planner and replan error text (viem messages carry `URL: https://...apikey`) was broadcast to every socket in the room via agent log / payment `error`. Reproduced live with canary key | Fixed: `errors.ts` `safeErr` (first line, URLs/keys redacted) at all sites |
| P5 | Medium | Recovery vs live settle race: `recoverJournal` could re-simulate/re-send a receipt whose live payout was in flight (contract blocks double-pay but live path would then report `failed` for a paid receipt) | Fixed: in-flight receipt set skipped by recovery (`settlement.ts`) |
| P6 | Low | Worker dropped while `resolving`/`issuing` was restored via sessionToken with that status, permanently blocking re-registration | Fixed (`rooms.ts`) |
| P7 | Low | Orchestrator trusted `Planner` implementations for spec bounds (relied on `sanitizeSpec` inside LlmPlanner); a throwing `identity.resolve` in createJob would strand the job in `planning` with escrow reserved; NaN/Infinity replan weights accepted; sub-micro budgets rounded to 0 | Fixed: schema+LIMITS check on plan and reduced spec, catch around re-verify, finite weights, `budget too small` |
| P8 | Medium | Not fixed. `recoverJournal` cannot tell "already paid" once the job is finalized: contract checks `job not open` before `receipt used`, so a paid-but-unjournaled receipt is journaled `failed` (money paid, UI/journal say failed). Payout timeouts also journal `failed` though the tx may still mine. Needs a `receiptUsed(bytes32)` read in `packages/tachi` (not my scope) | Open: tachi-engineer |
| P9 | Medium | Not fixed. Rooms are never evicted (`MAX_ROOMS=200`): one client can fill the registry and make the public demo return `server full` until restart; per-socket bucket does not stop new sockets | Open: needs room TTL/GC (backend) |
| P10 | Low | Not fixed. A worker may claim any ENS name (no ownership proof); it cannot redirect pay (recipient = that name's own address) but can impersonate a name in the UI, and an in-room worker with a high price record raises the job worst-case (insufficient-budget DoS, spend still capped by budget). Also each unnamed register with a payoutAddress mints a Sepolia name (issuer gas) with no per-IP/global cap | Open (documented as claimed-identity limitation); suggest global issue rate cap |
| P11 | Info | Identity used for the payee snapshot is the register-time resolution (re-verified at createJob only for workers already sharing); a late-joining/reconnected worker's first tile uses a possibly stale ENS read | Open, by-design trade-off (accrual is synchronous) |

Answers: (1) Recipient is always the ENS-resolved address; claimed payoutAddress ignored when a name is given; claimed foreign subname pays the name's owner; re-register / ENS record change / sessionToken reconnect after the first accepted tile do not redirect (snapshot in `job.payees`). (2) Duplicate/stale/oversized completions, huge claimed `computeMs` and mid-job price changes do not change the amount; one payout per (job, worker); total <= min(budget, worst case) incl. clamp. (3) Unresolved/ineligible/none-identity workers get 0 tiles and 0 payees; identity paths never throw into the scheduler. (4) Reverted/timeout/escrow-failed payouts -> `failed` only; `confirmed` only after the payout promise resolves; recovery is idempotent (see P8 limit). (5)/(7) see P2, P3, P7; planner allocations for ineligible/unknown ids are never recruited, spec/budget pinned on replan. (6) No secrets in /api/infra, /api/version, room state, logs, payment events or server stdout after P4 (live canary run).
