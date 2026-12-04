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
