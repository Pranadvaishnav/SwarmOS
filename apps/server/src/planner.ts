import { LIMITS, MandelbrotSpecSchema } from '@swarmos/shared';
import type { JobPlan, MandelbrotSpec, Palette, PlannedAllocation, WorkerPublic } from '@swarmos/shared';

export interface PlanInput { prompt: string; budget: number; workers: WorkerPublic[] }
/** Swap in an LLM planner later: its output must still pass validateSpec(). */
export interface Planner { plan(input: PlanInput): Promise<JobPlan> }

const PRESETS: { re: RegExp; name: string; cre: number; cim: number; span: number; iter: number }[] = [
  { re: /seahorse/i, name: 'Seahorse Valley', cre: -0.743643887, cim: 0.131825904, span: 0.01, iter: 1500 },
  { re: /elephant/i, name: 'Elephant Valley', cre: 0.2549870375, cim: 0.0005679790, span: 0.01, iter: 1500 },
  { re: /spiral|triple/i, name: 'Spiral', cre: -0.088, cim: 0.654, span: 0.02, iter: 1200 },
];
const PALETTE_WORDS: [RegExp, Palette][] = [
  [/\b(fire|ember|lava|red|orange)\b/i, 'ember'],
  [/\b(ice|blue|frost|cold)\b/i, 'ice'],
  [/\b(aurora|green|purple|northern)\b/i, 'aurora'],
  [/\b(mono|gr[ae]y|black and white|bw)\b/i, 'mono'],
];

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

export function parsePrompt(prompt: string): { spec: MandelbrotSpec; notes: string[] } {
  const notes: string[] = [];
  let width = 1024, height = 768;
  const p = prompt.toLowerCase();
  const wh = p.match(/(\d{2,4})\s*[x×]\s*(\d{2,4})/);
  if (wh) { width = +wh[1]; height = +wh[2]; }
  else if (/\b4k\b/.test(p)) { width = 3840; height = 2160; }
  else if (/1080p?/.test(p)) { width = 1920; height = 1080; }
  else if (/720p?/.test(p)) { width = 1280; height = 720; }
  else if (/\b(small|quick|tiny)\b/.test(p)) { width = 512; height = 512; }
  width = clamp(width, 64, LIMITS.maxWidth); height = clamp(height, 64, LIMITS.maxHeight);
  while (width * height > LIMITS.maxPixels) { width = Math.floor(width / 2); height = Math.floor(height / 2); }

  let cre = -0.5, cim = 0, span = 3.2, iter = 400;
  const preset = PRESETS.find((x) => x.re.test(prompt));
  if (preset) { cre = preset.cre; cim = preset.cim; span = preset.span; iter = preset.iter; notes.push(preset.name); }
  if (/\bdeep\b/.test(p)) {
    if (!preset) { cre = -0.743643887; cim = 0.131825904; notes.push('Seahorse Valley (deep default)'); }
    span = Math.max(1e-13, span / 20); iter = Math.max(iter, 3000); notes.push('deep zoom');
  }
  const it = p.match(/(\d{2,5})\s*(?:iter|iterations)/) ?? p.match(/iter(?:ations?)?\s*[=:]?\s*(\d{2,5})/);
  if (it) iter = +it[1];
  iter = clamp(iter, 16, LIMITS.maxIter);

  let palette: Palette = 'ember';
  for (const [re, pal] of PALETTE_WORDS) if (re.test(p)) { palette = pal; break; }

  const tileSize = width * height > 2_000_000 ? 256 : 128;
  const spec = MandelbrotSpecSchema.parse({
    workload: 'mandelbrot-v1', width, height, centerRe: cre, centerIm: cim, span, maxIter: iter, palette, tileSize,
  });
  return { spec, notes };
}

export class DeterministicPlanner implements Planner {
  async plan({ prompt, budget, workers }: PlanInput): Promise<JobPlan> {
    const { spec, notes } = parsePrompt(prompt);
    const sharing = workers.filter((w) => w.sharing);
    const total = sharing.reduce((s, w) => s + Math.max(w.capabilities.benchItersPerMs, 1), 0);
    const allocations: PlannedAllocation[] = sharing.map((w) => {
      const weight = Math.max(w.capabilities.benchItersPerMs, 1) / total;
      return {
        workerId: w.workerId, ensName: w.identity?.ensName ?? w.label, weight,
        rationale: `benchmark ${w.capabilities.benchItersPerMs.toFixed(0)} iters/ms -> ${(weight * 100).toFixed(0)}% of tiles`,
      };
    });
    return {
      spec, budget: String(budget), allocations, strategy: 'greedy-fastest', planner: 'deterministic',
      summary: `${spec.width}x${spec.height}, ${spec.maxIter} iters, ${spec.palette}${notes.length ? ', ' + notes.join(', ') : ''}; ` +
        `${sharing.length} worker(s) at plan time; tiles also flow dynamically to workers that join later.`,
    };
  }
}
