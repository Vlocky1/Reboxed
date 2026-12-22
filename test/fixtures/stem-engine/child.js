// The stem process of the tests: gives stems-worker.js the port Electron gives it.
import { EventEmitter } from 'node:events';
import { pathToFileURL } from 'node:url';

const port = new EventEmitter();
port.postMessage = (m) => process.send(m);
process.parentPort = port;
const early = [];
let ready = false;
process.on('message', (data) => { if (ready) port.emit('message', { data }); else early.push(data); });
await import(pathToFileURL(process.argv[2]));
ready = true;
for (const data of early) port.emit('message', { data });
