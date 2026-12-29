import { app, BrowserWindow, clipboard, dialog, ipcMain, nativeImage, net, powerMonitor, protocol, safeStorage, session, shell } from 'electron';
import http from 'node:http';
import { readMashups, readSets as readRemashedSets } from './remashed.js';
import { LiveServer } from './live.js';
import { RpcServer } from './rpc.js';
import { spawn } from 'node:child_process';
import { perfSample } from './perf.js';
import { createHash } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { basename, dirname, extname, join, normalize, sep } from 'node:path';
import { access, copyFile, mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { LibraryStore } from './library-store.js';
import { deleteFiles } from './delete-files.js';
import { scanPaths, readTags, readBitrates, findFiles, listAudio, AUDIO_EXTENSIONS } from './scanner.js';
import { StemService } from './stems.js';
import { Storage, migrateLegacyAppDir, hasLibrary, copyDatabase, moveStemsRoot } from './storage.js';
import { Downloader } from './downloader.js';
import { GenreSources } from './genres.js';
import { NvidiaEngine } from './nvidia-engine.js';
import { ToolInstaller, TOOLS } from './tools.js';
import { clocksOf, leadsOf, onTheirClocks } from './mp3-leads.js';
import { gridOwner } from '../shared/analyse-again.js';
import { exportToDrive, listDrives, listBackups, undoExport, otherSoftwareRunning, beatsOf, cuesOf, waveformOf } from './cdj-export.js';
import { buildAnlz } from '../shared/cdj/anlz.js';
import { PluginStore } from './plugins.js';
import { Spotify, REDIRECT_URI, isCoverUrl } from './spotify.js';
import { nextSpotifyKeys, readSpotifyKeys } from './spotify-keys.js';
import { Deezer } from './deezer.js';
import { ITunes } from './itunes.js';
import { Requests } from './requests.js';
import { Lyrics, localLyrics } from './lyrics.js';
import { Whisper } from './whisper.js';
import { MetadataLookup } from './metadata.js';
import { Updater } from './updater.js';
import { LicenseManager } from './license.js';
import { AiClient } from './ai.js';
import { deleteBackup as djlibDelete, libraryPaths, listBackups as djlibBackups, readLibrary, restoreBackup as djlibRestore, sendToLibrary } from './dj-library.js';
import { readRbxd, unpackRbxd, writeRbxd } from './rbxd.js';
import { PRODUCT } from '../shared/product.js';
import { constants as osConstants, getPriority, hostname, setPriority, totalmem } from 'node:os';
import { guardIpc, hardenContents, hardenSession } from './security.js';
import { Recovery } from './recovery.js';
import { Recordings } from './recordings.js';

// Security: only Reboxed's own pages (app://rb) reach the main process, run in a window or get
// permissions. Set up before any IPC handler is registered.
const securityLog = (msg) => console.warn(`[security] ${msg}`);
guardIpc(ipcMain, { log: securityLog });
app.on('web-contents-created', (_e, contents) => hardenContents(contents, { log: securityLog }));

const here = dirname(fileURLToPath(import.meta.url));
const srcRoot = normalize(join(here, '..'));
// --shots=<folder>: screenshots of every feature on a demo library (npm run shots), in the same
// throw-away app folder as the smoke test.
const shotsDir = process.argv.find((a) => a.startsWith('--shots='))?.slice(8) ?? null;
const smoke = process.argv.includes('--smoke') || !!shotsDir;
// REBOXED_QUIET=1 (self-test only): no window at all, no graphics card, lowest priority. The test can run
// while the computer is used for something else; what it measures in time says nothing then.
const quiet = smoke && process.env.REBOXED_QUIET === '1';
if (quiet) {
  app.disableHardwareAcceleration();
  try { setPriority(osConstants.priority.PRIORITY_LOW); } catch { /* not allowed */ }
}

// App folder %APPDATA%/Reboxed (machine-local: location.json, stem models, caches). Versions before
// 1.2 used %APPDATA%/rbclone: it is moved here once. The smoke test runs in a temporary folder.
app.setName('Reboxed');
const smokeDir = smoke ? mkdtempSync(join(tmpdir(), 'reboxed-smoke-')) : null;
if (!smoke && !(!app.isPackaged && process.argv.some((a) => a.startsWith('--data-dir=')))) migrateLegacyAppDir(app.getPath('appData'));
// --data-dir=<folder>: a throw-away app folder, only when run from the source (tests by hand)
const devDataDir = !app.isPackaged ? process.argv.find((a) => a.startsWith('--data-dir='))?.slice(11) || null : null;
const appDir = smokeDir ?? devDataDir ?? join(app.getPath('appData'), 'Reboxed');
app.setPath('userData', appDir);
// What gave way, and what was playing then (a page that dies is opened again and takes over).
const recovery = new Recovery({ file: join(appDir, 'reboxed.log') });
let opened = false; // the window was shown: from then on a fault here is written down, it does not stop the music
process.on('uncaughtException', (err) => {
  console.error(err);
  recovery.log(`main: ${err?.stack ?? err}`);
  if (!opened && !smoke) { dialog.showErrorBox('Reboxed', String(err?.message ?? err)); app.exit(1); }
});
if (process.platform === 'win32') app.setAppUserModelId('com.reboxed.app');

// The decks' audio thread at real-time priority: decoding, analysis and stems then wait for it,
// not the other way round (already the default in recent Chromium on some systems).
app.commandLine.appendSwitch('enable-features', 'AudioWorkletRealtimeThread');
// lets the window hand the memory of a track back as soon as it leaves a deck (tidyMemory in app.js)
app.commandLine.appendSwitch('js-flags', '--expose-gc');

protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } },
  { scheme: 'media', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true } },
]);

const MIME = {
  '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.wasm': 'application/wasm', '.ttf': 'font/ttf',
};

/** app://rb/<path under src/> -> static file, confined to src/. */
async function serveApp(request) {
  const url = new URL(request.url);
  const file = normalize(join(srcRoot, decodeURIComponent(url.pathname)));
  if (!file.startsWith(srcRoot + sep)) return new Response('Forbidden', { status: 403 });
  try {
    return new Response(await readFile(file), { headers: { 'Content-Type': MIME[extname(file)] ?? 'application/octet-stream' } });
  } catch {
    return new Response('Not found', { status: 404 });
  }
}

/** media://local/<encoded absolute path> -> audio file (audio extensions, or cached stem PCM). */
function serveMedia(request) {
  const url = new URL(request.url);
  const file = normalize(decodeURIComponent(url.pathname.slice(1)));
  const isStem = extname(file) === '.pcm' && stems && file.startsWith(stems.root + sep);
  const isArt = extname(file) === '.jpg' && store && file.startsWith(join(store.dir, 'artwork') + sep);
  if (!isStem && !isArt && !AUDIO_EXTENSIONS.has(extname(file).toLowerCase())) return new Response('Forbidden', { status: 403 });
  return net.fetch(pathToFileURL(file).toString(), { headers: request.headers });
}

let store;
let live = null;
let agentDoor = null;
const agentPending = new Map();
let agentSeq = 0;

/** A call from the AI agent, answered by the page (it holds the library and decks). */
function callAgentPage(win, method, params) {
  if (!win || win.isDestroyed()) return Promise.reject(new Error('Reboxed has no window'));
  const id = ++agentSeq;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { agentPending.delete(id); reject(new Error('Reboxed did not answer in 30 s')); }, 30000);
    agentPending.set(id, { resolve, reject, timer });
    win.webContents.send('agent:call', { id, method, params });
  });
}

/** The command that adds Reboxed to Claude Code. */
function mcpInfo() {
  const script = join(srcRoot, 'mcp', 'server.mjs').replace(`app.asar${sep}`, `app.asar.unpacked${sep}`);
  return { exe: process.execPath, script, port: agentDoor?.port ?? null, command: `claude mcp add reboxed -s user -e ELECTRON_RUN_AS_NODE=1 -- "${process.execPath}" "${script}"` };
}

