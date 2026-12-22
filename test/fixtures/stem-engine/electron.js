// Stands in for Electron in the tests of the stem service: the stem process is a plain Node process.
import { fork } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { fileURLToPath } from 'node:url';

export const blocker = { on: 0 };
export const powerSaveBlocker = { start: () => { blocker.on++; return 7; }, stop: () => { blocker.on--; } };
export const net = { fetch: (...a) => fetch(...a) };
export const children = [];
export const utilityProcess = {
  fork(path, _args, { env }) {
    const p = fork(fileURLToPath(new URL('./child.js', import.meta.url)), [path], { env, serialization: 'advanced' });
    const child = new EventEmitter();
    for (const ev of ['message', 'spawn', 'exit']) p.on(ev, (...a) => child.emit(ev, ...a));
    Object.defineProperty(child, 'pid', { get: () => p.pid });
    child.postMessage = (m) => { if (p.connected) p.send(m, () => {}); };
    child.kill = () => p.kill();
    children.push(child);
    return child;
  },
};
