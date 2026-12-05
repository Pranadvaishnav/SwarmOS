import {
  IMAGE_OPS, LIMITS, MandelbrotSpecSchema, WORKLOAD_IMAGE_FILTER_V1, WORKLOAD_LIMITS, WORKLOAD_MANDELBROT_V1, WORKLOAD_MATMUL_V1, WORKLOAD_MONTECARLO_PI_V1,
} from '@swarmos/shared';
import type { LlmProvider, FetchFn } from './llm/types';
import { GeminiProvider, DEFAULT_GEMINI_MODEL } from './llm/gemini';
import { AnthropicProvider, DEFAULT_ANTHROPIC_MODEL } from './llm/anthropic';
import { SYSTEM_PROMPT, planSchema, buildUserMessage } from './llm/plannerPrompt';
import { kernelOf } from '@swarmos/compute';
import type { ImageOp, JobPlan, MandelbrotSpec, Palette, PlannedAllocation, UploadInfo, WorkerPublic, WorkloadId, WorkloadSpec } from '@swarmos/shared';

/** The planner refused: the request is not something SwarmOS's audited kernels can do. Shown to the owner verbatim. */
export class UnsupportedWorkloadError extends Error {
  constructor(public reason: string) { super(reason); this.name = 'UnsupportedWorkloadError'; }
}
export const SUPPORTED_LIST = 'mandelbrot-v1 (fractal render), image-filter-v1 (grayscale/edge/blur/sharpen/brightness-contrast on an image you upload), matmul-v1 (integer matrix product), montecarlo-pi-v1 (estimate π)';

/** Upload facts the planner may use (never the bytes). */
export type PlanUpload = Pick<UploadInfo, 'uploadId' | 'kind' | 'width' | 'height' | 'm' | 'k' | 'n'>;
export interface PlanInput {
  prompt: string; budget: number; workers: WorkerPublic[]; remainingTiles?: number; totalTiles?: number;
  upload?: PlanUpload;
  /** Replans keep the job's workload. */
  lockWorkload?: WorkloadId;
}

/** Workloads a worker can run: its declared consent (legacy clients: mandelbrot only) AND, when it has an ENS identity, the ENS record. */
export function supports(w: WorkerPublic, workload: string): boolean {
  if (!(w.consent ?? [WORKLOAD_MANDELBROT_V1]).includes(workload as WorkloadId)) return false;
  return w.identity && w.identity.workloads.length ? w.identity.workloads.includes(workload) : true;
}

/** Workloads applicable given the upload (deterministic, decided BEFORE the LLM call). */
export function allowedWorkloads(upload?: PlanUpload, lock?: WorkloadId): WorkloadId[] {
  if (lock) return [lock];
  if (upload?.kind === 'image-rgba') return [WORKLOAD_IMAGE_FILTER_V1];
  if (upload?.kind === 'matrix-pair') return [WORKLOAD_MATMUL_V1];
  return [WORKLOAD_MANDELBROT_V1, WORKLOAD_MATMUL_V1, WORKLOAD_MONTECARLO_PI_V1];
}
/** Swap in an LLM planner later: its output must still pass validateSpec(). */
export interface Planner {
  plan(input: PlanInput): Promise<JobPlan>;
  /** Re-plan after a meaningful change. Only allocations/strategy are used by the caller; spec/budget are never changed. */
  replan?(input: PlanInput, reason: string): Promise<JobPlan>;
  /** LLM path only: propose a cheaper spec when the worst-case cost exceeds the budget. Null = no proposal. */
  reduceSpec?(input: PlanInput, current: MandelbrotSpec, worstCase: string): Promise<MandelbrotSpec | null>;
}

/* ───────────── keyword planner (deterministic; same refusal path as the LLM) ───────────── */
const REFUSE: RegExp[] = [
  /\b(run|execute|exec|eval|compile)\b.{0,30}\b(python|javascript|js|node|bash|shell|script|code|program|binary|exe|docker|command|cmd)\b/i,
  /\b(python|javascript|bash|powershell|my (code|script|program))\b/i,
  /\b(mine|mining|miner)\b.{0,20}\b(bitcoin|btc|crypto\w*|ethereum|eth|monero|coins?)\b|\b(bitcoin|btc|crypto\w*|monero)\b.{0,20}\b(mine|mining|miner)\b|\bcryptomin\w*/i,
  /\b(train|training|fine-?tun\w*)\b.{0,30}\b(model|network|llm|ai|neural|gpt)\b/i,
  /\b(scrape|crawl|ddos|botnet|brute.?force|crack\w*)\b/i,
];
const IMAGE_WORDS: [RegExp, ImageOp][] = [
  [/\b(edge|edges|sobel|outline)s?\b/i, 'edge'], [/\bblur(red|ry)?\b|\bgaussian\b|\bsoften\b/i, 'blur'], [/\bsharpen\w*/i, 'sharpen'],
  [/\b(gr[ae]y(scale)?|black and white|monochrome)\b/i, 'grayscale'], [/\b(brighten\w*|darken\w*|brightness|contrast)\b/i, 'adjust'],
];
const num = (m: RegExpMatchArray | null, i = 1) => (m ? Number(m[i]) : NaN);

