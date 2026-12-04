/** Independent verification: tsx scripts/resolve.ts <name> [--workload mandelbrot-v1] */
import { arg, client } from './_env.js';

const name = process.argv[2];
if (!name || name.startsWith('--')) throw new Error('usage: resolve.ts <name> [--workload id]');
const id = await client().resolveAgent(name, { requiredWorkload: arg('workload') ?? 'mandelbrot-v1', bypassCache: true });
console.log(JSON.stringify(id, null, 2));
process.exit(0);
