import { WORKLOAD_LIMITS } from '@swarmos/shared';

/** Parse a CSV/whitespace-separated matrix of integers. Throws a user-readable Error. Limits: dims ≤ maxMatrixDim, |v| ≤ maxMatrixAbs. */
export function parseMatrixCsv(text: string, name = 'matrix'): { rows: number; cols: number; data: Int16Array } {
  const lines = text.replace(/\r/g, '').split('\n').map((l) => l.trim()).filter((l) => l.length > 0);
  if (!lines.length) throw new Error(`${name} is empty`);
  if (lines.length > WORKLOAD_LIMITS.maxMatrixDim) throw new Error(`${name} has more than ${WORKLOAD_LIMITS.maxMatrixDim} rows`);
  const rows = lines.map((l) => l.split(/[,;\t ]+/).filter((t) => t.length > 0));
  const cols = rows[0].length;
  if (cols > WORKLOAD_LIMITS.maxMatrixDim) throw new Error(`${name} has more than ${WORKLOAD_LIMITS.maxMatrixDim} columns`);
  const data = new Int16Array(rows.length * cols);
  rows.forEach((r, i) => {
    if (r.length !== cols) throw new Error(`${name}: row ${i + 1} has ${r.length} values, expected ${cols}`);
    r.forEach((t, j) => {
      if (!/^[+-]?\d{1,5}$/.test(t)) throw new Error(`${name}: row ${i + 1}, column ${j + 1} is not an integer ("${t.slice(0, 12)}")`);
      const v = Number(t);
      if (Math.abs(v) > WORKLOAD_LIMITS.maxMatrixAbs) throw new Error(`${name}: row ${i + 1}, column ${j + 1} is outside ±${WORKLOAD_LIMITS.maxMatrixAbs}`);
      data[i * cols + j] = v;
    });
  });
  return { rows: rows.length, cols, data };
}

/** A (m×k) and B (k×n) into the matrix-pair upload body: Int16 LE A then B. */
export function packMatrixPair(csvA: string, csvB: string): { body: Uint8Array; m: number; k: number; n: number } {
  const A = parseMatrixCsv(csvA, 'A'); const B = parseMatrixCsv(csvB, 'B');
  if (A.cols !== B.rows) throw new Error(`A is ${A.rows}×${A.cols} but B is ${B.rows}×${B.cols}: A's columns must equal B's rows`);
  const all = new Int16Array(A.data.length + B.data.length); all.set(A.data, 0); all.set(B.data, A.data.length);
  return { body: new Uint8Array(all.buffer), m: A.rows, k: A.cols, n: B.cols };
}

export function matrixToCsv(data: Int32Array, rows: number, cols: number): string {
  const out: string[] = [];
  for (let i = 0; i < rows; i++) out.push(Array.from(data.subarray(i * cols, (i + 1) * cols)).join(','));
  return out.join('\n') + '\n';
}