/** Pick one supported workload + parameters from keywords and the upload, or refuse. Pure. */
export function planWorkload(prompt: string, upload?: PlanUpload, lock?: WorkloadId): { spec: WorkloadSpec; notes: string[] } | { unsupported: string } {
  const p = prompt.toLowerCase();
  if (!lock) for (const re of REFUSE) if (re.test(prompt)) return { unsupported: `SwarmOS only runs audited, predefined kernels, never arbitrary code, mining or model training. Supported: ${SUPPORTED_LIST}.` };
  const allowed = allowedWorkloads(upload, lock);
  if (allowed.includes(WORKLOAD_IMAGE_FILTER_V1) && upload?.kind === 'image-rgba') {
    const op = IMAGE_WORDS.find(([re]) => re.test(prompt))?.[1];
    if (!op) return { unsupported: 'An image is attached, but the request does not name a filter. Say one of: grayscale, edge detect, blur, sharpen, brighten/darken, contrast.' };
    const r = num(prompt.match(/\b(?:radius|r)\s*=?\s*(\d)\b/i)) || (/\b(heavy|strong|very)\b/i.test(p) ? 4 : 2);
    const adj = /\bdarken\w*|\bdarker\b/i.test(p) ? -30 : 30;
    const spec = kernelOf({ workload: WORKLOAD_IMAGE_FILTER_V1 }).parseSpec({
      workload: WORKLOAD_IMAGE_FILTER_V1, uploadId: upload.uploadId, width: upload.width, height: upload.height, op,
      blurRadius: clamp(r, 1, WORKLOAD_LIMITS.maxBlurRadius), brightness: op === 'adjust' && !/contrast/i.test(p) ? adj : 0, contrast: op === 'adjust' && /contrast/i.test(p) ? 30 : 0, tileSize: 128,
    });
    return { spec, notes: [op] };
  }
  if (IMAGE_WORDS.some(([re, o]) => o !== 'edge' && o !== 'adjust' && re.test(prompt)) && !/mandelbrot|fractal/i.test(p) && !upload) {
    return { unsupported: 'Image filters need an image: attach one in the upload box and ask again.' };
  }
  if (allowed.includes(WORKLOAD_MATMUL_V1) && (upload?.kind === 'matrix-pair' || lock === WORKLOAD_MATMUL_V1 || /\b(matri(x|ces)|matmul|multiply|multiplication)\b/i.test(p))) {
    const wh = p.match(/(\d{1,3})\s*[x×]\s*(\d{1,3})/);
    const d = wh ? Number(wh[1]) : upload?.m ?? 128;
    const dm = upload?.kind === 'matrix-pair' ? { m: upload.m!, k: upload.k!, n: upload.n! } : { m: clamp(d, 1, 256), k: clamp(d, 1, 256), n: clamp(wh ? Number(wh[2]) : d, 1, 256) };
    const rows = Math.max(1, Math.min(dm.m, Math.floor(65_536 / Math.max(dm.k * dm.n, 1)) || 1, 32));
    const spec = kernelOf({ workload: WORKLOAD_MATMUL_V1 }).parseSpec({
      workload: WORKLOAD_MATMUL_V1, ...dm, source: upload?.kind === 'matrix-pair' ? 'upload' : 'seeded', seed: 1, ...(upload?.kind === 'matrix-pair' ? { uploadId: upload.uploadId } : {}), rowsPerTask: rows,
    });
    return { spec, notes: [] };
  }
  if (allowed.includes(WORKLOAD_MONTECARLO_PI_V1) && (lock === WORKLOAD_MONTECARLO_PI_V1 || /(\bpi\b|π|monte[- ]?carlo)/i.test(p))) {
    const m = p.match(/(\d+(?:\.\d+)?)\s*(billion|million|thousand|[bmk])\b/);
    const mult = m ? ({ billion: 1e9, b: 1e9, million: 1e6, m: 1e6, thousand: 1e3, k: 1e3 } as Record<string, number>)[m[2]] : 0;
    const samples = clamp(Math.round(m ? Number(m[1]) * mult : 50_000_000), WORKLOAD_LIMITS.minMcBatch, 1_000_000_000);
    const batch = clamp(Math.ceil(samples / 64), Math.max(WORKLOAD_LIMITS.minMcBatch, Math.ceil(samples / WORKLOAD_LIMITS.maxUnitsPerJob)), WORKLOAD_LIMITS.maxMcBatch);
    return { spec: kernelOf({ workload: WORKLOAD_MONTECARLO_PI_V1 }).parseSpec({ workload: WORKLOAD_MONTECARLO_PI_V1, samples, batchSamples: batch, seed: 1 }), notes: [] };
  }
  const { spec, notes } = parsePrompt(prompt);
  return { spec, notes };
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
  async plan({ prompt, budget, workers, upload, lockWorkload }: PlanInput): Promise<JobPlan> {
    const chosen = planWorkload(prompt, upload, lockWorkload);
    if ('unsupported' in chosen) throw new UnsupportedWorkloadError(chosen.unsupported);
    const { spec, notes } = chosen;
    const sharing = workers.filter((w) => w.sharing && supports(w, spec.workload));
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
      summary: `${spec.workload === WORKLOAD_MANDELBROT_V1 ? `${spec.width}x${spec.height}, ${spec.maxIter} iters, ${spec.palette}` : kernelOf(spec).describe(spec)}${notes.length ? ', ' + notes.join(', ') : ''}; ` +
        `${sharing.length} worker(s) at plan time; units also flow dynamically to workers that join later.`,
    };
  }
}

