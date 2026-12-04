# SwarmOS

**Your agent. A thousand computers.**

SwarmOS lets an owner describe a compute job in plain language, and an agent turns it into a plan and recruits browsers that have opted in to help. Each device joins by QR code or link, is identified by a live ENS name, and renders real Mandelbrot tiles in its Web Workers. The coordinator spot-checks results and pays each device in a test ERC-20 (tSWARM) on Tachi (Bitcoin Signet).

Testnet prototype. Test tokens only. See [SECURITY.md](SECURITY.md) for threat model and limitations.

## How it works

1. **Owner** creates a room and describes a job (for example, a render of a fractal view). Budget is set by the coordinator, capped at 25 test tokens.
2. **Agent plans** the job. A single LLM call (Gemini by default, Anthropic optional) proposes a render spec and allocations. The output is validated against zod schemas and `LIMITS`; if it fails, a deterministic planner is used and labelled as such.
3. **Devices join** by QR code or link and consent to share compute. Each device runs a benchmark in a Web Worker.
4. **ENS identity.** Each device's worker name and its capabilities (workload, price, payout address) are resolved live from ENS on Sepolia. Ineligible devices get no work.
5. **Tiles run** in Web Workers. The coordinator assigns single-use tile assignments and rejects stale, duplicate, or wrong-worker results.
6. **Spot-check.** The coordinator recomputes 24 sampled pixels per tile. This is probabilistic coordinator-side verification, not proof of computation.
7. **Payout.** Accepted work is priced with the worker's ENS price and paid in tSWARM on Tachi Signet, one payout per (job, worker), enforced on-chain by a unique receipt id.

## Architecture

```mermaid
flowchart LR
  Owner[Owner browser<br/>React UI] -- Socket.IO --> Server
  Device[Device browser<br/>Web Worker runtime] -- Socket.IO --> Server
  subgraph Server[Coordinator - Express + Socket.IO]
    Planner[Planner<br/>Gemini / Anthropic / deterministic]
    Sched[Scheduler<br/>single-use assignments, spot-check]
    Ident[Identity<br/>ENS resolve + issue]
    Settle[Settlement<br/>journal + payouts]
  end
  Planner --> Sched
  Ident --> Sched
  Sched --> Settle
  Ident -- resolve / issue --> ENS[(ENS - Sepolia)]
  Settle -- payout / escrow --> Tachi[(tSWARM on Tachi Signet)]
```

## Repository layout

| Path | Purpose |
|---|---|
| `packages/shared` | Wire protocol, zod schemas, `LIMITS`, supported workloads (architect-owned) |
| `packages/compute` | Deterministic `mandelbrot-v1` kernel, tile partition, spot-check, palettes |
| `packages/ens` | ENS resolution, eligibility, and registration adapter; scripts in `packages/ens/scripts` |
| `packages/tachi` | Tachi SDK adapter, settlement client; scripts in `packages/tachi/scripts` |
| `contracts/` | `SwarmToken.sol` (tSWARM test ERC-20), `SwarmSettlement.sol` (escrow, payouts) |
| `apps/server` | Express + Socket.IO coordinator: rooms, scheduler, planner, identity, settlement |
| `apps/web` | Vite + React owner and worker UI, Web Worker runtime |
| `tests/security` | Adversarial suite against a real server (`adversarial.mjs`, `REPORT.md`) |
| `tests/e2e` | Multi-browser end-to-end loop (`loop.mjs`) |
| `docs/` | `DECISIONS.md`, `STATE.md`, `EVIDENCE.md`, `BLOCKERS.md`, research notes |

## Run locally

Requirements: Node 20 or later (Dockerfile uses Node 22).

```bash
npm install
npm run dev          # starts apps/server and apps/web (root script uses "&")
npm test             # runs every workspace's test script
npm run typecheck    # typechecks every workspace
```

On Windows PowerShell, where the root `&` background syntax may not work, run the two dev servers in separate terminals:

```bash
npm run dev -w apps/server
npm run dev -w apps/web
```

Production-style single service:

```bash
npm run build -w apps/web
npm start -w apps/server
```

Security suite (needs the server on its own port; ENS and settlement disabled):

```bash
node --import tsx tests/security/adversarial.mjs
```

Copy `.env.example` to `.env` and fill in test keys only. Without any LLM key the deterministic planner is used. Without ENS or Tachi keys, identity and settlement report as disabled.

### Environment variable names

From `.env.example` (names only; never commit values):

- `PORT`, `PUBLIC_ORIGIN`
- `GEMINI_API_KEY`, `ANTHROPIC_API_KEY`, `PLANNER_MODEL`
- `SEPOLIA_RPC_URL`, `SEPOLIA_DEPLOYER_PRIVATE_KEY`, `ENS_PARENT_NAME`
- `TACHI_RPC_URL`, `TACHI_COORDINATOR_PRIVATE_KEY`, `TACHI_DEMO_FUNDER_PRIVATE_KEY`

