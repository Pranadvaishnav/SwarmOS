---
name: swarm-architecture
description: SwarmOS architecture, component boundaries, state machines and invariants. Load before changing cross-component behaviour or packages/shared.
---
# SwarmOS architecture
Layers: Interaction (apps/web) · Agent intelligence (apps/server planner) · Distributed execution (Socket.IO + Web Workers) · Identity (ENS Sepolia, packages/ens) + Settlement (Tachi Signet, packages/tachi).

Wire contract: `packages/shared/src/protocol.ts` (EV names, zod schemas, LIMITS). Architect-owned.

Task FSM: pending → assigned(assignmentId, deadline) → accepted | (timeout|disconnect|reject) → pending. assignmentId single-use. Server authoritative.
Job FSM: planning → running → settling → completed | failed | cancelled.
Payment FSM: pending → confirmed (receipt status=success) | failed. One payout per (job, worker) receipt.

Eligibility: worker sharing=true AND ENS identity resolved AND advertises mandelbrot-v1 AND has Tachi payout address. Recipient snapshot taken at acceptance.

Off-chain: presence, heartbeats, benchmarks, task state, results. On-chain: identity/capability/payout records (ENS), job budget + payouts (Tachi). Coordinator bridges both (trusted).
