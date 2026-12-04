/**
 * End-to-end loop check. Run from repo root:
 *   node --import tsx tests/e2e/loop.mjs            # Node-client integration test (NOT a browser test)
 *   node --import tsx tests/e2e/loop.mjs --browser  # worker = real headless Edge/Chrome via CDP
 *   node --import tsx tests/e2e/loop.mjs --url=https://host  # target an existing server instead of starting one
 *   node --import tsx tests/e2e/loop.mjs --browser --browsers=2 --size=1024  # N independent browser contexts (separate profiles)
 * Starts the real server (serving apps/web/dist; run `npm run build -w apps/web` first for --browser).
 */
import { spawn } from 'node:child_process';
import { mkdtempSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { io } from 'socket.io-client';
import { renderTile } from '@swarmos/compute';

const BROWSER = process.argv.includes('--browser');
const PORT = 8791;
const EXT = process.argv.find((a) => a.startsWith('--url='))?.slice(6).replace(/\/$/, '');
const URL_ = EXT ?? `http://localhost:${PORT}`;
const arg = (k, d) => Number(process.argv.find((a) => a.startsWith(`--${k}=`))?.split('=')[1] ?? d);
const NB = BROWSER ? arg('browsers', 1) : 0;
const W = arg('size', 512), H = arg('size', 512);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const procs = [];
const fail = (m) => { console.error('FAIL:', m); cleanup(); process.exit(1); };
function cleanup() { for (const p of procs) try { p.kill(); } catch {} }
const emitAck = (s, ev, ...a) => new Promise((res) => s.emit(ev, ...a, res));

async function startServer() {
  if (EXT) { if (!(await fetch(URL_ + '/healthz')).ok) fail('external server unhealthy'); console.log('using existing server', URL_); return; }
  const p = spawn(process.execPath, ['--import', 'tsx', 'apps/server/src/index.ts'], { env: { ...process.env, PORT: String(PORT) }, stdio: 'inherit' });
  procs.push(p);
  for (let i = 0; i < 50; i++) { try { if ((await fetch(URL_ + '/healthz')).ok) return; } catch {} await sleep(200); }
  fail('server did not start');
}

function nodeWorker(roomId) {
  const s = io(URL_, { transports: ['websocket'] });
  let done = 0;
  s.on('task:assigned', (t) => {
    const counts = renderTile(t.spec, t.rect);
    s.emit('task:completed', { assignmentId: t.assignmentId, computeMs: 1 }, counts.buffer);
    done++;
  });
  s.on('connect', async () => {
    const r = await emitAck(s, 'room:join', { roomId, role: 'worker' });
    if (!r.ok) fail('worker join ' + r.error);
    await emitAck(s, 'worker:register', { label: 'node-client', capabilities: { cores: 4, userAgentClass: 'desktop', benchItersPerMs: 1000, maxConcurrent: 2 } });
    await emitAck(s, 'worker:availability', { sharing: true });
  });
  return { s, count: () => done };
}

/* ── minimal CDP driver for a real headless browser ── */
function findBrowser() {
  const c = [process.env.BROWSER_PATH, 'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe'];
  return c.find((p) => p && existsSync(p));
}
async function launchBrowserWorker(roomId, idx = 0) {
  const exe = findBrowser();
  if (!exe) fail('no Chrome/Edge found (set BROWSER_PATH)');
  const port = 9333 + idx;
  const dir = mkdtempSync(path.join(tmpdir(), 'swarm-e2e-'));
  procs.push(spawn(exe, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${dir}`, '--no-first-run', '--disable-gpu', 'about:blank'], { stdio: 'ignore' }));
  let target;
  for (let i = 0; i < 50 && !target; i++) {
    try { target = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find((t) => t.type === 'page'); } catch {}
    if (!target) await sleep(200);
  }
  if (!target) fail('browser CDP not reachable');
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r) => (ws.onopen = r));
  let id = 0; const pending = new Map();
  ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } };
  const send = (method, params = {}) => new Promise((res) => { const i = ++id; pending.set(i, res); ws.send(JSON.stringify({ id: i, method, params })); });
  const evalJs = async (expr) => (await send('Runtime.evaluate', { expression: expr, returnByValue: true })).result?.result?.value;
  await send('Page.navigate', { url: `${URL_}/?room=${roomId}` });
  const waitFor = async (expr, label, ms = 30000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await evalJs(expr)) return; await sleep(200); } fail('browser timeout: ' + label); };
  await waitFor(`[...document.querySelectorAll('button')].some(b=>b.textContent.includes('Benchmark')&&!b.disabled)`, 'benchmark button');
  await evalJs(`[...document.querySelectorAll('button')].find(b=>b.textContent.includes('Benchmark')).click()`);
  await waitFor(`document.body.innerText.includes('iterations/ms')`, 'benchmark result');
  console.log('browser benchmark:', await evalJs(`document.body.innerText.match(/Benchmark: (\\d+)/)?.[1]`), 'iters/ms');
  await evalJs(`document.querySelector('input[type=checkbox]').click()`);
  return { evalJs };
}

async function main() {
  await startServer();
  const owner = io(URL_, { transports: ['websocket'] });
  await new Promise((r) => owner.on('connect', r));
  const room = await emitAck(owner, 'room:create');
  if (!room.ok) fail('room:create');
  console.log('room', room.roomId);
  const assembled = new Uint16Array(W * H); let accepted = 0; const workerIds = new Set(); let spec;
  owner.on('job:planned', (p) => { spec = p.spec; });
  owner.on('tile:accepted', (t) => {
    const b = t.iterations; const c = b instanceof ArrayBuffer ? new Uint16Array(b) : new Uint16Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));
    for (let j = 0; j < t.rect.h; j++) assembled.set(c.subarray(j * t.rect.w, (j + 1) * t.rect.w), (t.rect.y + j) * W + t.rect.x);
    accepted++; workerIds.add(t.workerId);
  });
  const completed = new Promise((r) => owner.on('job:completed', r));
  const logs = []; owner.on('agent:log', (l) => logs.push(l));

  const sharing = new Set();
  owner.on('worker:updated', (w) => { if (w.sharing) sharing.add(w.workerId); else sharing.delete(w.workerId); });
  let nw;
  const need = BROWSER ? NB : 1;
  if (BROWSER) await Promise.all(Array.from({ length: NB }, (_, i) => launchBrowserWorker(room.roomId, i)));
  else nw = nodeWorker(room.roomId);
  // wait until the owner sees every worker sharing
  for (let i = 0; i < 150 && sharing.size < need; i++) await sleep(100);
  if (sharing.size < need) fail(`only ${sharing.size}/${need} sharing workers appeared`);

  const r = await emitAck(owner, 'job:create', { prompt: `${W}x${H} quick ember`, budget: 5 });
  if (!r.ok) fail('job:create ' + r.error);
  const job = await Promise.race([completed, sleep(180000).then(() => null)]);
  if (!job) fail(`timeout; accepted ${accepted}`);
  const expected = renderTile(spec, { x: 0, y: 0, w: W, h: H });
  const identical = expected.every((v, i) => v === assembled[i]);
  console.log(`mode: ${BROWSER ? 'REAL BROWSER worker (CDP)' : 'Node-client integration test (NOT a browser)'}`);
  console.log(`tiles accepted ${accepted}/${job.totalTiles}, state ${job.state}, wall ${job.metrics?.wallMs} ms, workers ${workerIds.size}`);
  console.log('assembled image identical to local full render:', identical);
  console.log('log tail:', logs.slice(-3).map((l) => l.kind + ': ' + l.text).join(' | '));
  if (nw) console.log('node worker computed', nw.count(), 'tiles');
  console.log('per-worker:', JSON.stringify(job.metrics?.perWorker));
  if (job.state !== 'completed' || accepted !== job.totalTiles || !identical) fail('assertions');
  if (BROWSER && workerIds.size < NB) fail(`only ${workerIds.size}/${NB} browser contexts contributed accepted tiles`);
  console.log('PASS');
  cleanup(); process.exit(0);
}
main().catch((e) => fail(e.stack));