/** Smoke: start the MCP server like Claude Code does, list tools, read the state, answer the waiting request. */
function mcpSelfTest(answer) {
  const { exe, script } = mcpInfo();
  return new Promise((resolve) => {
    const p = spawn(exe, [script], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', REBOXED_DIR: appDir }, stdio: ['pipe', 'pipe', 'pipe'] });
    let out = ''; const got = new Map();
    const finish = (r) => { clearTimeout(t); try { p.kill(); } catch { /* gone */ } resolve(r); };
    const t = setTimeout(() => finish({ error: `timeout ${out.slice(0, 200)}` }), 20000);
    const send = (o) => p.stdin.write(`${JSON.stringify(o)}\n`);
    p.stdout.setEncoding('utf8');
    p.stdout.on('data', (d) => {
      out += d; let i;
      while ((i = out.indexOf('\n')) >= 0) {
        const line = out.slice(0, i); out = out.slice(i + 1);
        let m; try { m = JSON.parse(line); } catch { continue; }
        got.set(m.id, m);
        if (m.id === 4) {
          const reqs = JSON.parse(m.result?.content?.[0]?.text ?? '[]');
          send({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'answer_request', arguments: { id: reqs[0]?.id ?? 'none', answer } } });
        }
        if (m.id === 5) {
          finish({
            server: got.get(1)?.result?.serverInfo?.name,
            tools: got.get(2)?.result?.tools?.map((x) => x.name) ?? [],
            state: got.get(3)?.result?.content?.[0]?.text ?? '',
            requests: got.get(4)?.result?.content?.[0]?.text ?? '',
            answered: m.result?.content?.[0]?.text ?? '',
          });
        }
      }
    });
    send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'smoke', version: '1' } } });
    send({ jsonrpc: '2.0', method: 'notifications/initialized' });
    send({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
    send({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'get_state', arguments: {} } });
    send({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'get_requests', arguments: {} } });
  });
}

/** Smoke: listen to our own live link like Relighted does; the first frame with decks. */
/** Relighted's exe: the usual install folders, then the uninstall entries its installer writes. */
/** Where a sister app (Relighted, Remashed) is installed: its usual folders, then the uninstall registry. */
const findRelighted = () => findInstalled('Relighted');
const findRemashed = () => findInstalled('Remashed');
async function findInstalled(appName) {
  const env = process.env;
  const spots = [env.LOCALAPPDATA && join(env.LOCALAPPDATA, 'Programs', appName), env.ProgramFiles && join(env.ProgramFiles, appName), env['ProgramFiles(x86)'] && join(env['ProgramFiles(x86)'], appName)].filter(Boolean);
  for (const hive of ['HKCU', 'HKLM']) {
    const out = await new Promise((res) => {
      let o = '';
      const p = spawn('reg', ['query', `${hive}\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall`, '/s', '/f', appName, '/d'], { windowsHide: true });
      p.stdout.on('data', (d) => { o += d; }); p.on('error', () => res('')); p.on('close', () => res(o));
    });
    for (const block of out.split(/\r?\n(?=HKEY_)/)) {
      const loc = /InstallLocation\s+REG_\w+\s+(.+)/.exec(block)?.[1]?.trim();
      if (loc && new RegExp(`DisplayName\\s+REG_\\w+\\s+${appName}`, 'i').test(block)) spots.push(loc.replace(/^"|"$/g, ''));
    }
  }
  for (const dir of spots) {
    const exe = join(dir, `${appName}.exe`);
    if (await stat(exe).then((x) => x.isFile(), () => false)) return exe;
  }
  return null;
}

function liveSelfTest() {
  return new Promise((resolve) => {
    if (!live?.port) { resolve({ error: 'not started' }); return; }
    let buf = '';
    const req = http.get({ host: '127.0.0.1', port: live.port, path: '/live' }, (res) => {
      res.setEncoding('utf8');
      res.on('data', (d) => {
        buf += d;
        const m = /data: (.*)\n\n/.exec(buf);
        if (m) { req.destroy(); resolve({ port: live.port, frame: JSON.parse(m[1]) }); }
      });
    });
    req.on('error', (e) => resolve({ error: e.message }));
    setTimeout(() => { req.destroy(); resolve({ error: 'no frame in 3 s' }); }, 3000);
  });
}
let stems;
let downloader;
let storage;
let plugins;

/** Embedded cover -> 96 px JPEG thumbnail in userData/artwork (deduplicated by content hash). */
async function saveArtwork(data) {
  const buf = Buffer.from(data);
  const dir = join(store.dir, 'artwork');
  const file = join(dir, `${createHash('sha1').update(buf).digest('hex').slice(0, 20)}.jpg`);
  try { await access(file); return file; } catch { /* not cached yet */ }
  const img = nativeImage.createFromBuffer(buf);
  if (img.isEmpty()) return '';
  await mkdir(dir, { recursive: true });
  await writeFile(file, img.resize({ width: 96, quality: 'good' }).toJPEG(82));
  return file;
}

const recordings = new Recordings(() => join(smoke ? store.dir : app.getPath('music'), 'Reboxed Recordings'));