Also read by the code but not listed in `.env.example`: `DEMO_MAX_BUDGET`, `DEFAULT_WORKER_PRICE`, `ORCHESTRATOR_NAME`, `DATA_DIR`, `CORS_ORIGIN`, `ENS_DISABLED`, `SETTLEMENT_DISABLED`.

## How we use ENS

ENS is the authoritative source of worker identity in the code (`packages/ens`, `apps/server/src/identity.ts`):

- **Sepolia, ENSv2.** The parent name is registered by `packages/ens/scripts/register-parent.ts`. Worker subnames are written as records on the parent's PermissionedResolver (`seed.ts`, `issue.ts`).
- **Records per worker:** ENSIP-11 `addr` at the Tachi coin type (`0xD4434849`) as the payout address; ENSIP-26 `agent-context` and `agent-endpoint[web]`; custom text records `swarmos.workloads`, `swarmos.price`, and `swarmos.role`.
- **Live resolution.** `resolve()` reads records and returns an eligibility verdict. A worker is eligible only if it advertises `mandelbrot-v1`, has an integer price, and has a payout address. Resolution failures return an ineligible identity with a reason and never throw.
- **Payout snapshot.** The recipient and price are taken from ENS at the worker's first accepted tile and recorded with the payment.
- **Scoped permission demo (not yet run live).** `packages/ens/scripts/permission-demo.ts` is written to grant an operator `ROLE_SET_TEXT` on one key and check that it cannot set the address record. Caveat: the grant is resolver-wide per key (see SECURITY.md).

## How we use Tachi

Tachi Signet is used through `@tachibtc/tachi-sdk-ts` (`packages/tachi`):

- **tSWARM** (`contracts/SwarmToken.sol`) is a test ERC-20 ("SwarmOS Test Credit").
- **SwarmSettlement** (`contracts/SwarmSettlement.sol`) escrows a job budget with `openJob`, pays each (job, worker) once via `payout` (unique receipt id, per-job budget ceiling, coordinator-only), and refunds the remainder on `finalizeJob`.
- **Receipts.** The coordinator sends transactions with the SDK signer, polls the receipt, and marks a payment `confirmed` only when `status === 1`.
- **Settlement journal.** Intent is written before each payout, so accepted-but-unsettled payouts are retried or recognised after a restart (`apps/server/src/journal.ts`).
- **Deploy and smoke scripts:** `packages/tachi/scripts/deploy.ts`, `smoke.ts`, `balance.ts`.
- **Address note.** Tachi's EVM sender address for a key is derived from its BIP-340 x-only public key, so it can differ from the viem address for the same key. The SDK-derived address is used everywhere.

## Live evidence

Full, dated records are in [docs/EVIDENCE.md](docs/EVIDENCE.md). Summary of what is recorded there:

| Area | Status | Evidence |
|---|---|---|
| Runtime planner (Gemini) | **Live-verified:** one live call, `planner: llm`, injection text did not change budget | EVIDENCE.md, "Runtime planner (live)" |
| Compute loop, two headless browser contexts | **Verified locally:** 64/64 tiles accepted, 1024x1024 image byte-identical to reference | EVIDENCE.md, "Compute loop" |
| Physical multi-device test | **Pending** | EVIDENCE.md |
| Security suite | **121 PASS, 0 FAIL, 6 INFO** | tests/security/REPORT.md |
| Docker image | **Built and served locally** (`/healthz`, SPA, Socket.IO) | EVIDENCE.md, "Deployment readiness" |
| ENS on Sepolia (registration, records, resolution) | **Pending.** Scripts ready; live registration awaits funding. Live read-only resolution is in the ENS tests | EVIDENCE.md, "ENS (Sepolia)" |
| Tachi Signet deployment and payouts | **Pending.** Contract tests pass on a local EVM only; signet deploy was simulated, no transaction sent | EVIDENCE.md, "Tachi (Bitcoin Signet)" |
| End-to-end ENS-verified payout on Tachi | **Pending** | STATE.md |
| Public deployment | **Not deployed.** Dockerfile is ready | BLOCKERS.md |

No transaction hashes, ENS registration records, or public URLs are recorded yet, so none are listed here.

## Honest limitations

The full list is in [SECURITY.md](SECURITY.md). The most important points:

- The coordinator is centralized. It schedules work, verifies results, holds the settlement key, and issues ENS records.
- Spot-checks (24 pixels per tile) are probabilistic and are **not** proof of computation.
- The worker's test wallet key is stored in browser `localStorage`. Test assets only.
- The ENS scoped permission is resolver-wide per key, not per subname.
- Running jobs are lost on restart.
- Testnet only (Tachi Signet, ENS Sepolia). tSWARM has no value. No audit has been performed.
