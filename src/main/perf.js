// What Reboxed uses of the computer, for the gauge in the top bar: CPU (all its processes, share of
// the whole machine), RAM (its own, and how full the system is), GPU (Windows: 3D engine use of its
// processes, read by one typeperf that runs only while the gauge is shown).
import { app } from 'electron';
import os from 'node:os';
import { spawn } from 'node:child_process';

let gpuProc = null;
let header = null;
let gpuApp = null;
let gpuAll = null;
let lastAsk = 0;

function ourPids() { return new Set(app.getAppMetrics().map((m) => m.pid)); }

const cells = (line) => line.split('","').map((x) => x.replace(/^"|"$/g, ''));

function onGpuLine(line) {
  if (!line.startsWith('"')) return;
  const c = cells(line);
  if (c[0].startsWith('(PDH-CSV')) { header = c; return; }
  if (!header || c.length !== header.length) return;
  const pids = ourPids();
  let mine = 0; let all = 0;
  for (let i = 1; i < c.length; i++) {
    const v = Number(c[i]);
    if (!Number.isFinite(v)) continue;
    all += v;
    const m = /pid_(\d+)_/.exec(header[i]);
    if (m && pids.has(Number(m[1]))) mine += v;
  }
  gpuApp = Math.min(100, mine);
  gpuAll = Math.min(100, all);
}

function startGpu() {
  if (process.platform !== 'win32' || gpuProc) return;
  try {
    gpuProc = spawn('typeperf', ['\\GPU Engine(*engtype_3D)\\Utilization Percentage', '-si', '2'], { windowsHide: true });
    let buf = '';
    gpuProc.stdout.setEncoding('utf8');
    gpuProc.stdout.on('data', (d) => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) { onGpuLine(buf.slice(0, i).trim()); buf = buf.slice(i + 1); }
    });
    gpuProc.on('error', () => { gpuProc = null; });
    gpuProc.on('exit', () => { gpuProc = null; header = null; });
  } catch { gpuProc = null; }
}

function stopGpu() { try { gpuProc?.kill(); } catch { /* gone */ } gpuProc = null; }

// nobody looked for a while (gauge hidden, window closed): stop reading the GPU
setInterval(() => { if (gpuProc && Date.now() - lastAsk > 15000) stopGpu(); }, 5000).unref();
app.on('will-quit', stopGpu);

/** One reading: {cpu %, gpu % | null, gpuAll % | null, ramMB, ramSysPct}. */
export function perfSample() {
  lastAsk = Date.now();
  startGpu();
  const metrics = app.getAppMetrics();
  const cores = Math.max(1, os.cpus().length);
  const cpu = metrics.reduce((a, m) => a + (m.cpu?.percentCPUUsage ?? 0), 0) / cores;
  const ramKB = metrics.reduce((a, m) => a + (m.memory?.workingSetSize ?? 0), 0);
  return {
    cpu: Math.round(Math.min(100, cpu) * 10) / 10,
    gpu: gpuApp === null ? null : Math.round(gpuApp),
    gpuAll: gpuAll === null ? null : Math.round(gpuAll),
    ramMB: Math.round(ramKB / 1024),
    ramSysPct: Math.round((1 - os.freemem() / os.totalmem()) * 100),
  };
}
