import type { JobPublic, TileRect, WorkerPublic } from '@swarmos/shared';

/** TODO(identity agent): resolve ENS identity for the worker and update worker.identity / identityStatus. */
export function onWorkerRegistered(_worker: WorkerPublic): void {}

/** TODO(payments agent): record accepted tiles and settle on Tachi. Must not block the compute loop. */
export function onTilesAccepted(_job: JobPublic, _worker: WorkerPublic, _tiles: { taskId: string; rect: TileRect }[]): void {}
