/**
 * Seed orchestrator.<parent> + 2 worker identities under the registered parent.
 * Orchestrator payout: --orchestrator, else deployments/tachi-signet.json `coordinator` (string or {address}), else
 * SEED_ORCHESTRATOR_ADDRESS. Worker payouts: --worker1/--worker2 or SEED_WORKER1_ADDRESS/SEED_WORKER2_ADDRESS.
 * Use --simulate to only validate inputs and print the .env lines (no tx).
 */
import { existsSync, readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { isAddress, type Address } from 'viem';
import { DEPLOYMENT_FILE, arg, client, parentName } from './_env.js';

const tachiFile = resolve(dirname(DEPLOYMENT_FILE), 'tachi-signet.json');
function coordinatorFromTachi(): string | undefined {
  if (!existsSync(tachiFile)) return undefined;
  const c = JSON.parse(readFileSync(tachiFile, 'utf8')).coordinator;
  return typeof c === 'string' ? c : c?.address;
}
const addr = (flag: string, env: string, fallback?: string): Address => {
  const v = arg(flag) ?? fallback ?? process.env[env];
  if (!v || !isAddress(v)) throw new Error(`missing/invalid --${flag} or ${env} (Tachi payout address)`);
  return v;
};
const parent = parentName();
if (!parent) throw new Error('no parent: run register-parent.ts first');
const orch = addr('orchestrator', 'SEED_ORCHESTRATOR_ADDRESS', coordinatorFromTachi());
const w1 = addr('worker1', 'SEED_WORKER1_ADDRESS');
const w2 = addr('worker2', 'SEED_WORKER2_ADDRESS');
const envLines = `ENS_PARENT_NAME=${parent}\nORCHESTRATOR_NAME=orchestrator.${parent}`;

if (process.argv.includes('--simulate')) {
  console.log(`inputs OK: orchestrator=${orch} worker1=${w1} worker2=${w2}\nSet in .env:\n${envLines}`);
  process.exit(0);
}
const c = client(true);
const out: unknown[] = [];
out.push(await c.issueWorkerName({
  label: 'orchestrator', payoutAddress: orch,
  records: { role: 'orchestrator', workloads: ['mandelbrot-v1'], price: '0', context: 'SwarmOS orchestrator agent: plans jobs, recruits ENS-verified workers, pays on Tachi.' },
}));
for (const [label, payoutAddress] of [['worker-alpha', w1], ['worker-beta', w2]] as const) {
  out.push(await c.issueWorkerName({
    label, payoutAddress,
    records: { workloads: ['mandelbrot-v1'], price: '5', context: `SwarmOS browser worker ${label}: executes predefined mandelbrot-v1 tiles only.` },
  }));
}
console.log(JSON.stringify(out, null, 2));
console.log(`Set in .env:\n${envLines}`);
process.exit(0);
