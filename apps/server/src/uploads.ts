/**
 * Owner uploads (V3): raw decoded bytes over HTTP, authenticated with the owner token. In memory only:
 * TTL, <= WORKLOAD_LIMITS.maxUploadsPerRoom per room, size-capped, rate-limited. Never written to disk, never logged
 * (content, filenames and dimensions are not logged; only counts may be).
 */
import { createHash, randomBytes } from 'node:crypto';
import express, { type Express } from 'express';
import { WORKLOAD_LIMITS } from '@swarmos/shared';
import type { UploadInfo, UploadKind } from '@swarmos/shared';
import { TokenBucket } from './ratelimit';
import type { RoomManager } from './rooms';

export interface StoredUpload { info: UploadInfo; roomId: string; bytes: Uint8Array }

export class UploadStore {
  private m = new Map<string, StoredUpload>();
  constructor(private now: () => number = Date.now, private ttlMs: number = WORKLOAD_LIMITS.uploadTtlMs) {}

  private prune() { const t = this.now(); for (const [id, u] of this.m) if (u.info.expiresAt <= t) this.m.delete(id); }
  count(roomId: string) { this.prune(); let n = 0; for (const u of this.m.values()) if (u.roomId === roomId) n++; return n; }

  /** Validate the payload against the declared kind/dimensions; returns an error string or the stored info. */
  put(roomId: string, kind: UploadKind, bytes: Uint8Array, dims: { width?: number; height?: number; m?: number; k?: number; n?: number }): { ok: true; info: UploadInfo } | { ok: false; error: string; status: number } {
    this.prune();
    if (bytes.byteLength === 0 || bytes.byteLength > WORKLOAD_LIMITS.maxUploadBytes) return { ok: false, status: 413, error: 'upload too large or empty' };
    if (kind === 'image-rgba') {
      const { width: w, height: h } = dims;
      if (!Number.isInteger(w) || !Number.isInteger(h) || w! < 1 || h! < 1 || w! > WORKLOAD_LIMITS.maxImageSide || h! > WORKLOAD_LIMITS.maxImageSide || w! * h! > WORKLOAD_LIMITS.maxImagePixels) return { ok: false, status: 400, error: `image dimensions must be within ${WORKLOAD_LIMITS.maxImageSide}x${WORKLOAD_LIMITS.maxImageSide} (${WORKLOAD_LIMITS.maxImagePixels} pixels)` };
      if (bytes.byteLength !== w! * h! * 4) return { ok: false, status: 400, error: 'byte length does not match width×height×4 (RGBA8)' };
    } else if (kind === 'matrix-pair') {
      const { m, k, n } = dims; const max = WORKLOAD_LIMITS.maxMatrixDim;
      if (![m, k, n].every((x) => Number.isInteger(x) && x! >= 1 && x! <= max)) return { ok: false, status: 400, error: `matrix dimensions must be 1..${max}` };
      if (bytes.byteLength !== (m! * k! + k! * n!) * 2) return { ok: false, status: 400, error: 'byte length does not match (m·k + k·n) Int16 values' };
      const d = new Int16Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
      for (let i = 0; i < d.length; i++) if (d[i] > WORKLOAD_LIMITS.maxMatrixAbs || d[i] < -WORKLOAD_LIMITS.maxMatrixAbs) return { ok: false, status: 400, error: `matrix entries must be integers within ±${WORKLOAD_LIMITS.maxMatrixAbs}` };
    } else return { ok: false, status: 400, error: 'unknown upload kind' };
    if (this.count(roomId) >= WORKLOAD_LIMITS.maxUploadsPerRoom) return { ok: false, status: 429, error: `at most ${WORKLOAD_LIMITS.maxUploadsPerRoom} uploads per room at a time; wait for one to expire` };
    const uploadId = randomBytes(16).toString('hex');
    const info: UploadInfo = {
      uploadId, kind, bytes: bytes.byteLength, sha256: createHash('sha256').update(bytes).digest('hex'), expiresAt: this.now() + this.ttlMs,
      ...(kind === 'image-rgba' ? { width: dims.width, height: dims.height } : { m: dims.m, k: dims.k, n: dims.n }),
    };
    this.m.set(uploadId, { info, roomId, bytes: new Uint8Array(bytes) }); // private copy
    return { ok: true, info };
  }
  /** Room-scoped lookup: an upload id from another room is indistinguishable from a missing one. */
  get(roomId: string, uploadId: string): StoredUpload | undefined {
    this.prune(); const u = this.m.get(uploadId); return u && u.roomId === roomId ? u : undefined;
  }
  dropRoom(roomId: string) { for (const [id, u] of this.m) if (u.roomId === roomId) this.m.delete(id); }
}

const num = (v: unknown) => (typeof v === 'string' && /^\d{1,5}$/.test(v) ? Number(v) : undefined);

/** POST /api/upload — headers: x-room-id, x-owner-token, x-upload-kind, x-width/x-height | x-m/x-k/x-n. Body: raw bytes. */
export function mountUploadRoute(app: Express, rooms: RoomManager, store: UploadStore) {
  const perRoom = new Map<string, TokenBucket>();
  const perIp = new Map<string, TokenBucket>();
  const bucket = (m: Map<string, TokenBucket>, key: string, cap: number, perSec: number) => {
    let b = m.get(key); if (!b) { if (m.size > 2000) m.clear(); b = new TokenBucket(cap, perSec); m.set(key, b); } return b;
  };
  app.post('/api/upload',
    (req, res, next) => { // cheap gates BEFORE the body is read
      const ip = req.ip ?? 'unknown';
      if (!bucket(perIp, ip, 8, 8 / 60).take()) return void res.status(429).json({ ok: false, error: 'rate limited' });
      const roomId = String(req.header('x-room-id') ?? '');
      const room = /^[a-z0-9-]{4,40}$/.test(roomId) ? rooms.get(roomId) : undefined;
      if (!room || !rooms.verifyOwner(room, req.header('x-owner-token') ?? undefined)) return void res.status(401).json({ ok: false, error: 'owner token required' });
      if (!bucket(perRoom, roomId, 4, 4 / 60).take()) return void res.status(429).json({ ok: false, error: 'rate limited' });
      const len = Number(req.header('content-length') ?? 0);
      if (!(len > 0) || len > WORKLOAD_LIMITS.maxUploadBytes) return void res.status(413).json({ ok: false, error: 'upload too large or empty' });
      next();
    },
    express.raw({ type: 'application/octet-stream', limit: WORKLOAD_LIMITS.maxUploadBytes }),
    (req, res) => {
      const roomId = String(req.header('x-room-id'));
      if (!Buffer.isBuffer(req.body)) return void res.status(415).json({ ok: false, error: 'send application/octet-stream' });
      const kind = req.header('x-upload-kind') as UploadKind;
      const r = store.put(roomId, kind, req.body, { width: num(req.header('x-width')), height: num(req.header('x-height')), m: num(req.header('x-m')), k: num(req.header('x-k')), n: num(req.header('x-n')) });
      if (!r.ok) return void res.status(r.status).json({ ok: false, error: r.error });
      res.json({ ok: true, upload: r.info });
    },
  );
  // body-parser errors (too large etc.) must not leak or log content
  app.use('/api/upload', ((err: { status?: number }, _q: unknown, res: express.Response, _n: unknown) => res.status(err?.status === 413 ? 413 : 400).json({ ok: false, error: 'bad upload' })) as express.ErrorRequestHandler);
}