const PLAN_TIMEOUT_MS = 8000;
const STRATEGIES = ['greedy-fastest', 'cheapest-first', 'balanced'] as const;

const toInt = (v: unknown, lo: number, hi: number) => clamp(Math.round(Number(v)), lo, hi);

/** Clamp an LLM-proposed Mandelbrot spec into LIMITS, then re-validate. Throws on failure. */
export function sanitizeSpec(raw: any): MandelbrotSpec {
  if (!raw || typeof raw !== 'object') throw new Error('spec missing');
  let width = toInt(raw.width, 64, LIMITS.maxWidth), height = toInt(raw.height, 64, LIMITS.maxHeight);
  while (width * height > LIMITS.maxPixels) { width = Math.max(64, Math.floor(width / 2)); height = Math.max(64, Math.floor(height / 2)); }
  return MandelbrotSpecSchema.parse({
    workload: WORKLOAD_MANDELBROT_V1,
    width, height,
    centerRe: clamp(Number(raw.centerRe), -3, 3), centerIm: clamp(Number(raw.centerIm), -3, 3),
    span: clamp(Number(raw.span), 1e-13, 8),
    maxIter: toInt(raw.maxIter, 16, LIMITS.maxIter),
    palette: raw.palette,
    tileSize: toInt(raw.tileSize, LIMITS.minTile, LIMITS.maxTile),
  });
}

/**
 * Clamp an LLM-proposed spec for ONE of the allowed workloads. The workload id must be exactly one of `allowed`
 * (unknown ids are rejected, never mapped to another workload); upload-derived fields (id, dimensions, source) are forced
 * from the real upload; everything else is clamped into LIMITS and re-validated by the kernel schema.
 */