function registerIpc(win) {
  stems = new StemService(appDir, storage, (ch, ...args) => { if (!win.isDestroyed()) win.webContents.send(ch, ...args); });
  // Dev/smoke: point at already-downloaded models instead of fetching them.
  if (process.env.REBOXED_STEM_MODEL) stems.overrides.hq = process.env.REBOXED_STEM_MODEL;
  if (process.env.REBOXED_SPLEETER_DIR) stems.overrides.fast = process.env.REBOXED_SPLEETER_DIR;
  // NVIDIA stem engine (CUDA), installed on request. REBOXED_NVIDIA_DIR: an engine installed elsewhere (tests).
  stems.nvidia = new NvidiaEngine({
    appDir, fetch: (url, opts) => net.fetch(url, opts), version: app.getVersion(), dir: process.env.REBOXED_NVIDIA_DIR,
    send: (ch, ...args) => { if (!win.isDestroyed()) win.webContents.send(ch, ...args); },
  });
  ipcMain.handle('nvidia:status', () => stems.nvidia.status());
  ipcMain.handle('nvidia:install', () => stems.nvidia.install());
  ipcMain.handle('nvidia:remove', async () => {
    stems.children.cuda?.kill(); // its DLLs are in use while the process lives
    return stems.nvidia.remove();
  });

  // Database folder (library, analysis, artwork, captures; may be a USB drive) and stems folder.
  ipcMain.handle('storage:info', () => storage.info());
  ipcMain.handle('storage:hasLibrary', (_e, dir) => hasLibrary(dir));
  /** mode 'move': copy the current library there; 'open': use the library already there. Restarts. */
  ipcMain.handle('storage:setDatabase', async (_e, dir, mode) => {
    if (mode === 'move') await copyDatabase(store.dir, dir, { withStems: storage.cfg.stemsMode === 'database' });
    storage.cfg.database = dir && normalize(dir) !== normalize(appDir) ? dir : null;
    await storage.save();
    if (!smoke) { app.relaunch(); app.exit(0); }
    return storage.info();
  });
  /** mode 'database' | 'custom' | 'beside'; move = bring the existing stems folders along. */
  ipcMain.handle('storage:setStems', async (_e, mode, dir, move) => {
    const before = storage.stemsRoot;
    storage.cfg.stemsMode = mode;
    storage.cfg.stemsDir = mode === 'custom' ? dir : storage.cfg.stemsDir;
    await storage.save();
    const moved = move ? await moveStemsRoot(before, storage.stemsRoot) : 0;
    return { moved, info: storage.info() };
  });
  ipcMain.handle('stems:relocate', (_e, id, oldPath, newPath) => stems.relocate(id, oldPath, newPath));
  ipcMain.handle('stems:convertToMp3', (_e, tracks, kbps) => stems.convertToMp3(tracks, kbps));
  ipcMain.handle('fs:listAudio', (_e, dir, deep) => listAudio(dir, deep));
  // Hardware plugins (docs/PLUGINS.md): built-in ones in src/plugins, the user's in <app folder>/plugins.
  plugins = new PluginStore(join(srcRoot, 'plugins'), join(appDir, 'plugins'));
  ipcMain.handle('plugins:list', () => plugins.list());
  ipcMain.handle('plugins:read', (_e, id, file) => plugins.read(id, file));
  ipcMain.handle('plugins:install', (_e, dir) => plugins.install(dir));
  ipcMain.handle('plugins:remove', (_e, id) => plugins.remove(id));
  ipcMain.handle('plugins:createFromCsv', (_e, csv, opts) => plugins.createFromCsv(csv, opts));
  ipcMain.handle('plugins:openFolder', async () => { await mkdir(plugins.userDir, { recursive: true }); return shell.openPath(plugins.userDir); });
  // Spotify track information lookup. The Client Secret is kept encrypted (OS keychain) in location.json.
  // Online lookups never hang the dialog: 15 s per request at most.
  const timedFetch = async (url, opts = {}) => {
    try { return await net.fetch(url, { ...opts, signal: AbortSignal.timeout(15000) }); } catch (err) {
      throw new Error(err.name === 'TimeoutError' || err.name === 'AbortError' ? `no answer from ${new URL(url).hostname} (15 s)` : `${new URL(url).hostname}: ${err.message}`);
    }
  };
  const decrypt = (b64) => safeStorage.decryptString(Buffer.from(b64, 'base64'));
  const spotifyKeysHere = () => readSpotifyKeys(storage.cfg.spotify, decrypt);
  const spotify = new Spotify({
    fetch: timedFetch,
    credentials: () => {
      const c = spotifyKeysHere();
      return c.clientId ? { clientId: c.clientId, secret: c.secret } : null;
    },
    // the Spotify account (whole playlists): its refresh token, encrypted
    account: {
      get: () => spotifyKeysHere().refresh,
      set: async (refresh) => {
        if (!storage.cfg.spotify) return;
        storage.cfg.spotify = { ...storage.cfg.spotify, refresh: refresh ? safeStorage.encryptString(refresh).toString('base64') : null, user: refresh ? storage.cfg.spotify.user : null };
        await storage.save();
      },
    },
  });
  const spotifyKeys = () => { const c = spotifyKeysHere(); return !!(c.clientId && c.secret); };
  ipcMain.handle('spotify:signIn', async () => {
    const me = await spotify.signIn((url) => shell.openExternal(url));
    storage.cfg.spotify = { ...storage.cfg.spotify, user: me.name };
    await storage.save();
    return me;
  });
  ipcMain.handle('spotify:signOut', () => spotify.signOut());
  ipcMain.handle('spotify:account', () => ({ signedIn: spotify.signedIn, user: spotifyKeysHere().user, redirectUri: REDIRECT_URI }));
  ipcMain.handle('spotify:myPlaylists', () => spotify.myPlaylists());
  const spotifyStatus = () => { const c = spotifyKeysHere(); return { clientId: c.clientId, hasSecret: !!c.secret, foreign: c.foreign }; };
  ipcMain.handle('spotify:status', spotifyStatus);
  ipcMain.handle('spotify:setCredentials', async (_e, clientId, secret) => {
    storage.cfg.spotify = nextSpotifyKeys(storage.cfg.spotify, { clientId, secret }, { decrypt, encrypt: (t) => safeStorage.encryptString(t).toString('base64') });
    await storage.save();
    spotify.forget();
    if (storage.cfg.spotify?.secret) await spotify.auth(); // check the credentials now
    return spotifyStatus();
  });
  ipcMain.handle('spotify:lookup', (_e, q) => spotify.lookup(q));
  // Tracks of a Spotify playlist / album (to find each one on YouTube): the Web API when set up, else the public embed page.
  ipcMain.handle('spotify:playlist', (_e, url) => spotify.playlist(url, spotifyKeys()));
  // Deezer (no account) + Spotify (when set up), merged: Deezer brings the genres Spotify lacks.
  // Genre: Discogs styles (personal token, stored encrypted) + MusicBrainz + Deezer, voted.
  const discogsToken = () => {
    const enc = storage.cfg.discogs?.token;
    if (!enc) return null;
    try { return safeStorage.decryptString(Buffer.from(enc, 'base64')); } catch { return null; }
  };
  const genres = new GenreSources({ fetch: timedFetch, discogsToken });
  const deezer = new Deezer({ fetch: timedFetch });
  const metadata = new MetadataLookup({ spotify, deezer, spotifyReady: () => spotifyKeys(), genres, itunes: new ITunes({ fetch: timedFetch, country: () => app.getLocaleCountryCode() }) });
  // Spotify / Deezer in the download window: they give the track lists (search, track, album,
  // playlist); the audio of each track is then found on YouTube. Deezer's public API needs no account.
  ipcMain.handle('catalog:read', (_e, url) => {
    const u = String(url ?? '');
    if (/spotify/i.test(u)) return spotify.playlist(u, spotifyKeys());
    if (/deezer|dzr\.page\.link/i.test(u)) return deezer.readLink(u);
    throw new Error('Not a Spotify or Deezer link');
  });
  ipcMain.handle('catalog:search', (_e, platform, q) => {
    if (platform === 'deezer') return deezer.searchTracks(q);
    if (platform === 'spotify') {
      if (!spotifyKeys()) throw new Error('Searching Spotify needs your Spotify keys (Preferences > Accounts). Spotify links work without them, and Deezer search needs no account.');
      return spotify.searchTracks(q);
    }
    throw new Error(`no catalog search for ${platform}`);
  });
  ipcMain.handle('catalog:status', () => ({ spotifyKeys: spotifyKeys() }));
  ipcMain.handle('metadata:lookup', (_e, q, source, opts) => metadata.lookup(q, source, opts));
  // Lyrics (LRCLIB) and their window, which can go on another screen (in front of the audience).
  const lyrics = new Lyrics({ fetch: timedFetch, userAgent: `Reboxed/${app.getVersion()} (https://reboxed.github.io)`, youtube: () => downloader });
  ipcMain.handle('lyrics:find', (_e, track) => lyrics.find({ title: String(track?.title ?? ''), artist: String(track?.artist ?? ''), duration: Number(track?.duration) || 0 }));
  ipcMain.handle('lyrics:list', (_e, q) => lyrics.list(q));
  ipcMain.handle('lyrics:local', (_e, path) => localLyrics(path));
  ipcMain.handle('lyrics:open', () => { openLyricsWindow(win); return true; });
  ipcMain.handle('lyrics:window', (_e, o = {}) => {
    const lw = lyricsWin && !lyricsWin.isDestroyed() ? lyricsWin : null;
    if (!lw) return null;
    if (typeof o.onTop === 'boolean') lw.setAlwaysOnTop(o.onTop, 'floating');
    if (typeof o.fullscreen === 'boolean') lw.setFullScreen(o.fullscreen);
    return { onTop: lw.isAlwaysOnTop(), fullscreen: lw.isFullScreen() };
  });
  // AI lyrics sync: speech recognition on this computer (whisper.cpp), installed on request.
  const whisper = new Whisper({ dir: join(appDir, 'whisper'), fetch: (url, o) => net.fetch(url, o), version: app.getVersion(),
    send: (ch, ...args) => { if (!win.isDestroyed()) win.webContents.send(ch, ...args); } });
  ipcMain.handle('whisper:status', () => whisper.status());
  ipcMain.handle('whisper:install', (_e, model) => whisper.install(model === 'small' ? 'small' : 'base'));
  ipcMain.handle('whisper:transcribe', (_e, samples, o = {}) => {
    if (!(samples instanceof Float32Array) || samples.length > 16000 * 60 * 20) throw new Error('audio missing or longer than 20 minutes');
    return whisper.transcribe(samples, { model: o.model === 'small' ? 'small' : 'base', language: String(o.language ?? 'auto'), prompt: String(o.prompt ?? '') });
  });
  ipcMain.handle('whisper:cancel', () => whisper.cancel());
  ipcMain.handle('discogs:status', () => ({ hasToken: !!discogsToken() }));
  ipcMain.handle('discogs:setToken', async (_e, token) => {
    if (token) await genres.checkDiscogs(token); // refused tokens are not saved
    storage.cfg.discogs = token ? { token: safeStorage.encryptString(token).toString('base64') } : null;
    await storage.save();
    return { hasToken: !!token };
  });
  /** Cover from a URL (Spotify, Deezer) -> library artwork thumbnail path. */
  ipcMain.handle('artwork:fromUrl', async (_e, url) => {
    if (!isCoverUrl(url)) throw new Error('unsupported artwork URL');
    const res = await net.fetch(url);
    if (!res.ok) throw new Error(`artwork ${res.status}`);
    return saveArtwork(new Uint8Array(await res.arrayBuffer()));
  });
  // track requests of the public (a self-test never opens a real room)
  const requests = new Requests({ file: join(app.getPath('userData'), 'requests.json'), fetch: smoke ? async () => { throw new Error('test'); } : timedFetch, onChange: (s) => { if (win && !win.isDestroyed()) win.webContents.send('requests:change', s); } });
  ipcMain.handle('requests:state', async () => { await requests.load(); return requests.state(); });
  ipcMain.handle('requests:start', () => requests.start());
  ipcMain.handle('requests:stop', () => requests.stop());
  ipcMain.handle('requests:set', (_e, o) => requests.set({ name: o?.name, password: o?.password }));
  ipcMain.handle('requests:send', (_e, m) => requests.command(m));
  /** Cover chosen by hand (the page sends a JPEG of at most 600 px). */
  ipcMain.handle('artwork:fromData', (_e, data) => {
    if (!(data instanceof Uint8Array) || !data.length || data.length > 8e6) throw new Error('unsupported picture');
    return saveArtwork(data);
  });
  // Export to a USB drive for CDJ / XDJ players.
  ipcMain.handle('cdj:drives', () => listDrives());
  ipcMain.handle('cdj:export', async (e, job) => exportToDrive({ ...job, tracks: await onTheirClocks(job.tracks) }, {
    getAnalysis: (id) => store.getAnalysis(id),
    resizeJpeg: (buf, size) => { const img = nativeImage.createFromBuffer(buf); return img.isEmpty() ? null : img.resize({ width: size, height: size, quality: 'good' }).toJPEG(85); },
    progress: (p) => { if (!e.sender.isDestroyed()) e.sender.send('cdj:progress', p); },
  }));
  // Undo an export: only a backup-… folder of that drive's PIONEER\rekordbox
  ipcMain.handle('cdj:backups', (_e, root) => listBackups(String(root)));
  // Write straight into the other DJ software's library (experimental, a copy put aside first).
  const djlib = libraryPaths(app.getPath('appData'));
  const sqlcipher = () => createRequire(import.meta.url)('better-sqlite3-multiple-ciphers');
  // the driver loads and encrypts (a small file in the temp folder: keys need a real file)
  const driverOk = () => {
    const file = join(tmpdir(), `reboxed-driver-${process.pid}.db`);
    try {
      const D = sqlcipher();
      const t = new D(file);
      t.pragma("cipher='sqlcipher'"); t.pragma('legacy=4'); t.pragma("key='reboxed'");
      t.exec('create table if not exists a (b)');
      t.close();
      return true;
    } catch { return false; } finally { rmSync(file, { force: true }); }
  };
  ipcMain.handle('djlib:status', async () => ({ found: existsSync(djlib.db), dir: djlib.dir, running: await otherSoftwareRunning(), backups: await djlibBackups(djlib), driverOk: driverOk() }));
  ipcMain.handle('djlib:read', () => readLibrary({ appData: app.getPath('appData'), Database: sqlcipher() }));
  // Its own icon, taken from the copy installed on this computer (Reboxed ships none): data URL or null.
  ipcMain.handle('djlib:icon', async () => {
    for (const root of [process.env.ProgramFiles, process.env['ProgramFiles(x86)']].filter(Boolean)) {
      for (const dir of ['rekordbox', 'Pioneer', 'AlphaTheta']) {
        const base = join(root, dir);
        const found = (await readdir(base).catch(() => [])).filter((n) => /^rekordbox/i.test(n)).sort((a, b) => b.localeCompare(a, 'en', { numeric: true })).map((n) => join(base, n, 'rekordbox.exe')).find((p) => existsSync(p));
        if (!found) continue;
        const img = await app.getFileIcon(found, { size: 'normal' }).catch(() => null);
        if (img && !img.isEmpty()) return img.toDataURL();
      }
    }
    return null;
  });
  // Reboxed's own collection file (.rbxd): made by one Reboxed, read by another.
  const rbxdProgress = (e) => (done, total) => { if (!e.sender.isDestroyed()) e.sender.send('rbxd:progress', done, total); };
  ipcMain.handle('rbxd:write', (e, file, manifest) => {
    if (!/\.rbxd$/i.test(String(file))) throw new Error('This is not a Reboxed collection file');
    return writeRbxd(String(file), { ...manifest, app: app.getVersion() }, { analysis: (id) => store.getAnalysis(id), progress: rbxdProgress(e) });
  });
  ipcMain.handle('rbxd:read', (_e, file) => readRbxd(String(file)));
  ipcMain.handle('rbxd:unpack', (e, file, ids) => unpackRbxd(String(file), ids, { putAnalysis: (id, data) => store.putAnalysis(id, data), artworkDir: join(store.dir, 'artwork'), progress: rbxdProgress(e) }));
  ipcMain.handle('stems:whereMany', async (_e, list) => {
    const out = [];
    for (let i = 0; i < list.length; i += 16) out.push(...await Promise.all(list.slice(i, i + 16).map(async ({ id, path }) => { const m = await stems.meta(id, path).catch(() => null); return m && m.format !== 'pcm' ? { dir: m.dir, quality: m.quality ?? 'hq' } : null; })));
    return out;
  });
  ipcMain.handle('stems:useFolder', async (_e, root) => {
    const list = storage.cfg.stemsExtra ?? [];
    if (!list.some((r) => r.toLowerCase() === String(root).toLowerCase())) { storage.cfg.stemsExtra = [...list, String(root)]; await storage.save(); }
  });
  ipcMain.handle('djlib:send', async (_e, job) => sendToLibrary({
    appData: app.getPath('appData'), Database: sqlcipher(), running: otherSoftwareRunning, tracks: await onTheirClocks(job.tracks), playlists: job.playlists,
    // Reboxed's grid, cues and waveforms as analysis files, for tracks analysed here: the software does not analyse them again
    analysis: async (t) => {
      const beats = beatsOf(t);
      if (!beats.length) return null;
      const waveform = waveformOf(await store.getAnalysis(t.id).catch(() => null), t.lead);
      return (path) => buildAnlz({ path, beats, cues: cuesOf(t), waveform });
    },
  }));
  ipcMain.handle('djlib:deleteBackup', async (_e, name) => { await djlibDelete(djlib, String(name)); return djlibBackups(djlib); });
  ipcMain.handle('djlib:restore', async (_e, name) => {
    if (await otherSoftwareRunning()) throw new Error('Close your other DJ software first: nothing was changed');
    await djlibRestore(djlib, String(name));
    return djlibBackups(djlib);
  });
  ipcMain.handle('cdj:undo', async (_e, root, dir) => {
    const rb = normalize(join(String(root), 'PIONEER', 'rekordbox'));
    const d = normalize(String(dir));
    if (normalize(join(d, '..')) !== rb || !/^backup-[\w-]+$/.test(basename(d))) throw new Error('Not a backup of this drive');
    if (await otherSoftwareRunning()) throw new Error('Close your other DJ software first: it keeps the drive\'s library open.');
    return undoExport(String(root), d);
  });
  // Migration to a USB drive: tags of candidate files (no artwork), 8 at a time.
  ipcMain.handle('tags:readMany', async (_e, paths) => {
    const out = {};
    for (let i = 0; i < paths.length; i += 8) {
      const part = await Promise.all(paths.slice(i, i + 8).map((p) => readTags(p)));
      part.forEach((t, k) => { out[paths[i + k]] = { title: t.title, artist: t.artist, duration: t.duration ?? 0 }; });
    }
    return out;
  });
  /** Copy a file into a folder without overwriting (same size already there = reused). Returns the new path. */
  ipcMain.handle('fs:copyInto', async (_e, src, dir) => {
    await mkdir(dir, { recursive: true });
    const size = (await stat(src)).size;
    const ext = extname(src); const name = basename(src, ext);
    for (let k = 1; k < 100; k++) {
      const dest = join(dir, k === 1 ? `${name}${ext}` : `${name} (${k})${ext}`);
      let existing = null;
      try { existing = await stat(dest); } catch { /* free */ }
      if (existing) { if (existing.size === size) return dest; continue; }
      await copyFile(src, dest);
      if ((await stat(dest)).size !== size) throw new Error(`copy of ${src} is incomplete`);
      return dest;
    }
    throw new Error(`no free name for ${src} in ${dir}`);
  });
  // Local copies replaced by the ones on the USB drive go to the Recycle Bin (recoverable).
  ipcMain.handle('fs:trash', async (_e, paths) => {
    let n = 0;
    for (const p of paths) { try { await shell.trashItem(p); n++; } catch { /* in use or gone */ } }
    return n;
  });
  // Music files the user deletes: Recycle Bin, or for good where there is none (delete-files.js).
  ipcMain.handle('fs:deleteFiles', (_e, paths, forever) => deleteFiles(paths, { trash: smoke ? async () => { throw new Error('no bin'); } : (p) => shell.trashItem(p), forever: !!forever }));
  // Only known sites open in the browser: YouTube results, and Reboxed's own pages (GitHub, website, Instagram).
  ipcMain.handle('shell:openExternal', (_e, url) => {
    const allowed = /^https:\/\/(www\.|music\.)?youtube\.com\/|^https:\/\/youtu\.be\//.test(url)
      || /^https:\/\/github\.com\/(Vlocky1\/Reboxed|Reboxed\/downloads|Reboxed\/remashed|Reboxed\/relighted)(\/|$)/.test(url)
      || /^https:\/\/(vlocky1|reboxed)\.github\.io\//.test(url)
      // Shop (licence, beta key) and donations.
      // Dodo Payments: checkout links and the customer portal (keys, receipts)
      || /^https:\/\/([a-z0-9-]+\.)*dodopayments\.com\//.test(url)
      || /^https:\/\/(www\.)?(ko-fi\.com|buymeacoffee\.com)\/[\w.-]+\/?$/.test(url)
      || /^https:\/\/(www\.)?instagram\.com\/rebox\.ed\/?$/.test(url)
      // Preferences > Accounts: where each key is made (these exact pages only).
      || ['https://developer.spotify.com/dashboard', 'https://www.discogs.com/settings/developers', 'https://aistudio.google.com/apikey'].includes(url);
    if (allowed) shell.openExternal(url);
    return allowed;
  });
  downloader = new Downloader((ch, ...args) => { if (!win.isDestroyed()) win.webContents.send(ch, ...args); });
  // yt-dlp / deno / ffmpeg installed from the app go to Reboxed's own tools folder.
  downloader.toolsDir = join(appDir, 'tools');
  const toolInstaller = new ToolInstaller({
    dir: downloader.toolsDir, fetch: (url, opts) => net.fetch(url, opts), version: app.getVersion(),
    send: (ch, ...args) => { if (!win.isDestroyed()) win.webContents.send(ch, ...args); },
  });
  ipcMain.handle('dl:tools', (_e, dir) => { downloader.customDir = dir ?? ''; return downloader.tools(); });
  ipcMain.handle('tools:install', async (_e, names) => { await toolInstaller.install(names.filter((n) => TOOLS[n])); return downloader.tools(); });
  ipcMain.handle('tools:updateYtdlp', async () => ({ ...(await toolInstaller.updateYtdlp()), tools: await downloader.tools() }));
  ipcMain.handle('dl:search', (_e, q, n, platform) => downloader.search(q, n, platform));
  ipcMain.handle('dl:feed', (_e, url, n) => downloader.feed(url, n));
  ipcMain.handle('dl:resolve', (_e, url) => downloader.resolve(url));
  ipcMain.handle('dl:resolveList', (_e, url) => downloader.resolveList(url));
  ipcMain.handle('dl:download', (_e, item, opts) => downloader.download(item, opts));
  ipcMain.handle('dl:cancel', (_e, key) => downloader.cancel(key));
  ipcMain.handle('stems:status', () => stems.status());
  ipcMain.handle('stems:download', (_e, quality) => stems.downloadModel(quality));
  ipcMain.handle('stems:meta', (_e, id, trackPath) => stems.meta(id, trackPath));
  ipcMain.handle('stems:exportTo', (_e, id, trackPath, dest) => stems.exportTo(id, trackPath, dest));
  ipcMain.handle('stems:adopt', (_e, id, trackPath, src) => stems.adopt(id, trackPath, src));
  ipcMain.handle('stems:feed', (_e, id, length, at, left, right) => stems.feed(id, length, at, left, right));
  ipcMain.handle('stems:separate', (_e, id, opts) => stems.separate(id, opts));
  ipcMain.handle('stems:listen', (_e, id, wanted) => stems.listen(String(id), !!wanted));
  ipcMain.handle('stems:space', (_e, trackPath) => stems.space(trackPath));
  ipcMain.handle('stems:hush', (_e, on) => stems.hush(!!on));
  ipcMain.handle('stems:cancel', (_e, id) => stems.cancel(String(id)));
  ipcMain.handle('stems:delete', (_e, id, trackPath) => stems.remove(id, trackPath));
  ipcMain.handle('stems:deleteAll', () => stems.removeAll());
  ipcMain.handle('stems:bench', (_e, quality, ep, seconds) => stems.bench(quality, ep, seconds));

  // A connected controller's mapping from the user's rekordbox install (MidiMappings/<model>.midi.csv).
  ipcMain.handle('controller:rbMapping', async (_e, deviceName) => {
    const roots = [process.env.ProgramFiles, process.env['ProgramFiles(x86)']].filter(Boolean).map((p) => join(p, 'rekordbox'));
    for (const root of roots) {
      let versions = [];
      try { versions = (await readdir(root)).sort().reverse(); } catch { continue; }
      for (const v of versions) {
        const dir = join(root, v, 'MidiMappings');
        let files = [];
        try { files = await readdir(dir); } catch { continue; }
        const norm = (s) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
        const hit = files.find((f) => f.endsWith('.midi.csv') && norm(deviceName).startsWith(norm(f.replace('.midi.csv', ''))));
        if (hit) return { file: join(dir, hit), text: await readFile(join(dir, hit), 'utf8') };
      }
    }
    return null;
  });

  ipcMain.handle('library:load', () => store.load());
  ipcMain.handle('library:save', (_e, data) => store.save(data));
  ipcMain.handle('library:saveChanges', (_e, changes) => store.saveChanges(changes));
  ipcMain.handle('analysis:get', (_e, id) => store.getAnalysis(id));
  ipcMain.handle('analysis:put', (_e, id, data) => store.putAnalysis(id, data));
  // the clock of the other DJ software against the sound of each file (shared/mp3-lead.js)
  ipcMain.handle('tracks:leads', (_e, paths) => leadsOf(paths));
  ipcMain.handle('tracks:clocks', async (_e, tracks) => { await store.keepCopy('before-grid-shift'); return clocksOf(tracks, (id) => store.getAnalysis(id)); });
  // Whose grid does each track have (shared/analyse-again.js)? Only what the answer needs is kept of each analysis.
  ipcMain.handle('tracks:owners', async (_e, tracks) => {
    const out = new Array(tracks.length); let next = 0; // a few files at a time: a whole collection takes seconds one by one
    await Promise.all(Array.from({ length: 12 }, async () => {
      while (next < tracks.length) { const i = next++; const t = tracks[i]; out[i] = { id: t.id, owner: gridOwner(t, t.beatgrid && !t.gridLocked ? await store.getAnalysis(t.id).catch(() => null) : null) }; }
    }));
    return out;
  });
  ipcMain.handle('library:keepCopy', (_e, name) => { if (/^[a-z0-9-]{1,40}$/.test(String(name))) return store.keepCopy(name); throw new Error('bad name'); });

  ipcMain.handle('dialog:openFolder', async () => {
    const r = await dialog.showOpenDialog(win, { properties: ['openDirectory', 'multiSelections'] });
    return r.canceled ? [] : r.filePaths;
  });
  ipcMain.handle('dialog:openFiles', async (_e, kind) => {
    const filters = kind === 'xml' ? [{ name: 'DJ library XML', extensions: ['xml'] }]
      : kind === 'rbxd' ? [{ name: 'Reboxed', extensions: ['rbxd'] }]
      : kind === 'csv' ? [{ name: 'Controller MIDI mapping', extensions: ['csv'] }]
      : [{ name: 'Audio', extensions: [...AUDIO_EXTENSIONS].map((x) => x.slice(1)) }];
    const r = await dialog.showOpenDialog(win, { properties: ['openFile', 'multiSelections'], filters });
    return r.canceled ? [] : r.filePaths;
  });
  // Track suggestion with Gemini (optional, the user's key, kept here).
  let aiClient = null;
  const ai = () => (aiClient ??= new AiClient(join(store.dir, 'ai.json'), (url, opts) => net.fetch(url, opts), {
    encrypt: (text) => (safeStorage.isEncryptionAvailable() ? safeStorage.encryptString(text).toString('base64') : null),
    decrypt: (b64) => safeStorage.decryptString(Buffer.from(b64, 'base64')),
  }));
  ipcMain.handle('ai:status', () => ai().status());
  ipcMain.handle('ai:configure', (_e, cfg) => ai().configure(cfg));
  ipcMain.handle('ai:ask', (_e, prompt) => ai().ask(prompt));
  // A pad sampler kit chosen by the user (JSON text; media:// only serves audio).
  ipcMain.handle('dialog:openKit', async () => {
    const r = await dialog.showOpenDialog(win, { properties: ['openFile'], filters: [{ name: 'Reboxed pad kit', extensions: ['json'] }] });
    if (r.canceled || !r.filePaths[0]) return null;
    if ((await stat(r.filePaths[0])).size > 4e6) throw new Error('file too large for a kit');
    return readFile(r.filePaths[0], 'utf8');
  });
  ipcMain.handle('dialog:saveFile', async (_e, defaultName, ext) => {
    const r = await dialog.showSaveDialog(win, { defaultPath: defaultName, filters: [{ name: ext.toUpperCase(), extensions: [ext] }] });
    return r.canceled ? null : r.filePath;
  });

  ipcMain.handle('scan:paths', (e, paths) => scanPaths(paths, (done, total) => e.sender.send('scan:progress', done, total), { saveArtwork }));
  ipcMain.handle('tags:read', (_e, path) => readTags(path, { saveArtwork }));
  ipcMain.handle('tags:bitrates', (_e, paths) => readBitrates(paths.map(String)));
  ipcMain.handle('fs:readText', (_e, path) => readFile(path, 'utf8'));
  ipcMain.handle('fs:exists', (_e, path) => access(path).then(() => true, () => false));
  // rekordbox import: check thousands of files at once, find moved ones by file name.
  ipcMain.handle('fs:existsMany', async (_e, paths) => {
    const out = new Array(paths.length);
    for (let i = 0; i < paths.length; i += 64) {
      const part = await Promise.all(paths.slice(i, i + 64).map((p) => access(p).then(() => true, () => false)));
      part.forEach((v, k) => { out[i + k] = v; });
    }
    return out;
  });
  ipcMain.handle('fs:findFiles', (_e, dir, names) => findFiles(dir, names));
  ipcMain.handle('fs:writeFile', (_e, path, data) => store.writeExternal(path, data));
  ipcMain.handle('shell:showItem', (_e, path) => shell.showItemInFolder(path));
  // the download window's Paste button: the copied text (a link), capped
  ipcMain.handle('clipboard:readText', () => clipboard.readText().slice(0, 4000));
  ipcMain.handle('perf:sample', () => perfSample());
  // live link for visual apps (Relighted): only while turned on (Preferences), frames only while someone listens
  ipcMain.handle('live:enable', async (_e, on) => {
    live ??= new LiveServer({ version: app.getVersion(), onClients: (n) => { if (!win.isDestroyed()) win.webContents.send('live:clients', n); } });
    if (on) return live.start();
    live.stop(); return null;
  });
  ipcMain.on('live:frame', (_e, frame) => live?.send(frame));
  ipcMain.handle('live:selftest', () => liveSelfTest());
  // Relighted (extension): where it is installed, and open it (a running Relighted comes to the front)
  ipcMain.handle('relighted:find', () => findRelighted());
  ipcMain.handle('relighted:open', async () => {
    const exe = await findRelighted();
    if (!exe) return false;
    spawn(exe, [], { detached: true, stdio: 'ignore' }).unref();
    return true;
  });
  // Remashed (extension): open it, read the mashups it exported and the sets of its older versions
  ipcMain.handle('remashed:find', () => findRemashed());
  ipcMain.handle('remashed:open', async (_e, project = null) => {
    const exe = await findRemashed();
    if (!exe) return false;
    const file = typeof project === 'string' && /\.rmshd$/i.test(project) && existsSync(project) ? [project] : [];
    spawn(exe, file, { detached: true, stdio: 'ignore' }).unref();
    return true;
  });
  ipcMain.handle('remashed:sets', () => readRemashedSets(join(storage.databaseDir, 'remashed')));
  ipcMain.handle('remashed:mashups', () => readMashups(join(storage.databaseDir, 'remashed', 'mashups')));
  // your own AI agent (MCP) instead of Gemini: a local door for the bundled MCP server
  ipcMain.on('agent:reply', (_e, { id, result, error }) => {
    const p = agentPending.get(id); if (!p) return;
    agentPending.delete(id); clearTimeout(p.timer);
    if (error) p.reject(new Error(error)); else p.resolve(result);
  });
  ipcMain.handle('mcp:info', () => mcpInfo());
  ipcMain.handle('mcp:selftest', (_e, answer) => mcpSelfTest(answer));
  agentDoor ??= new RpcServer({ file: join(appDir, 'mcp.json'), call: (method, params) => callAgentPage(win, method, params) });
  agentDoor.start().catch((err) => console.warn('agent door', err.message));
  ipcMain.handle('app:version', () => app.getVersion());
  ipcMain.handle('app:ramGB', () => totalmem() / 1024 ** 3);
  // In-app updates (GitHub releases).
  const updater = new Updater({
    version: app.getVersion(), fetch: (url, opts) => net.fetch(url, opts), tempDir: app.getPath('temp'),
    send: (ch, ...args) => { if (!win.isDestroyed()) win.webContents.send(ch, ...args); },
    quit: () => app.quit(),
  });
  ipcMain.handle('update:check', () => updater.check());
  ipcMain.handle('update:download', (_e, asset) => updater.download(asset));
  ipcMain.handle('update:install', (_e, file) => { if (smoke) return false; updater.install(file); return true; });
  ipcMain.handle('app:paths', () => ({ userData: store.dir, appDir, music: smoke ? store.dir : app.getPath('music') }));

  // Streaming WAV recorder: PCM chunks are appended in order, the header is patched on stop.
  ipcMain.handle('rec:start', (_e, name, rate) => recordings.start(name, rate));
  ipcMain.handle('rec:write', (_e, id, data) => recordings.write(id, data));
  ipcMain.handle('rec:stop', (_e, id) => recordings.end(id));
  ipcMain.on('guard:mark', (_e, mark) => recovery.note(mark));
  ipcMain.on('guard:log', (_e, text) => recovery.log(text));
  ipcMain.handle('guard:take', () => recovery.take());
}

