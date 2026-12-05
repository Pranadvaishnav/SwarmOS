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

---

# Recruitment (AirDrop-style providers, DECISIONS #13) — branch feature/recruitment

Evidence: `apps/server/test/recruit-adv.test.ts` (23 vitest tests; mocked ENS + Tachi client, real Orchestrator/Recruiter/Scheduler/SettlementService) and `tests/security/recruit.mjs` (live server, real sockets, 26 checks, port 8797, no keys, ENS/settlement disabled so protocol-level only).
Regression: `npm test` all suites pass (154 server tests), typecheck clean, `adversarial.mjs` 121 PASS / 0 FAIL / 6 INFO, `payments.mjs` 12 PASS, `recruit.mjs` 26 PASS. No live txs.
Pre-fix: with the `index.ts` fix stashed, 2 live checks FAIL (R-1); with the `orchestrator.ts` fix removed, the session-token test FAILS (R-2).

| ID | Sev | Finding | Status |
|---|---|---|---|
| R-1 | Medium | A socket registered as a provider could also `room:join` (worker) or `room:create` (owner). When later recruited elsewhere, `s.data` was overwritten, leaving it a worker in two rooms: the first room kept assigning tiles to a socket whose completions were silently ignored (stalls until timeout), and an owner could lose control of its own room socket | Fixed: `index.ts` rejects room:create / room:join from a registered provider socket |
| R-2 | Low | After release the recruit's `sessionToken` stayed in `room.sessions`, so the device could re-enter that room as a plain worker with its old identity even though acceptance authorizes one job only | Fixed: `releaseRecruits` deletes the session (`orchestrator.ts`) |
| R-3 | Info | Self-reported `benchItersPerMs` (max 1e7) and `maxConcurrent` (max 4) decide candidate ranking (top 12) and planned share; they never touch price or payout. An ENS-eligible provider can claim a huge benchmark to win selection and then stall; tiles time out (30 s) and are reassigned. Bounded by sybil cost (ENS issuance caps) | Open, documented |
| R-4 | Info | Candidate price/budget check uses the register-time ENS price. It is safe: join re-resolves ENS and `eligible(w, maxPrice)` excludes any recruit whose fresh price exceeds the job max (tested: no tiles, no payee) | By design |
| R-5 | Info | A recruited device has no explicit "leave job" event; it can only disconnect. A job whose recruits stop sharing stays running until cancelled, keeping providers `busy`. Providers also leave the room before late payment events reach them (earned shows via ENS/explorer, not live) | Open (UX/backend) |
| R-6 | Info | The providers directory (ENS name, payout address, status, bench) is broadcast to every owner by design; it contains no IP, socket id, nonce, proof or session token (verified live and in unit tests) | By design |

Questions answered (all held under attack unless listed above):
- Spoofed acceptance: other provider, owner A/B sockets, room worker, unconnected socket, malformed id all get `not your invitation` / schema reject with the invitation still pending and still acceptable by its target.
- Replay / double accept, accept after expiry, after cancel, after job end: rejected, no extra membership, provider back to idle.
- Flooding: per-provider cap holds across many rooms; global invite cap holds; create/cancel loops are bounded by the job limiter.
- Two owners racing for one provider: one invitation, one membership, `s.data.roomId` equals the inviting room. Accept cannot place a provider elsewhere: `recruit:respond` takes only `invitationId` (extra roomId/jobId/workerId fields are stripped; the invite carries no roomId).
- Forged data: price and payout are never client inputs; a proof signed by another key leaves the provider ineligible and never invited; ENS payout re-pointed, workload revoked or price raised between invite and accept means no membership or no tiles.
- Money: acceptance pays 0; payee only for accepted tiles; total <= budget even with bench 1e7; an over-budget-priced provider is never invited.
- Disconnects at pending, accepted-not-joined, computing and settling: no membership or stale invite left behind; the leaver is still paid for accepted tiles to its snapshot recipient; escrow finalized exactly once; no double payout.
- Release: provider idle and re-recruitable, socket state cleared, no further task assignment, stale session token inert.
