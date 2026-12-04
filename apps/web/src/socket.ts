import { io, type Socket } from 'socket.io-client';

let s: Socket | null = null;
/** Single shared connection (same-origin; Vite proxies /socket.io in dev). */
export function getSocket(): Socket {
  if (!s) s = io({ transports: ['websocket', 'polling'] });
  return s;
}

export const store = {
  get: (k: string) => sessionStorage.getItem(k),
  set: (k: string, v: string) => sessionStorage.setItem(k, v),
  del: (k: string) => sessionStorage.removeItem(k),
};
