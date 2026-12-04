# Deploying SwarmOS (Railway, single service)

One Node service serves the React SPA, the REST API and Socket.IO on one origin. Railway auto-detects the root `Dockerfile` (no railway.json).

Live: https://swarmos-production.up.railway.app (project `SwarmOS`, service `swarmos`, env `production`).

## Deploy
Deploy from a clean snapshot of HEAD so uncommitted work never ships:

    git worktree add <scratch>/swarmos-deploy HEAD
    cd <scratch>/swarmos-deploy
    railway link --project SwarmOS          # first time only
    railway up --service swarmos --ci
    cd - && git worktree remove --force <scratch>/swarmos-deploy

`.env` is gitignored and in `.dockerignore`; it is never uploaded. The container gets config from Railway variables only.

## Variables (names only; set with `railway variables --set K=V --skip-deploys`)
- `GEMINI_API_KEY` (LLM planner; without it the deterministic planner is used and labelled)
- `SEPOLIA_RPC_URL`, `SEPOLIA_DEPLOYER_PRIVATE_KEY`, `ENS_PARENT_NAME` (ENS enabled only when RPC + parent name are set)
- `TACHI_RPC_URL`, `TACHI_COORDINATOR_PRIVATE_KEY` (settlement also needs `deployments/tachi-signet.json` committed)
- `NODE_ENV=production`, `DATA_DIR=/data`
- Optional: `ORCHESTRATOR_NAME`, `PLANNER_MODEL`, `CORS_ORIGIN`, `DEMO_MAX_BUDGET`, `DEFAULT_WORKER_PRICE`, `ENS_DISABLED`, `SETTLEMENT_DISABLED`
- `PORT` is injected by Railway.

- Public-demo protections (env, all optional): `DEMO_MAX_BUDGET` (default **5** when `NODE_ENV=production`), `JOB_MAX_PER_ROOM` (5 per 10 min per room), `JOB_MAX_GLOBAL_PER_HOUR` (30). One active job per room is always enforced.
- Escrow capacity: each `openJob` pulls the full budget from the demo funder and refunds do not restore allowance, so the server refuses jobs whose budget exceeds min(allowance, funder balance) and exposes `settlement.escrowCapacity` in `/api/infra`. Operator re-approval (LOCAL only, never on Railway): `npx tsx packages/tachi/scripts/approve.ts --amount 200`.

## Build provenance
`GET /api/version` returns `{commit, builtAt}` from `build-info.json` at the repo root (else `{commit:null}`). Before uploading, write it from the exact commit being deployed:
`node -e "require('fs').writeFileSync('build-info.json', JSON.stringify({commit: process.argv[1], builtAt: new Date().toISOString()}))" $(git rev-parse HEAD)`
(`build-info.json` must be included in the upload and not dockerignored.)

## Volume
A Railway volume is mounted at `/data` (`railway volume add --mount-path /data`), so `settlement-journal.jsonl` survives redeploys. On Git Bash for Windows prefix with `MSYS_NO_PATHCONV=1` or the path is mangled.

## Enabling settlement later
Commit `deployments/tachi-signet.json` (not ignored by git or Docker), then redeploy.

## Verify
    U=https://swarmos-production.up.railway.app
    curl -i $U/healthz                 # 200 {"ok":true}
    curl $U/api/infra                  # planner kind/model; ens/settlement enabled or honest reason
    curl -i $U/join/test-room-1        # 200 HTML (SPA fallback)
    curl -i $U/api/nope                # 404, not the SPA
    node --import tsx tests/e2e/loop.mjs --url=$U                                  # Node worker over websocket
    node --import tsx tests/e2e/loop.mjs --url=$U --browser --browsers=2 --size=512  # real headless browsers
    railway logs --service swarmos     # expect the [infra] line, no secrets

## Known limits
- Coordinator is centralized; sampled spot-checks are not proof of computation.
- A single instance: Socket.IO rooms and job state are in memory; a redeploy drops live rooms.
- Settlement/ENS stay disabled until contracts are deployed and `ENS_PARENT_NAME` is set.
