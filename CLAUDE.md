# SwarmOS — project rules

Tagline: *Your agent. A thousand computers.* Browser-native agent that recruits opted-in devices (QR/link join), runs real Mandelbrot tiles in their Web Workers, verifies, and pays them in a test ERC-20 on **Tachi (Bitcoin Signet)**. Worker identity/capability/payout address come from live **ENS (Sepolia)** resolution.

## Layout (npm workspaces; TS everywhere; packages export ./src/index.ts directly)
- `packages/shared` — wire protocol + zod schemas + LIMITS. **Architect-owned.** Change only with a docs/DECISIONS.md entry.
- `packages/compute` — deterministic mandelbrot-v1 kernel, partition, spotCheck, palettes.
- `packages/ens` — ENS resolution/registration adapter (server-side). Scripts in `packages/ens/scripts`.
- `packages/tachi` — Tachi SDK adapter, settlement client. Contracts in `contracts/`.
- `apps/server` — Express + Socket.IO coordinator, scheduler, planner, settlement orchestration.
- `apps/web` — Vite + React owner/worker UI, Web Worker runtime.

## Invariants (never violate)
- Workers execute ONLY predefined workloads (`SUPPORTED_WORKLOADS`). No remote code, ever.
- All inputs validated with zod against LIMITS on server; worker also enforces LIMITS.
- LLM output is a *proposal*: validated against schema + budget + LIMITS deterministically. LLM never touches keys.
- Server is authoritative for task state. Assignment tokens are single-use; stale/duplicate completions rejected.
- Payment shown `confirmed` only after receipt status verified. Pending/confirmed/failed are distinct.
- Payout recipient = address resolved from ENS at acceptance time, recorded with the payment; never silently redirected later.
- No fake data: no simulated workers, timers pretending to compute, fabricated tx hashes or identities.
- Coordinator is centralized; sampled spot-checks are NOT proof of computation. Say so.
- Secrets only in `.env` (gitignored). Never print private keys.

## Conventions
- npm only. Run tests: `npm test`. Typecheck: `npm run typecheck`.
- Keep files small and focused. No enterprise abstractions.
- Evidence (tx hashes, addresses, test output) → docs/EVIDENCE.md. Progress → docs/STATE.md (replace, don't append).

## Compact Instructions
When compacting, preserve: architecture decisions (docs/DECISIONS.md), acceptance criteria, verified evidence (addresses, tx hashes), active blockers, security assumptions, current milestone and exact next actions. Re-read docs/STATE.md after compaction.
