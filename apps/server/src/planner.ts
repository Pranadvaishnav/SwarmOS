import { LIMITS, MandelbrotSpecSchema } from '@swarmos/shared';
import type { LlmProvider, FetchFn } from './llm/types';
import { GeminiProvider, DEFAULT_GEMINI_MODEL } from './llm/gemini';
import { AnthropicProvider, DEFAULT_ANTHROPIC_MODEL } from './llm/anthropic';
import { SYSTEM_PROMPT, PLAN_SCHEMA, buildUserMessage } from './llm/plannerPrompt';
import type { JobPlan, MandelbrotSpec, Palette, PlannedAllocation, WorkerPublic } from '@swarmos/shared';

export interface PlanInput { prompt: string; budget: number; workers: WorkerPublic[]; remainingTiles?: number; totalTiles?: number }
/** Swap in an LLM planner later: its output must still pass validateSpec(). */
export interface Planner {
  plan(input: PlanInput): Promise<JobPlan>;
  /** Re-plan after a meaningful change. Only allocations/strategy are used by the caller; spec/budget are never changed. */
  replan?(input: PlanInput, reason: string): Promise<JobPlan>;
  /** LLM path only: propose a cheaper spec when the worst-case cost exceeds the budget. Null = no proposal. */
  reduceSpec?(input: PlanInput, current: MandelbrotSpec, worstCase: string): Promise<MandelbrotSpec | null>;
}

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
  /** Deterministic replan = recruit all eligible, weights by benchmark. */
  replan(input: PlanInput, _reason: string): Promise<JobPlan> { return this.plan(input); }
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

const PLAN_TIMEOUT_MS = 8000;
const STRATEGIES = ['greedy-fastest', 'cheapest-first', 'balanced'] as const;

const toInt = (v: unknown, lo: number, hi: number) => clamp(Math.round(Number(v)), lo, hi);

/** Clamp an LLM-proposed spec into LIMITS, then re-validate. Throws on failure. */
export function sanitizeSpec(raw: any): MandelbrotSpec {
  if (!raw || typeof raw !== 'object') throw new Error('spec missing');
  let width = toInt(raw.width, 64, LIMITS.maxWidth), height = toInt(raw.height, 64, LIMITS.maxHeight);
  while (width * height > LIMITS.maxPixels) { width = Math.max(64, Math.floor(width / 2)); height = Math.max(64, Math.floor(height / 2)); }
  return MandelbrotSpecSchema.parse({
    workload: 'mandelbrot-v1', // fixed; LLM cannot choose another workload
    width, height,
    centerRe: clamp(Number(raw.centerRe), -3, 3), centerIm: clamp(Number(raw.centerIm), -3, 3),
    span: clamp(Number(raw.span), 1e-13, 8),
    maxIter: toInt(raw.maxIter, 16, LIMITS.maxIter),
    palette: raw.palette,
    tileSize: toInt(raw.tileSize, LIMITS.minTile, LIMITS.maxTile),
  });
}

export class LlmPlanner implements Planner {
  constructor(
    private provider: LlmProvider,
    private fallback: Planner = new DeterministicPlanner(),
    private timeoutMs = PLAN_TIMEOUT_MS,
  ) {}

  plan(input: PlanInput): Promise<JobPlan> { return this.run(input); }

  /** Optional: re-plan after a meaningful change (worker lost/joined). Not called per tile. */
  replan(input: PlanInput, reason: string): Promise<JobPlan> { return this.run(input, reason); }

  /** Single LLM call asking for a cheaper spec. Output is sanitised; caller re-runs the deterministic budget check. */
  async reduceSpec(input: PlanInput, current: MandelbrotSpec, worstCase: string): Promise<MandelbrotSpec | null> {
    try {
      const extra = `Budget is insufficient: the current spec (${current.width}x${current.height}, maxIter ${current.maxIter}) costs up to ${worstCase} tSWARM. ` +
        `Propose a cheaper spec (smaller resolution and/or maxIter, same view) that fits the budget.`;
      return (await this.callLlm(input, extra)).spec;
    } catch { return null; }
  }

  private async run(input: PlanInput, extra?: string): Promise<JobPlan> {
    try {
      return await this.callLlm(input, extra);
    } catch (e) {
      const why = e instanceof Error && e.name === 'AbortError' ? 'timeout' : e instanceof Error ? e.message : 'error';
      const det = await this.fallback.plan(input);
      return { ...det, summary: `[LLM planner fallback: ${why.slice(0, 80)}] ${det.summary}` };
    }
  }

  private async callLlm({ prompt, budget, workers, remainingTiles, totalTiles }: PlanInput, extra0?: string): Promise<JobPlan> {
    const sharing = workers.filter((w) => w.sharing);
    const extra = [extra0, remainingTiles !== undefined ? `Tiles remaining: ${remainingTiles} of ${totalTiles ?? '?'}` : ''].filter(Boolean).join(' ') || undefined;
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), this.timeoutMs);
    let text: string;
    try {
      text = await this.provider.completeJson({
        system: SYSTEM_PROMPT, user: buildUserMessage(prompt, budget, sharing, extra), schema: PLAN_SCHEMA, signal: ctl.signal,
      });
    } finally { clearTimeout(timer); }

    let out: any;
    try { out = JSON.parse(text); } catch { throw new Error('invalid JSON'); }
    if (!out || typeof out !== 'object') throw new Error('invalid JSON');
    let spec: MandelbrotSpec;
    try { spec = sanitizeSpec(out.spec); } catch { throw new Error('spec failed validation'); }

    const byId = new Map(sharing.map((w) => [w.workerId, w]));
    const seen = new Set<string>();
    const picked: { w: WorkerPublic; weight: number; rationale: string }[] = [];
    for (const a of Array.isArray(out.allocations) ? out.allocations : []) {
      const w = byId.get(a?.workerId);
      const weight = Number(a?.weight);
      if (!w || seen.has(w.workerId) || !Number.isFinite(weight) || weight <= 0) continue;
      seen.add(w.workerId);
      picked.push({ w, weight, rationale: String(a?.rationale ?? '').slice(0, 160) });
    }
    if (sharing.length > 0 && picked.length === 0) throw new Error('no valid allocations');
    const total = picked.reduce((s, p) => s + p.weight, 0);
    const allocations: PlannedAllocation[] = picked.map((p) => ({
      workerId: p.w.workerId, ensName: p.w.identity?.ensName ?? p.w.label, weight: p.weight / total, rationale: p.rationale,
    }));
    const strategy = (STRATEGIES as readonly string[]).includes(out.strategy) ? out.strategy : 'balanced';
    const summary = String(out.summary ?? '').slice(0, 200) || `${spec.width}x${spec.height}, ${spec.maxIter} iters`;
    return { spec, budget: String(budget), allocations, strategy, summary, planner: 'llm', model: this.provider.model };
  }
}

/** Gemini -> Anthropic -> deterministic. Keys are only passed to the provider's endpoint header. */
export function createPlanner(env: Record<string, string | undefined> = process.env, fetchFn?: FetchFn): Planner {
  const model = env.PLANNER_MODEL?.trim() || undefined;
  if (env.GEMINI_API_KEY) return new LlmPlanner(new GeminiProvider(env.GEMINI_API_KEY, model ?? DEFAULT_GEMINI_MODEL, fetchFn));
  if (env.ANTHROPIC_API_KEY) return new LlmPlanner(new AnthropicProvider(env.ANTHROPIC_API_KEY, model ?? DEFAULT_ANTHROPIC_MODEL, fetchFn));
  return new DeterministicPlanner();
}