/** The lyrics window: one at a time, its own size and place, closed with the app. */
let lyricsWin = null;
function openLyricsWindow(parent) {
  if (lyricsWin && !lyricsWin.isDestroyed()) { if (lyricsWin.isMinimized()) lyricsWin.restore(); lyricsWin.focus(); return lyricsWin; }
  lyricsWin = new BrowserWindow({
    width: 760, height: 560, minWidth: 420, minHeight: 300,
    backgroundColor: '#0b0c0f', title: 'Reboxed — Lyrics', autoHideMenuBar: true, show: false,
    ...(smoke && !shotsDir ? { opacity: 0, focusable: false, skipTaskbar: true } : {}),
    webPreferences: { preload: join(here, 'preload.cjs'), contextIsolation: true, sandbox: true, backgroundThrottling: false, offscreen: quiet },
  });
  lyricsWin.setTitle('Reboxed — Lyrics');
  lyricsWin.on('page-title-updated', (e) => e.preventDefault());
  if (!quiet) lyricsWin.once('ready-to-show', () => lyricsWin.show());
  lyricsWin.webContents.on('before-input-event', (e, input) => {
    if (input.type === 'keyDown' && input.key === 'F11') { e.preventDefault(); lyricsWin.setFullScreen(!lyricsWin.isFullScreen()); }
  });
  parent.once('closed', () => { if (lyricsWin && !lyricsWin.isDestroyed()) lyricsWin.close(); });
  lyricsWin.on('closed', () => { lyricsWin = null; });
  lyricsWin.loadURL('app://rb/renderer/lyrics.html');
  return lyricsWin;
}

