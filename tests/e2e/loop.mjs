/**
 * End-to-end loop check. Run from repo root:
 *   node --import tsx tests/e2e/loop.mjs            # Node-client integration test (NOT a browser test)
 *   node --import tsx tests/e2e/loop.mjs --browser  # worker = real headless Edge/Chrome via CDP
 *   ... --drop-one   # (browser, >=2 browsers) kill one browser process tree mid-job after it has an accepted tile; job must still complete
 *   ... --recruit    # (browser) AirDrop-style: browsers open the app root, click "Offer computing power" + "Make me available"; the owner creates a job with recruit:true; browsers click Accept
 *   ... --workload=image|matmul|pi   # V3: run one image-filter / matmul / montecarlo-pi job instead of Mandelbrot (local, deterministic planner; workers consent to it)
 *   node --import tsx tests/e2e/loop.mjs --url=https://host  # target an existing server instead of starting one
 *   node --import tsx tests/e2e/loop.mjs --browser --browsers=2 --size=1024  # N independent browser contexts (separate profiles)
 * Starts the real server (serving apps/web/dist; run `npm run build -w apps/web` first for --browser).
 */
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, existsSync, rmSync, readFileSync } from 'node:fs';
import { execSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { io } from 'socket.io-client';
import { renderTile, kernelOf, filterRect, assembleImage, assembleMatrix, seededMatrices, multiplyRows, countHits, aggregatePi } from '@swarmos/compute';

const BROWSER = process.argv.includes('--browser');
const PORT = Number(process.env.E2E_PORT ?? 8791);
const EXT = process.argv.find((a) => a.startsWith('--url='))?.slice(6).replace(/\/$/, '');
const URL_ = EXT ?? `http://localhost:${PORT}`;
const arg = (k, d) => Number(process.argv.find((a) => a.startsWith(`--${k}=`))?.split('=')[1] ?? d);
const NB = BROWSER ? arg('browsers', 1) : 0;
const LEAVE = process.argv.includes('--leave-one'); // like --drop-one, but the victim clicks the real "Leave job" button (worker:leave) instead of being killed
const DROP = process.argv.includes('--drop-one') || LEAVE;
const RECRUIT = process.argv.includes('--recruit');
const TELEMETRY = process.argv.includes('--telemetry'); // print the server's measured phase timings + per-device contributions
const LAT = arg('latency', 0); // --latency=N: one-way delay (ms) on every TCP chunk between all clients and the server (a TCP delay proxy; approximates RTT = 2N, NOT bandwidth). Simulated network, say so when reporting.
const WL = process.argv.find((a) => a.startsWith('--workload='))?.slice(11); // image | matmul | pi
if (WL && !['image', 'matmul', 'pi'].includes(WL)) { console.error('--workload must be image|matmul|pi'); process.exit(2); }
const CONSENT = WL ? ['mandelbrot-v1', { image: 'image-filter-v1', matmul: 'matmul-v1', pi: 'montecarlo-pi-v1' }[WL]] : ['mandelbrot-v1'];
const W = arg('size', DROP ? 3072 : 512), H = arg('size', DROP ? 3072 : 512);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const procs = [];
const diagLogs = [];
const fail = (m) => { console.error('FAIL:', m); for (const l of diagLogs.filter((l) => ['identity', 'warn', 'discover'].includes(l.kind)).slice(-20)) console.error('  log', l.kind + ':', l.text); cleanup(); process.exit(1); };
const tmpDirs = [];
// --profile-root=<dir>: reuse persistent browser profiles (<dir>/swarm-e2e-keep-pN) across runs, to show a returning
// worker re-claiming its ENS name with a key proof. Kept profiles are not deleted on cleanup.
const PROFILE_ROOT = process.argv.find((a) => a.startsWith('--profile-root='))?.slice(15);
const keepDirs = new Set();
// Kill whole process trees (Edge spawns many children on Windows) and delete temp profiles.
function cleanup() {
  for (const p of procs) {
    try { if (process.platform === 'win32' && p.pid) execSync(`taskkill /PID ${p.pid} /T /F`, { stdio: 'ignore' }); else p.kill('SIGKILL'); } catch {}
  }
  procs.length = 0;
  if (process.platform === 'win32') for (const d of tmpDirs) { // browsers may re-exec: kill anything still carrying our unique profile dir
    try { execSync(`powershell -NoProfile -Command "Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*${path.basename(d)}*' -and $_.ProcessId -ne $PID } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }"`, { stdio: 'ignore' }); } catch {}
  }
  for (const d of tmpDirs.splice(0)) { if (keepDirs.has(d)) continue; for (let i = 0; i < 5; i++) { try { rmSync(d, { recursive: true, force: true }); break; } catch { execSync(process.platform === 'win32' ? 'ping -n 2 127.0.0.1' : 'sleep 1', { stdio: 'ignore' }); } } }
}
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { cleanup(); process.exit(130); });
const emitAck = (s, ev, ...a) => new Promise((res) => s.emit(ev, ...a, res));

