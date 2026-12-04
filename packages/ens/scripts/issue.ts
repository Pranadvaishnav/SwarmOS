/** tsx scripts/issue.ts <label> <payoutAddress> [--price 5] [--parent name.eth] */
import type { Address } from 'viem';
import { arg, client } from './_env.js';

const [label, payout] = process.argv.slice(2).filter((a, i, all) => !a.startsWith('--') && !all[i - 1]?.startsWith('--'));
if (!label || !payout) throw new Error('usage: issue.ts <label> <payoutAddress> [--price N] [--parent name.eth]');
const c = client(true);
const r = await c.issueWorkerName({
  label,
  payoutAddress: payout as Address,
  records: { workloads: ['mandelbrot-v1'], price: arg('price') ?? '5', context: `SwarmOS browser worker ${label}: executes predefined mandelbrot-v1 tiles only.` },
});
console.log(JSON.stringify(r, null, 2));
process.exit(0);