/** The page dies, hangs, loses its pictures, or the computer was asleep: carry on. closing(): the window is on its way out. */
function watchPage(win, closing) {
  const fr = /^fr\b/i.test(app.getLocale());
  const send = (channel) => { if (!win.isDestroyed() && !win.webContents.isCrashed()) win.webContents.send(channel); };
  win.webContents.on('render-process-gone', async (_e, d) => {
    if (closing() || win.isDestroyed() || d.reason === 'clean-exit') return;
    recovery.log(`page: ${d.reason} (${d.exitCode})`);
    stems.cancelAll();
    const kept = await recordings.endAll();
    if (!recovery.fell(kept) && !smoke) {
      const r = await dialog.showMessageBox(win, { type: 'warning', title: 'Reboxed', noLink: true, defaultId: 0, cancelId: 0,
        message: fr ? "L'interface de Reboxed s'arrête sans cesse." : 'The interface of Reboxed keeps stopping.', buttons: fr ? ['Réessayer', 'Quitter'] : ['Try again', 'Quit'] });
      if (r.response === 1) { app.exit(1); return; }
    }
    if (!win.isDestroyed()) await win.loadURL('app://rb/renderer/index.html?back=1');
  });
  if (!smoke) {
    let asking = false;
    win.on('unresponsive', async () => {
      if (asking || closing()) return;
      asking = true;
      recovery.log('page: does not answer');
      const r = await dialog.showMessageBox(win, { type: 'warning', title: 'Reboxed', noLink: true, defaultId: 0, cancelId: 0,
        message: fr ? "L'interface de Reboxed ne répond plus." : 'The interface of Reboxed no longer answers.',
        detail: fr ? 'La relancer remet les morceaux sur les platines, là où en est la musique.' : 'Starting it again puts the tracks back on the decks, where the music is.',
        buttons: fr ? ['Attendre', "Relancer l'interface"] : ['Wait', 'Start the interface again'] });
      asking = false;
      if (r.response === 1 && !win.isDestroyed()) win.webContents.forcefullyCrashRenderer();
    });
  }
  // the graphics driver started again: the pictures kept in memory are blank, some time after
  app.on('child-process-gone', (_e, d) => {
    recovery.log(`${d.type} process: ${d.reason} (${d.exitCode})`);
    if (d.type === 'GPU') for (const ms of [300, 1500, 4000]) setTimeout(() => send('guard:display'), ms);
  });
  for (const e of ['resume', 'unlock-screen']) powerMonitor.on(e, () => send('guard:wake'));
}

