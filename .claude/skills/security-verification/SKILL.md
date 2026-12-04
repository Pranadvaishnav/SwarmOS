---
name: security-verification
description: SwarmOS threat model and testable security invariants. Load when writing tests, SECURITY.md, or touching payments/auth/validation.
---
# Threat model (public demo, untrusted participants)
Invariants to test: (1) only SUPPORTED_WORKLOADS run; spec validated against LIMITS on server AND worker. (2) owner actions need ownerToken; socket must be room member. (3) completion needs live, matching assignmentId; duplicates/stale rejected. (4) buffer length == w*h*2; spot-check 24 samples (probabilistic, not proof). (5) LLM output re-validated; budget ceiling deterministic; contract enforces per-job ceiling + unique receiptId + onlyCoordinator. (6) payout recipient from ENS snapshot, not client. (7) payment confirmed only after receipt status. (8) rate limits per socket; maxHttpBufferSize. (9) keys only in .env; never logged; server-custodied test wallets disclosed.
Known residual risks: centralized coordinator; sampled verification; cross-network trust (Tachi contract does not read ENS); public demo funding drain bounded by per-job budget + rate limits.