async function startServer() {
  if (EXT) { if (!(await fetch(URL_ + '/healthz')).ok) fail('external server unhealthy'); console.log('using existing server', URL_); return; }
  const p = spawn(process.execPath, ['--import', 'tsx', 'apps/server/src/index.ts'], { env: { ...process.env, PORT: String(LAT ? PORT + 100 : PORT), ...(DROP || ((RECRUIT || WL) && process.argv.includes('--deterministic')) ? { GEMINI_API_KEY: '', ANTHROPIC_API_KEY: '' } : {}) } /* drop-one (and --recruit --deterministic) use the deterministic planner so job size is predictable; --recruit otherwise uses the live LLM planner */, stdio: 'inherit' });
  procs.push(p);
  const direct = `http://localhost:${LAT ? PORT + 100 : PORT}`;
  let up = false;
  for (let i = 0; i < 300 && !up; i++) { try { up = (await fetch(direct + '/healthz')).ok; } catch {} if (!up) await sleep(200); } // up to 60 s: tsx cold start is slow on a busy machine
  if (!up) fail('server did not start');
  if (LAT) await startDelayProxy(PORT, PORT + 100, LAT);
}
async function startDelayProxy(listen, target, ms) {
  const { createServer, connect } = await import('node:net');
  const pipe = (from, to) => { from.on('data', (d) => setTimeout(() => { if (!to.destroyed) to.write(d); }, ms)); from.on('end', () => setTimeout(() => to.end(), ms)); from.on('error', () => to.destroy()); };
  const srv = createServer((c) => { const t = connect(target, '127.0.0.1'); pipe(c, t); pipe(t, c); c.on('close', () => t.destroy()); t.on('close', () => c.destroy()); });
  await new Promise((res) => srv.listen(listen, res));
  procs.push({ kill: () => srv.close() });
  console.log(`latency proxy :${listen} -> :${target}, +${ms} ms each way (simulated)`);
}