async function createWindow() {
  const win = new BrowserWindow({
    width: 1600, height: 960, minWidth: 1100, minHeight: 700,
    backgroundColor: '#111315', title: 'Reboxed', autoHideMenuBar: true,
    fullscreen: !smoke && storage.cfg.startMode === 'fullscreen',
    show: false,
    // Smoke runs need real animation frames (hidden windows get almost none): show it fully transparent.
    ...(smoke ? { opacity: 0, focusable: false, skipTaskbar: true } : {}),
    webPreferences: {
      preload: join(here, 'preload.cjs'), contextIsolation: true, sandbox: true,
      autoplayPolicy: 'no-user-gesture-required', backgroundThrottling: false, offscreen: quiet,
    },
  });
  // Start maximised (full screen windowed) by default; Preferences > General: full screen or a normal window.
  win.once('ready-to-show', () => {
    if (!smoke && (storage.cfg.startMode ?? 'maximized') === 'maximized') win.maximize();
    if (!quiet) win.show();
    opened = true;
  });
  // Windows can slow a program that is not in front about 4 times after a few seconds (measured on a
  // laptop): tracks would analyse that much slower as soon as the DJ looks at another window.
  win.webContents.on('did-finish-load', () => {
    if (!quiet) try { setPriority(win.webContents.getOSProcessId(), osConstants.priority.PRIORITY_ABOVE_NORMAL); } catch { /* not allowed: normal priority */ }
  });
  // The version shows in the title bar (the page title would replace it).
  win.setTitle(`Reboxed ${app.getVersion()}`);
  win.on('page-title-updated', (e) => e.preventDefault());
  // REBOXED_CLOSE_TEST (source only, with --data-dir): change the mixer, close at once (test of the save on close)
  if (devDataDir && process.env.REBOXED_CLOSE_TEST) {
    win.webContents.once('did-finish-load', () => setTimeout(async () => {
      await win.webContents.executeJavaScript("document.querySelectorAll('.assign')[0]?.querySelectorAll('button')[2]?.click(); true").catch(() => {});
      setTimeout(() => win.close(), 150);
    }, 12000));
  }
  // REBOXED_BOOT_SHOTS (source only, with --data-dir): pictures of the first seconds (launch intro check)
  if (devDataDir && process.env.REBOXED_BOOT_SHOTS) {
    win.webContents.once('did-start-loading', () => {
      if (process.env.REBOXED_BOOT_SHOTS !== 'stats') for (const ms of [400, 1000, 1600, 2400, 4000]) {
        setTimeout(async () => writeFile(join(devDataDir, `boot-${ms}.png`), (await win.webContents.capturePage()).toPNG()).catch(() => {}), ms);
      }
      win.webContents.once('did-finish-load', () => setTimeout(async () => writeFile(join(devDataDir, 'boot-intro.json'), JSON.stringify(await win.webContents.executeJavaScript('({ intro: window.__intro ?? null,  nav: Math.round(performance.timing.domContentLoadedEventEnd - performance.timing.navigationStart) })'))).catch(() => {}), 5000));
    });
  }
  // Closing: the page first writes the session (mixer, deck tempo) and the library to disk, then
  // the window closes. Before, the app quit while the file was still being written and the last
  // session was lost. A page that does not answer within 6 s does not keep Reboxed open.
  let closeReady = false;
  let closing = false;
  win.on('close', (e) => {
    if (closeReady || smoke || win.webContents.isCrashed()) return;
    e.preventDefault();
    if (closing) return;
    closing = true;
    const finish = () => { closeReady = true; if (!win.isDestroyed()) win.close(); };
    const timer = setTimeout(finish, 6000);
    ipcMain.once('app:closeReady', () => { clearTimeout(timer); finish(); });
    win.webContents.send('app:closing');
  });
  registerIpc(win);
  watchPage(win, () => closing);
  // Full screen: F11 toggles it.
  win.webContents.on('before-input-event', (e, input) => {
    if (input.type === 'keyDown' && input.key === 'F11') { e.preventDefault(); win.setFullScreen(!win.isFullScreen()); }
  });
  const startMode = () => storage.cfg.startMode ?? 'maximized';
  ipcMain.handle('win:fullscreen', () => ({ now: win.isFullScreen(), startMode: startMode() }));
  ipcMain.handle('win:setFullscreen', async (_e, { now, startMode: mode } = {}) => {
    if (typeof now === 'boolean') win.setFullScreen(now);
    if (['maximized', 'fullscreen', 'window'].includes(mode)) { storage.cfg.startMode = mode; await storage.save(); }
    return { now: win.isFullScreen(), startMode: startMode() };
  });

  if (smoke) {
    ipcMain.handle('smoke:dir', () => store.dir);
    ipcMain.handle('smoke:priority', () => getPriority(win.webContents.getOSProcessId()));
    ipcMain.handle('smoke:dlTest', () => process.env.REBOXED_DL_TEST === '1');
    // Smoke switches that are not secrets (only REBOXED_* names).
    ipcMain.handle('smoke:env', (_e, name) => (/^REBOXED_[A-Z_]+$/.test(name) ? process.env[name] ?? null : null));
    // npm run shots: a freely licensed song for the stems shots, "path|Title|Artist" (copied into the test folder).
    ipcMain.handle('smoke:demoSong', async () => {
      const [path, title, artist] = (process.env.REBOXED_DEMO_SONG ?? '').split('|');
      if (!path) return null;
      const dest = join(store.dir, 'song', basename(path));
      await mkdir(dirname(dest), { recursive: true });
      await copyFile(path, dest);
      return { path: dest, title: title || basename(path, extname(path)), artist: artist || '' };
    });
    // Extra screenshot mid-test: <shot>-<name>.png next to the final one.
    ipcMain.handle('smoke:shot', async (_e, name) => {
      const shot = process.argv.find((a) => a.startsWith('--shot='));
      if (!shot && !shotsDir) return null;
      const safe = String(name).replace(/[^\w-]/g, '');
      const file = shotsDir ? join(shotsDir, `${safe}.png`) : shot.slice(7).replace(/\.png$/i, `-${safe}.png`);
      if (shotsDir) await mkdir(shotsDir, { recursive: true });
      await writeFile(file, (await win.webContents.capturePage()).toPNG());
      return file;
    });
    // The lyrics window in shots / smoke runs: optionally click one of its buttons (by its text), then capture it.
    ipcMain.handle('smoke:lyricsShot', async (_e, name, clickText) => {
      const lw = lyricsWin && !lyricsWin.isDestroyed() ? lyricsWin : null;
      if (!lw) return null;
      if (clickText) await lw.webContents.executeJavaScript(`[...document.querySelectorAll('button')].find((b) => b.textContent.trim() === ${JSON.stringify(String(clickText))})?.click(); true`);
      await new Promise((r) => setTimeout(r, 700));
      const safe = String(name).replace(/[^\w-]/g, '');
      const dir = shotsDir ?? tmpdir();
      await mkdir(dir, { recursive: true });
      const file = join(dir, `${safe}.png`);
      await writeFile(file, (await lw.webContents.capturePage()).toPNG());
      return file;
    });
    // CI-style check: load the UI, report renderer errors, exit with a status code.
    const errors = [];
    win.webContents.on('console-message', (event) => {
      const { level, message } = event;
      if (level === 'error' || level === 3) errors.push(message);
      console.log(`[renderer:${level}] ${message}`);
    });
    win.webContents.on('preload-error', (_e, p, err) => errors.push(`preload ${p}: ${err}`));
    ipcMain.once('smoke:ready', async (_e, report) => {
      console.log('SMOKE', JSON.stringify(report));
      const shot = process.argv.find((a) => a.startsWith('--shot='));
      if (shot) {
        const image = await win.webContents.capturePage();
        await writeFile(shot.slice(7), image.toPNG());
        console.log('SHOT', shot.slice(7));
      }
      app.exit(errors.length || !report.ok ? 1 : 0);
    });
    // With both stem models the smoke test separates FAST then HQ on the CPU: allow 10 minutes.
    setTimeout(() => { console.log('SMOKE timeout', errors); app.exit(2); }, shotsDir ? 1200000 : 600000);
  }

  await win.loadURL(`app://rb/renderer/index.html${shotsDir ? '?shots=1' : smoke ? '?smoke=1' : ''}${smoke && process.env.REBOXED_LANG === 'fr' ? '&lang=fr' : ''}`);
}

