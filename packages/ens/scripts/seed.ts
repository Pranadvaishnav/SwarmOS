/**
 * Seed orchestrator.<parent> + 2 worker identities under the registered parent.
 * Payout addresses come from env (no hard-coded identities): SEED_ORCHESTRATOR_ADDRESS, SEED_WORKER1_ADDRESS,
 * SEED_WORKER2_ADDRESS (Tachi EVM addresses), or --orchestrator/--worker1/--worker2.
 */
import type { Address } from 'viem';
import { arg, client } from './_env.js';

const addr = (flag: string, env: string): Address => {
  const v = arg(flag) ?? process.env[env];
  if (!v) throw new Error(`missing --${flag} or ${env} (Tachi payout address)`);
  return v as Address;
};
const c = client(true);
const out: unknown[] = [];
out.push(await c.issueWorkerName({
  label: 'orchestrator', payoutAddress: addr('orchestrator', 'SEED_ORCHESTRATOR_ADDRESS'),
  records: { role: 'orchestrator', workloads: ['mandelbrot-v1'], price: '0', context: 'SwarmOS orchestrator agent: plans jobs, recruits ENS-verified workers, pays on Tachi.' },
}));
for (const [i, label] of ['worker-alpha', 'worker-beta'].entries()) {
  out.push(await c.issueWorkerName({
    label, payoutAddress: addr(`worker${i + 1}`, `SEED_WORKER${i + 1}_ADDRESS`),
    records: { workloads: ['mandelbrot-v1'], price: '5', context: `SwarmOS browser worker ${label}: executes predefined mandelbrot-v1 tiles only.` },
  }));
}
console.log(JSON.stringify(out, null, 2));
process.exit(0);
