# Evidence (only verified facts)

## Tests
- 2026-12-05 `packages/compute` vitest: 5/5 pass (fixture checksum 242504543 for 200x120 @ -0.5+0i span 3 iter 256).

## ENS (Sepolia)
_none yet_

## Tachi (Bitcoin Signet)
_none yet_

### Tachi (local / read-only, not deployment evidence)
- 2026-12-05 `npm test --workspace packages/tachi`: 6/6 pass on local @ethereumjs/evm (cancun). Re-run by architect.
- Signet `evmCall` deploy simulation succeeded: SwarmToken ~464k gas, SwarmSettlement ~738k gas (<1M cap). No tx sent.

## Compute loop
- 2026-12-05 `npx vitest run --root apps/server`: 11/11 scheduler tests pass (architect re-run).
- 2026-12-05 `node --import tsx tests/e2e/loop.mjs --browser` (owner = Node socket client; worker = real headless Edge via CDP running the Web Worker runtime): 16/16 tiles accepted, 512x512 assembled image byte-identical to local reference render. PASS 2/2 runs after fixing a harness listener race (architect).
- Not yet exercised: owner UI in a real browser; two physical devices; mobile.