/** The database folder is on a drive that is not plugged in: retry, pick another or use the local one. */
async function resolveDatabase() {
  while (!(await storage.databaseReachable())) {
    const fr = /^fr\b/i.test(app.getLocale()); // before any window: Windows' language
    const r = await dialog.showMessageBox({
      type: 'warning', title: 'Reboxed', noLink: true,
      message: `${fr ? "Le dossier de la bibliothèque Reboxed n'est pas disponible :" : 'The Reboxed library folder is not available:'}\n${storage.databaseDir}`,
      detail: fr ? 'Branche la clé ou le disque qui le contient et choisis Réessayer, ou choisis un autre dossier.' : 'Plug in the drive that holds it and choose Retry, or choose another folder.',
      buttons: fr ? ['Réessayer', 'Choisir un autre dossier…', 'Utiliser la bibliothèque de cet ordinateur'] : ['Retry', 'Choose another folder…', 'Use the library on this computer'], defaultId: 0, cancelId: 2,
    });
    if (r.response === 1) {
      const pick = await dialog.showOpenDialog({ properties: ['openDirectory', 'createDirectory'] });
      if (!pick.canceled) { storage.cfg.database = pick.filePaths[0]; await storage.save(); }
    } else if (r.response === 2) {
      storage.cfg.database = null; await storage.save();
    }
  }
  return storage.databaseDir;
}