function nodeWorker(roomId) {
  const s = io(URL_, { transports: ['websocket'] });
  let done = 0;
  s.on('task:assigned', (t) => {
    const out = kernelOf(t.spec).execute(t.spec, t.unit, t.input ? new Uint8Array(t.input) : null);
    s.emit('task:completed', { assignmentId: t.assignmentId, computeMs: 1 }, out);
    done++;
  });
  s.on('connect', async () => {
    const r = await emitAck(s, 'room:join', { roomId, role: 'worker' });
    if (!r.ok) fail('worker join ' + r.error);
    await emitAck(s, 'worker:register', { label: 'node-client', workloads: CONSENT, capabilities: { cores: 4, userAgentClass: 'desktop', benchItersPerMs: 1000, maxConcurrent: 2 } });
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
async function launchBrowserWorker(roomId, idx = 0, provide = false) {
  const exe = findBrowser();
  if (!exe) fail('no Chrome/Edge found (set BROWSER_PATH)');
  let dir;
  if (PROFILE_ROOT) {
    dir = path.resolve(PROFILE_ROOT, `swarm-e2e-keep-p${idx}`);
    mkdirSync(dir, { recursive: true });
    rmSync(path.join(dir, 'DevToolsActivePort'), { force: true }); // never read a stale port from a previous run
    keepDirs.add(dir);
  } else dir = mkdtempSync(path.join(tmpdir(), 'swarm-e2e-'));
  tmpDirs.push(dir);
  // Port 0 = browser picks a free port and writes it to <profile>/DevToolsActivePort. This guarantees we
  // drive the browser we just launched (fresh profile), never a stale instance squatting on a fixed port.
  // Non-blocking kill (the event loop must keep servicing the owner socket). Chrome/Edge may re-exec, so on Windows
  // also kill every process whose command line carries our unique profile dir.
  const killTree = () => {
    try {
      if (process.platform === 'win32') {
        spawn('powershell', ['-NoProfile', '-Command', `Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*${path.basename(dir)}*' } | ForEach-Object { taskkill /PID $_.ProcessId /T /F }`], { stdio: 'ignore' });
        if (child.pid) spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
      } else child.kill('SIGKILL');
    } catch {}
  };
  const child = spawn(exe, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${dir}`, '--no-first-run', '--disable-gpu', 'about:blank'], { stdio: 'ignore' });
  procs.push(child);
  let port;
  for (let i = 0; i < 100 && !port; i++) {
    try { port = Number(readFileSync(path.join(dir, 'DevToolsActivePort'), 'utf8').split(/\r?\n/)[0]); } catch {}
    if (!port) await sleep(100);
  }
  if (!port) fail('browser did not report a DevTools port');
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
  // The device owner's consent is local storage state; seed it BEFORE the app loads (same value the consent checkboxes write).
  await send('Page.enable');
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `localStorage.setItem('swarm:consent:v1', ${JSON.stringify(JSON.stringify(CONSENT))})` });
  // --forget-ens: simulate a device that kept its key but lost the stored ENS name (cleared storage entry, 'Forget identity')
  if (process.argv.includes('--forget-ens')) await send('Page.addScriptToEvaluateOnNewDocument', { source: `if (!sessionStorage.getItem('fe')) { sessionStorage.setItem('fe','1'); Object.keys(localStorage).filter((k) => k.startsWith('swarmos.ens.v1.')).forEach((k) => localStorage.removeItem(k)); }` });
  await send('Page.navigate', { url: provide ? `${URL_}/` : `${URL_}/?room=${roomId}` });
  const waitFor = async (expr, label, ms = 30000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await evalJs(expr)) return; await sleep(200); } fail('browser timeout: ' + label); };
  const clickText = (t, sel = 'button') => evalJs(`(()=>{const e=[...document.querySelectorAll('${sel}')].find(b=>b.textContent.includes(${JSON.stringify(t)})&&!b.disabled);if(e){e.click();return true}return false})()`);
  if (provide) { // AirDrop-style: app root -> "Offer computing power" -> "Make me available" (benchmarks first) -> radar
    await waitFor(`[...document.querySelectorAll('a')].some(a=>a.textContent.includes('Offer computing power'))`, 'landing link "Offer computing power"');
    await clickText('Offer computing power', 'a');
    await waitFor(`[...document.querySelectorAll('button')].some(b=>b.textContent.includes('Make me available')&&!b.disabled)`, 'button "Make me available"');
    await clickText('Make me available');
    await waitFor(`document.body.innerText.includes('Available for agent requests')`, 'available for agent requests (benchmark + opt-in)', 60000);
    return { evalJs, clickText, close: () => Promise.race([send('Browser.close'), sleep(3000)]).catch(() => {}), kill: () => { killTree(); try { child.kill('SIGKILL'); } catch {} } };
  }
  await waitFor(`[...document.querySelectorAll('button')].some(b=>b.textContent.includes('Start sharing')&&!b.disabled)`, 'start sharing button');
  await evalJs(`[...document.querySelectorAll('button')].find(b=>b.textContent.includes('Start sharing')).click()`);
  await waitFor(`[...document.querySelectorAll('button')].some(b=>b.textContent.includes('Stop sharing'))`, 'sharing started (benchmark + opt-in)');
  return { evalJs, clickText, close: () => Promise.race([send('Browser.close'), sleep(3000)]).catch(() => {}), kill: () => { killTree(); try { child.kill('SIGKILL'); } catch {} } };
}

async function main() {
  await startServer();
  const owner = io(URL_, { transports: ['websocket'] });
  await new Promise((r) => owner.on('connect', r));
  const room = await emitAck(owner, 'room:create');
  if (!room.ok) fail('room:create');
  console.log('room', room.roomId);
  const acceptedRects = []; let killed = false, killedAt = 0, victim = null; const reassigned = [];
  const tileTimes = []; let jobT0 = 0;
  let assembled = new Uint16Array(W * H); let accepted = 0; const workerIds = new Set(); let spec;
  owner.on('job:planned', (p) => { spec = p.spec; assembled = new Uint16Array(spec.width * spec.height); }); // the planner may choose its own dimensions
  const unitResults = [];
  owner.on('tile:accepted', (t) => {
    const b = t.result; const ab = b instanceof ArrayBuffer ? b : b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
    unitResults.push({ taskId: t.taskId, unit: t.unit, result: ab });
    if (!WL) { const c = new Uint16Array(ab); for (let j = 0; j < t.rect.h; j++) assembled.set(c.subarray(j * t.rect.w, (j + 1) * t.rect.w), (t.rect.y + j) * spec.width + t.rect.x); }
    accepted++; workerIds.add(t.workerId); tileTimes.push(Date.now());
    acceptedRects.push({ workerId: t.workerId, rect: t.rect ?? t.unit });
    if (DROP && !killed && browsers.length && t.workerId === browsers[0].workerId) {
      killed = true; killedAt = accepted; victim = t.workerId;
      if (LEAVE) { console.log(`LEAVE-ONE: ${victim} clicks "Leave job" after its first accepted tile (${accepted} accepted so far)`); browsers[0].clickText('Leave job').then((ok) => { if (!ok) fail('leave-one: no "Leave job" button on the worker page'); }); }
      else { console.log(`DROP-ONE: killing browser of ${victim} after its first accepted tile (${accepted} accepted so far)`); browsers[0].kill(); }
    }
  });
  owner.on('task:reassigned', (e) => reassigned.push(e));
  const completed = new Promise((r) => owner.on('job:completed', r));
  const logs = diagLogs; owner.on('agent:log', (l) => logs.push(l));
  let finalState = null; let latestJob = null; owner.on('job:updated', (j) => { if (j?.state) { finalState = j.state; latestJob = j; } });

  const sharing = new Set(); const consented = new Set();
  const idents = new Map(); const caps = new Map();
  let directory = []; owner.on('providers:directory', (d) => { directory = d.providers; });
  let recruitSummary = null; owner.on('recruit:status', (r) => { recruitSummary = r; });
  owner.on('worker:joined', (w) => { if (w.identity?.eligible) idents.set(w.workerId, w.identity); if (w.capabilities?.benchItersPerMs) caps.set(w.workerId, w.capabilities); });
  owner.on('worker:updated', (w) => {
    if (WL && w.sharing && w.consent?.includes(CONSENT[1])) consented.add(w.workerId);
    if (w.sharing) sharing.add(w.workerId); else sharing.delete(w.workerId);
    if (w.identity?.eligible) idents.set(w.workerId, w.identity);
    if (w.capabilities?.benchItersPerMs) caps.set(w.workerId, w.capabilities);
  });
  const payments = new Map();
  for (const ev of ['payment:pending', 'payment:confirmed', 'payment:failed']) owner.on(ev, (p) => payments.set(p.paymentId, p));
  const infra = await (await fetch(URL_ + '/api/infra')).json();
  console.log('infra:', JSON.stringify({ ens: infra.ens.enabled && infra.ens.parent, settlement: infra.settlement.enabled && infra.settlement.settlement, planner: infra.planner.model ?? infra.planner.kind }));
  let nw;
  const need = BROWSER ? NB : 1;
  if (DROP && (!BROWSER || NB < 2)) fail('--drop-one needs --browser --browsers>=2');
  if (RECRUIT && !BROWSER) fail('--recruit needs --browser');
  const browsers = [];
  if (BROWSER && RECRUIT) {
    for (let i = 0; i < NB; i++) browsers.push(await launchBrowserWorker(room.roomId, i, true)); // devices are NOT in the room: they only advertise presence
  } else if (BROWSER && DROP) { // sequential so each browser can be mapped to its workerId
    for (let i = 0; i < NB; i++) {
      const before = new Set(sharing);
      const b = await launchBrowserWorker(room.roomId, i);
      for (let k = 0; k < 100 && sharing.size === before.size; k++) await sleep(100);
      b.workerId = [...sharing].find((x) => !before.has(x)); browsers.push(b);
    }
  } else if (BROWSER) await Promise.all(Array.from({ length: NB }, (_, i) => launchBrowserWorker(room.roomId, i)));
  else nw = nodeWorker(room.roomId);
  // wait until the owner sees every worker sharing
  if (RECRUIT) {
    for (let i = 0; i < 2400 && directory.filter((p) => p.eligible).length < NB; i++) await sleep(100);
    const el = directory.filter((p) => p.eligible);
    if (el.length < NB) fail(`only ${el.length}/${NB} providers became discoverable+eligible (directory: ${JSON.stringify(directory.map((p) => [p.label, p.eligible, p.identityStatus]))})`);
    if (sharing.size) fail('providers must not be room members before an invitation is accepted');
    for (const p of el) console.log('PROVIDER discoverable', p.providerId, p.ensName, 'payout', p.payoutAddress, 'price', p.price, 'bench', Math.round(p.benchItersPerMs), 'status', p.status);
  }
  if (!RECRUIT) for (let i = 0; i < 150 && sharing.size < need; i++) await sleep(100);
  if (WL && !RECRUIT) { for (let i = 0; i < 100 && consented.size < need; i++) await sleep(100); if (consented.size < need) fail(`only ${consented.size}/${need} workers declared consent for ${CONSENT[1]}`); console.log(`consent: ${consented.size} worker(s) consented to ${CONSENT[1]}`); }
  // With ENS on, eligibility is the ENS `swarmos.workloads` record: wait until a consent change has been published (Sepolia tx).
  if (WL && !RECRUIT && idents.size) { const has = () => [...idents.values()].filter((i) => i.workloads?.includes(CONSENT[1])).length; for (let i = 0; i < 1200 && has() < need; i++) await sleep(100); console.log(`ENS: ${has()}/${need} worker identities advertise ${CONSENT[1]}`); if (has() < need) fail(`ENS records do not advertise ${CONSENT[1]}`); }
  if (!RECRUIT && sharing.size < need) fail(`only ${sharing.size}/${need} sharing workers appeared`);
  if (infra.ens.enabled && !RECRUIT) { // ENS-gated: wait for live subname issuance + resolution (Sepolia txs, serialized)
    for (let i = 0; i < 2400 && idents.size < need; i++) await sleep(100);
    if (idents.size < need) fail(`only ${idents.size}/${need} workers have an eligible ENS identity`);
    for (const [wid, id] of idents) console.log('ENS identity', wid, id.ensName, 'payout', id.payoutAddress, 'price', id.price, 'bench', Math.round(caps.get(wid)?.benchItersPerMs ?? 0), 'iters/ms', caps.get(wid)?.userAgentClass);
  }

  // recruit mode: devices click "Accept" on the invitation popup (class texts per apps/web InviteSheet)
  let acceptTimer = null; const clicked = new Set();
  if (RECRUIT) acceptTimer = setInterval(() => { browsers.forEach(async (b, i) => { try { if (await b.clickText('Accept')) { if (!clicked.has(i)) console.log(`RECRUIT: browser ${i} clicked Accept`); clicked.add(i); } } catch {} }); }, 400);
  jobT0 = Date.now();
  let wlPayload = null; let uploadedRgba = null;
  if (WL === 'image') { // the owner's image: deterministic synthetic RGBA (gradients + noise), POSTed raw with the owner token
    const iw = arg('size', 320), ih = Math.round(iw * 0.75); const rgba = Buffer.alloc(iw * ih * 4); let seed = 12345;
    for (let y = 0; y < ih; y++) for (let x = 0; x < iw; x++) { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; const o = (y * iw + x) * 4; rgba[o] = (x * 255 / iw) | 0; rgba[o + 1] = (y * 255 / ih) | 0; rgba[o + 2] = (seed >>> 24) & 255; rgba[o + 3] = 255 - ((x + y) % 64); }
    const up = await (await fetch(URL_ + '/api/upload', { method: 'POST', headers: { 'content-type': 'application/octet-stream', 'x-room-id': room.roomId, 'x-owner-token': room.ownerToken, 'x-upload-kind': 'image-rgba', 'x-width': String(iw), 'x-height': String(ih) }, body: rgba })).json();
    if (!up.ok) fail('upload: ' + up.error);
    uploadedRgba = new Uint8Array(rgba); wlPayload = { prompt: 'blur this image', uploadId: up.upload.uploadId, shareDataConsent: true };
    console.log(`uploaded image ${iw}x${ih} (${up.upload.bytes} bytes, id ${up.upload.uploadId.slice(0, 8)}…)`);
  } else if (WL === 'matmul') wlPayload = { prompt: 'multiply two 96x96 matrices' };
  else if (WL === 'pi') wlPayload = { prompt: 'estimate pi with 3 million samples' };
  const r = await emitAck(owner, 'job:create', wlPayload ? { ...wlPayload, budget: 5, ...(RECRUIT ? { recruit: true } : {}) } : { prompt: DROP ? `${W}x${H} seahorse 2000 iterations ember` : RECRUIT ? `${W}x${H} seahorse 600 iterations ember` : `${W}x${H} quick ember`, budget: 5, ...(RECRUIT ? { recruit: true } : {}) });
  if (!r.ok) fail('job:create ' + r.error);
  const job = await Promise.race([completed, sleep(180000).then(() => null)]);
  if (acceptTimer) clearInterval(acceptTimer);
  if (!job) { for (const l of logs.slice(-25)) console.log('LOG', l.kind + ':', l.text.slice(0, 200)); fail(`timeout; accepted ${accepted}`); }
  let identical;
  if (!WL) { const expected = renderTile(spec, { x: 0, y: 0, w: spec.width, h: spec.height }); identical = expected.every((v, i) => v === assembled[i]); }
  else if (WL === 'image') {
    const whole = { x: 0, y: 0, w: spec.width, h: spec.height };
    const ref = filterRect(spec, whole, whole, uploadedRgba); const got = new Uint8Array(assembleImage(spec, unitResults.map((u) => ({ rect: u.unit, result: u.result }))).buffer);
    identical = ref.length === got.length && ref.every((v, i) => v === got[i]);
    console.log(`workload image-filter-v1: ${spec.op} ${spec.width}x${spec.height}, tile ${spec.tileSize}`);
  } else if (WL === 'matmul') {
    const d = seededMatrices(spec); const x = new Int16Array(d.buffer.slice(d.byteOffset, d.byteOffset + d.byteLength));
    const ref = multiplyRows(x.subarray(0, spec.m * spec.k), x.subarray(spec.m * spec.k), spec.m, spec.k, spec.n); const got = assembleMatrix(spec, unitResults);
    identical = ref.every((v, i) => v === got[i]); console.log(`workload matmul-v1: ${spec.m}x${spec.k} * ${spec.k}x${spec.n}`);
  } else {
    const agg = aggregatePi(unitResults.map((u) => ({ hits: new Uint32Array(u.result)[0], samples: u.unit.samples })));
    const refHits = unitResults.reduce((n, u) => n + countHits(spec.seed, u.unit.index, u.unit.samples), 0);
    identical = agg.hits === refHits; console.log(`workload montecarlo-pi-v1: pi ~ ${agg.estimate.toFixed(5)} +/- ${agg.stdError.toFixed(5)} over ${agg.samples} samples`);
  }
  console.log(`mode: ${BROWSER ? 'REAL BROWSER worker (CDP)' : 'Node-client integration test (NOT a browser)'}`);
  console.log(`tiles accepted ${accepted}/${job.totalTiles}, state ${job.state}, wall ${job.metrics?.wallMs} ms, workers ${workerIds.size}`);
  console.log(WL ? `identical to the local reference: ${identical}` : `assembled image identical to local full render: ${identical}`);
  if (tileTimes.length) { const gaps = tileTimes.slice(1).map((t, i) => t - tileTimes[i]).sort((a, b) => b - a); console.log(`timeline: job:create→first tile ${tileTimes[0] - jobT0} ms, first→last tile ${tileTimes.at(-1) - tileTimes[0]} ms, largest gaps ${gaps.slice(0, 5).join(',')} ms`); }
  if (TELEMETRY) {
    // settlement phases arrive after job:completed (job:updated carries them); wait briefly if settlement is on
    if (infra.settlement.enabled) for (let i = 0; i < 1800 && finalState !== 'completed' && finalState !== 'failed'; i++) await sleep(100);
    const m = (latestJob ?? job).metrics;
    console.log('TELEMETRY phases (coordinator-measured, ms):', JSON.stringify(m?.phases ?? {}));
    for (const c of m?.contributions ?? []) console.log(`TELEMETRY device ${c.workerId} ${c.ensName ?? '-'}: verifiedUnits ${c.verifiedUnits}, verifiedOps ${c.verifiedOps}, selfReportedComputeMs ${c.selfReportedComputeMs}, overheadMs ${c.overheadMs} (${c.verifiedUnits ? Math.round(c.overheadMs / c.verifiedUnits) : 0} per unit; network+queueing), earned ${c.earned}`);
    if ((latestJob ?? job).settlement) console.log('TELEMETRY settlement:', JSON.stringify((latestJob ?? job).settlement));
    for (const l of logs.filter((l) => l.kind === 'warn' && /returned to queue|rejected/.test(l.text))) console.log('TELEMETRY recovery:', l.text.slice(0, 160));
    if (logs.some((l) => /returned to queue/.test(l.text))) for (const l of logs.filter((l) => l.kind === 'assign' || l.kind === 'warn' || l.kind === 'verify').slice(-24)) console.log('TELEMETRY log', l.t - jobT0, l.kind, l.text.slice(0, 120));
    console.log('TELEMETRY_JSON', JSON.stringify({ wallMs: job.metrics?.wallMs, firstTileMs: tileTimes.length ? tileTimes[0] - jobT0 : null, spreadMs: tileTimes.length ? tileTimes.at(-1) - tileTimes[0] : null, phases: m?.phases ?? {}, contributions: m?.contributions ?? [] }));
  }
  console.log('log tail:', logs.slice(-3).map((l) => l.kind + ': ' + l.text).join(' | '));
  if (nw) console.log('node worker computed', nw.count(), 'tiles');
  console.log('per-worker:', JSON.stringify(job.metrics?.perWorker));
  if (!['completed', 'settling'].includes(job.state) || accepted !== job.totalTiles || !identical) fail('assertions');
  if (infra.settlement.enabled) {
    for (let i = 0; i < 1800 && ([...payments.values()].some((p) => p.state === 'pending') || payments.size === 0); i++) await sleep(100);
    for (let i = 0; i < 1800 && finalState !== 'completed' && finalState !== 'failed'; i++) await sleep(100);
    console.log('final job state:', finalState);
    for (const l of logs.filter((l) => l.kind === 'pay' || l.kind === 'plan' || l.kind === 'warn' || l.kind === 'identity')) console.log('LOG', l.kind + ':', l.text);
    for (const p of payments.values()) console.log('PAYMENT', p.state, p.ensName, p.recipient, p.amount, p.txHash ?? '', p.error ?? '');
    if (process.argv.includes('--require-payments') && ![...payments.values()].some((p) => p.state === 'confirmed')) fail('no confirmed payment');
  }
  if (RECRUIT) {
    console.log('RECRUIT summary:', JSON.stringify({ ...recruitSummary, invitations: recruitSummary?.invitations?.map((i) => [i.targetEnsName, i.state, i.estReward]) }));
    if (!recruitSummary || recruitSummary.recruited < NB || recruitSummary.accepted < NB) fail(`recruitment incomplete: ${JSON.stringify({ ...recruitSummary, invitations: undefined })}`);
    // On a public URL, real opted-in devices (not ours) can be discovered and can accept. Only count our own browsers.
    if (clicked.size < NB) fail(`only ${clicked.size}/${NB} harness browsers clicked Accept (server accepted=${recruitSummary?.accepted}; others may be real devices on the public site)`);
    const ours = new Set((await Promise.all(browsers.map((b) => b.evalJs(`Object.keys(localStorage).filter(k=>k.startsWith('swarmos.ens.v1.')).map(k=>localStorage.getItem(k)).join(',')`).catch(() => '')))).join(',').split(',').filter(Boolean));
    const recruitedNames = (recruitSummary?.invitations ?? []).filter((i) => i.state === 'accepted').map((i) => i.targetEnsName);
    console.log('harness ENS names:', [...ours].join(' '), '| accepted:', recruitedNames.join(' '));
    await sleep(2000); // each device's own Earnings must show only its own confirmed payout (not the job total)
    for (const b of browsers) console.log('DEVICE EARNINGS', await b.evalJs(`(()=>{const n=Object.keys(localStorage).filter(k=>k.startsWith('swarmos.ens.v1.')).map(k=>localStorage.getItem(k)).join(',');const e=[...document.querySelectorAll('.me-earn b')].map(x=>x.textContent).join('|');return n+' earned='+e})()`).catch(() => '?'));
    // Without ENS (no .env) devices have no ENS names; the click check above is then the ownership check.
    if (ours.size) for (const n of recruitedNames) if (!ours.has(n)) fail(`accepted device ${n} is not one of this harness's browsers`);
    for (const wid of workerIds) if (!idents.has(wid)) fail(`recruit ${wid} has no ENS identity`);
    if (workerIds.size < NB) fail(`only ${workerIds.size}/${NB} recruits contributed tiles`);
  }
  if (DROP) {
    if (!killed) fail('drop-one: victim never produced an accepted tile before completion');
    if (killedAt >= job.totalTiles) fail('drop-one: job finished before the kill; use a larger --size');
    const re = reassigned.filter((e) => e.fromWorkerId === victim);
    console.log(`DROP-ONE: victim ${victim}; tiles reassigned from victim: ${re.length}; survivor tiles: ${acceptedRects.filter((a) => a.workerId !== victim).length}`);
    if (re.length < 1) fail('drop-one: no tile was reassigned from the dropped worker');
    if (acceptedRects.filter((a) => a.workerId !== victim).length < 1) fail('drop-one: survivor contributed nothing');
    if (infra.settlement.enabled) {
      const { costOf } = await import('../../apps/server/src/pricing.ts');
      const id = idents.get(victim);
      const mine = acceptedRects.filter((a) => a.workerId === victim);
      const expectedAmt = mine.reduce((sum, a) => sum + costOf(spec, [a.rect], BigInt(id.price)), 0n);
      const pay = [...payments.values()].find((p) => p.workerId === victim && p.state === 'confirmed');
      console.log(`DROP-ONE: victim accepted ${mine.length} tile(s), expected payout ${expectedAmt}, paid ${pay?.amount ?? 'none'} tx ${pay?.txHash ?? ''}`);
      if (!pay || BigInt(pay.amount) !== expectedAmt) fail('drop-one: dropped worker not paid exactly for its accepted tiles');
    }
  }
  if (BROWSER && workerIds.size < NB) fail(`only ${workerIds.size}/${NB} browser contexts contributed accepted tiles`);
  console.log('PASS');
  // Persistent profiles: close browsers gracefully so localStorage (wallet key, issued ENS name) is flushed to disk; a hard
  // kill can drop a write made seconds earlier, which would look like a lost identity on the next run.
  if (PROFILE_ROOT) { await Promise.all(browsers.map((b) => b.close?.())); await sleep(1500); }
  cleanup(); process.exit(0);
}
main().catch((e) => fail(e.stack));