export function sanitizeWorkloadSpec(raw: any, allowed: WorkloadId[], upload?: PlanUpload): WorkloadSpec {
  if (!raw || typeof raw !== 'object') throw new Error('spec missing');
  const w = raw.workload;
  if (typeof w !== 'string' || !(allowed as string[]).includes(w)) throw new Error('workload not allowed');
  if (w === WORKLOAD_MANDELBROT_V1) return sanitizeSpec(raw);
  if (w === WORKLOAD_IMAGE_FILTER_V1) {
    if (upload?.kind !== 'image-rgba') throw new Error('image-filter-v1 needs an image upload');
    if (!(IMAGE_OPS as readonly string[]).includes(raw.op)) throw new Error('bad op');
    return kernelOf({ workload: w }).parseSpec({
      workload: w, uploadId: upload.uploadId, width: upload.width, height: upload.height, op: raw.op,
      blurRadius: toInt(raw.blurRadius ?? 2, 1, WORKLOAD_LIMITS.maxBlurRadius), brightness: toInt(raw.brightness ?? 0, -100, 100), contrast: toInt(raw.contrast ?? 0, -100, 100),
      tileSize: toInt(raw.tileSize ?? 128, LIMITS.minTile, WORKLOAD_LIMITS.maxImageTile),
    });
  }
  if (w === WORKLOAD_MATMUL_V1) {
    const up = upload?.kind === 'matrix-pair';
    const dim = (v: unknown) => toInt(v ?? 128, 1, WORKLOAD_LIMITS.maxMatrixDim);
    const m = up ? upload!.m! : dim(raw.m), k = up ? upload!.k! : dim(raw.k), n = up ? upload!.n! : dim(raw.n);
    return kernelOf({ workload: w }).parseSpec({
      workload: w, m, k, n, source: up ? 'upload' : 'seeded', seed: toInt(raw.seed ?? 1, 1, 2 ** 31 - 1), ...(up ? { uploadId: upload!.uploadId } : {}),
      rowsPerTask: toInt(raw.rowsPerTask ?? 16, 1, Math.min(m, WORKLOAD_LIMITS.maxMatrixDim)),
    });
  }
  if (w === WORKLOAD_MONTECARLO_PI_V1) {
    const samples = toInt(raw.samples, WORKLOAD_LIMITS.minMcBatch, WORKLOAD_LIMITS.maxMcSamples);
    const batch = toInt(raw.batchSamples ?? Math.ceil(samples / 64), Math.max(WORKLOAD_LIMITS.minMcBatch, Math.ceil(samples / WORKLOAD_LIMITS.maxUnitsPerJob)), WORKLOAD_LIMITS.maxMcBatch);
    return kernelOf({ workload: w }).parseSpec({ workload: w, samples, batchSamples: batch, seed: toInt(raw.seed ?? 1, 1, 2 ** 31 - 1) });
  }
  throw new Error('unsupported workload');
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
      const s = (await this.callLlm({ ...input, lockWorkload: WORKLOAD_MANDELBROT_V1 }, extra)).spec;
      return s.workload === WORKLOAD_MANDELBROT_V1 ? s : null;
    } catch { return null; }
  }

  private async run(input: PlanInput, extra?: string): Promise<JobPlan> {
    try {
      return await this.callLlm(input, extra);
    } catch (e) {
      if (e instanceof UnsupportedWorkloadError) throw e; // an explicit refusal is not an error to paper over with a different plan
      const why = e instanceof Error && e.name === 'AbortError' ? 'timeout' : e instanceof Error ? e.message : 'error';
      const det = await this.fallback.plan(input);
      return { ...det, summary: `[LLM planner fallback: ${why.slice(0, 80)}] ${det.summary}` };
    }
  }

  private async callLlm({ prompt, budget, workers, remainingTiles, totalTiles, upload, lockWorkload }: PlanInput, extra0?: string): Promise<JobPlan> {
    const sharing = workers.filter((w) => w.sharing);
    const allowed = allowedWorkloads(upload, lockWorkload);
    const extra = [extra0, remainingTiles !== undefined ? `Units remaining: ${remainingTiles} of ${totalTiles ?? '?'}` : ''].filter(Boolean).join(' ') || undefined;
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), this.timeoutMs);
    let text: string;
    try {
      text = await this.provider.completeJson({
        system: SYSTEM_PROMPT, user: buildUserMessage(prompt, budget, sharing, extra, upload, allowed), schema: planSchema(allowed), signal: ctl.signal,
      });
    } finally { clearTimeout(timer); }

    let out: any;
    try { out = JSON.parse(text); } catch { throw new Error('invalid JSON'); }
    if (!out || typeof out !== 'object') throw new Error('invalid JSON');
    if (typeof out.unsupported === 'string' && out.unsupported.trim() && !lockWorkload) {
      const reason = out.unsupported.trim().slice(0, 240).replace(/[\u0000-\u001f]/g, ' ');
      // A refusal stands only if the deterministic classifier also finds no supported workload. The LLM must not refuse a
      // supported request (e.g. because no device is eligible yet); then the deterministic planner plans it instead.
      if ('unsupported' in planWorkload(prompt, upload, lockWorkload)) throw new UnsupportedWorkloadError(reason);
      throw new Error(`LLM declined a supported request (${reason.slice(0, 80)})`);
    }
    let spec: WorkloadSpec;
    try { spec = sanitizeWorkloadSpec(out.spec, allowed, upload); } catch { throw new Error('spec failed validation'); }

    const byId = new Map(sharing.filter((w) => supports(w, spec.workload)).map((w) => [w.workerId, w]));
    const seen = new Set<string>();
    const picked: { w: WorkerPublic; weight: number; rationale: string }[] = [];
    for (const a of Array.isArray(out.allocations) ? out.allocations : []) {
      const w = byId.get(a?.workerId);
      const weight = Number(a?.weight);
      if (!w || seen.has(w.workerId) || !Number.isFinite(weight) || weight <= 0) continue;
      seen.add(w.workerId);
      picked.push({ w, weight, rationale: String(a?.rationale ?? '').slice(0, 160) });
    }
    if (byId.size > 0 && picked.length === 0) throw new Error('no valid allocations');
    const total = picked.reduce((s, p) => s + p.weight, 0);
    const allocations: PlannedAllocation[] = picked.map((p) => ({
      workerId: p.w.workerId, ensName: p.w.identity?.ensName ?? p.w.label, weight: p.weight / total, rationale: p.rationale,
    }));
    const strategy = (STRATEGIES as readonly string[]).includes(out.strategy) ? out.strategy : 'balanced';
    const summary = String(out.summary ?? '').slice(0, 200) || kernelOf(spec).describe(spec);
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
