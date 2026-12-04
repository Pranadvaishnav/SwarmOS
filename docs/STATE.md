# STATE (source of truth — replace, don't append)

Milestone: Phase 0 — technical validation

| Area | Implemented | Tested | Live verified |
|---|---|---|---|
| Shared protocol (packages/shared) | yes | typecheck pending | n/a |
| Mandelbrot kernel (packages/compute) | yes | 5 unit tests pass | n/a |
| Tachi settlement | contracts + SDK adapter + scripts | 6/6 local EVM tests (re-run by architect); deploy simulated via evmCall on signet | NO — wallets unfunded |
| ENS identity | in progress (agent) | no | no |
| Server/web loop | rooms, scheduler, deterministic planner, owner+worker UI, Web Worker pool | 11 scheduler tests; browser-worker e2e PASS | local only; owner UI not browser-tested |

Dev wallets (test only, keys in .env):
- SEPOLIA_DEPLOYER 0xe3f3EA5d7E6F20709Aa9C708c66Cb54AF0F9eD49
- TACHI_COORDINATOR 0x7F563600345cf97A1c12152EaD24528f8364c89c
- TACHI_DEMO_FUNDER 0xb80B2E3e85AC926A53bf0460f0bfF3ec27d000E0

Next: land the three Phase 0 proofs.