app.whenReady().then(async () => {
  // The smoke test never touches the user's real library (its app folder is a temporary one).
  storage = new Storage(appDir);
  await storage.load();
  store = new LibraryStore(await resolveDatabase(), { legacyDir: smoke ? null : join(app.getPath('appData'), 'rbclone') });
  // Licence: trial from the first run, then a key (the smoke test gets a fresh trial in its folder).
  // Run from the source (npm start), Reboxed asks for no licence; the smoke test still checks it.
  // The smoke test runs the beta without a beta key (its own step opens the beta key dialog).
  const license = new LicenseManager({ file: join(appDir, 'license.json'), fetch: (url, opts) => net.fetch(url, opts), instanceName: `${hostname()} (Reboxed)`,
    dev: !app.isPackaged && !smoke, ...(smoke ? { product: { ...PRODUCT, betaUrl: null } } : {}) });
  await license.load();
  if (!smoke) license.loadRemoteConfig();
  ipcMain.handle('license:status', () => license.status());
  ipcMain.handle('license:activate', (_e, key) => license.activate(key));
  ipcMain.handle('license:validate', () => license.validate());
  ipcMain.handle('license:deactivate', () => license.deactivate());
  protocol.handle('app', serveApp);
  protocol.handle('media', serveMedia);
  hardenSession(session.defaultSession);
  createWindow();
});

app.on('window-all-closed', () => app.quit());
