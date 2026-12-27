const { contextBridge, ipcRenderer, webUtils, webFrame } = require('electron');

// The bridge to the main process exists only on Reboxed's own pages (app://rb). Any other page that
// would end up in the window gets nothing (the main process also refuses its IPC calls).
const trusted = location.protocol === 'app:' && location.host === 'rb';

const api = {
  /** Interface size (Preferences > Appearance). */
  setZoom: (f) => webFrame.setZoomFactor(Math.min(1.5, Math.max(0.7, Number(f) || 1))),
  loadLibrary: () => ipcRenderer.invoke('library:load'),
  saveLibrary: (data) => ipcRenderer.invoke('library:save', data),
  saveLibraryChanges: (changes) => ipcRenderer.invoke('library:saveChanges', changes),
  onClosing: (fn) => ipcRenderer.on('app:closing', () => fn()),
  closeReady: () => ipcRenderer.send('app:closeReady'),
  getAnalysis: (id) => ipcRenderer.invoke('analysis:get', id),
  leads: (paths) => ipcRenderer.invoke('tracks:leads', paths),
  clocks: (tracks) => ipcRenderer.invoke('tracks:clocks', tracks),
  gridOwners: (tracks) => ipcRenderer.invoke('tracks:owners', tracks),
  keepCopy: (name) => ipcRenderer.invoke('library:keepCopy', name),
  putAnalysis: (id, data) => ipcRenderer.invoke('analysis:put', id, data),
  openFolder: () => ipcRenderer.invoke('dialog:openFolder'),
  openFiles: (kind) => ipcRenderer.invoke('dialog:openFiles', kind),
  openKit: () => ipcRenderer.invoke('dialog:openKit'),
  saveFileDialog: (name, ext) => ipcRenderer.invoke('dialog:saveFile', name, ext),
  scanPaths: (paths) => ipcRenderer.invoke('scan:paths', paths),
  onScanProgress: (cb) => {
    const listener = (_e, done, total) => cb(done, total);
    ipcRenderer.on('scan:progress', listener);
    return () => ipcRenderer.off('scan:progress', listener);
  },
  readTags: (path) => ipcRenderer.invoke('tags:read', path),
  readText: (path) => ipcRenderer.invoke('fs:readText', path),
  exists: (path) => ipcRenderer.invoke('fs:exists', path),
  existsMany: (paths) => ipcRenderer.invoke('fs:existsMany', paths),
  findFiles: (dir, names) => ipcRenderer.invoke('fs:findFiles', dir, names),
  writeFile: (path, data) => ipcRenderer.invoke('fs:writeFile', path, data),
  showItem: (path) => ipcRenderer.invoke('shell:showItem', path),
  readClipboard: () => ipcRenderer.invoke('clipboard:readText'),
  agent: {
    onCall: (fn) => ipcRenderer.on('agent:call', (_e, m) => fn(m)),
    reply: (r) => ipcRenderer.send('agent:reply', r),
    info: () => ipcRenderer.invoke('mcp:info'),
    selftest: (answer) => ipcRenderer.invoke('mcp:selftest', answer),
  },
  guard: {
    mark: (m) => ipcRenderer.send('guard:mark', m),
    take: () => ipcRenderer.invoke('guard:take'),
    log: (text) => ipcRenderer.send('guard:log', text),
    onWake: (fn) => ipcRenderer.on('guard:wake', () => fn()),
    onDisplayLost: (fn) => ipcRenderer.on('guard:display', () => fn()),
  },
  requests: {
    state: () => ipcRenderer.invoke('requests:state'),
    start: () => ipcRenderer.invoke('requests:start'),
    stop: () => ipcRenderer.invoke('requests:stop'),
    set: (o) => ipcRenderer.invoke('requests:set', o),
    send: (m) => ipcRenderer.invoke('requests:send', m),
    onChange: (fn) => ipcRenderer.on('requests:change', (_e, s) => fn(s)),
  },
  live: {
    enable: (on) => ipcRenderer.invoke('live:enable', !!on),
    frame: (f) => ipcRenderer.send('live:frame', f),
    onClients: (fn) => ipcRenderer.on('live:clients', (_e, n) => fn(n)),
    selftest: () => ipcRenderer.invoke('live:selftest'),
  },
  remashed: {
    find: () => ipcRenderer.invoke('remashed:find'),
    open: (project) => ipcRenderer.invoke('remashed:open', project),
    sets: () => ipcRenderer.invoke('remashed:sets'),
    mashups: () => ipcRenderer.invoke('remashed:mashups'),
  },
  relighted: {
    find: () => ipcRenderer.invoke('relighted:find'),
    open: () => ipcRenderer.invoke('relighted:open'),
  },
  perf: () => ipcRenderer.invoke('perf:sample'),
  openExternal: (url) => ipcRenderer.invoke('shell:openExternal', url),
  listAudio: (dir, deep) => ipcRenderer.invoke('fs:listAudio', dir, deep),
  readBitrates: (paths) => ipcRenderer.invoke('tags:bitrates', paths),
  readTagsMany: (paths) => ipcRenderer.invoke('tags:readMany', paths),
  copyInto: (src, dir) => ipcRenderer.invoke('fs:copyInto', src, dir),
  trash: (paths) => ipcRenderer.invoke('fs:trash', paths),
  deleteFiles: (paths, forever) => ipcRenderer.invoke('fs:deleteFiles', paths, forever),
  spotify: {
    status: () => ipcRenderer.invoke('spotify:status'),
    setCredentials: (clientId, secret) => ipcRenderer.invoke('spotify:setCredentials', clientId, secret),
    signIn: () => ipcRenderer.invoke('spotify:signIn'),
    signOut: () => ipcRenderer.invoke('spotify:signOut'),
    account: () => ipcRenderer.invoke('spotify:account'),
    myPlaylists: () => ipcRenderer.invoke('spotify:myPlaylists'),
    lookup: (q) => ipcRenderer.invoke('spotify:lookup', q),
    playlist: (url) => ipcRenderer.invoke('spotify:playlist', url),
  },
  catalog: {
    read: (url) => ipcRenderer.invoke('catalog:read', url),
    search: (platform, q) => ipcRenderer.invoke('catalog:search', platform, q),
    status: () => ipcRenderer.invoke('catalog:status'),
  },
  metadata: { lookup: (q, source, opts) => ipcRenderer.invoke('metadata:lookup', q, source, opts) },
  lyrics: {
    find: (track) => ipcRenderer.invoke('lyrics:find', track),
    list: (q) => ipcRenderer.invoke('lyrics:list', q),
    local: (path) => ipcRenderer.invoke('lyrics:local', path),
    open: () => ipcRenderer.invoke('lyrics:open'),
    window: (o) => ipcRenderer.invoke('lyrics:window', o),
  },
  whisper: {
    status: () => ipcRenderer.invoke('whisper:status'),
    install: (model) => ipcRenderer.invoke('whisper:install', model),
    transcribe: (samples, o) => ipcRenderer.invoke('whisper:transcribe', samples, o),
    cancel: () => ipcRenderer.invoke('whisper:cancel'),
    onProgress: (cb) => { const l = (_e, p) => cb(p); ipcRenderer.on('whisper:progress', l); return () => ipcRenderer.off('whisper:progress', l); },
  },
  discogs: {
    status: () => ipcRenderer.invoke('discogs:status'),
    setToken: (token) => ipcRenderer.invoke('discogs:setToken', token),
  },
  artworkFromUrl: (url) => ipcRenderer.invoke('artwork:fromUrl', url),
  artworkFromData: (data) => ipcRenderer.invoke('artwork:fromData', data),
  plugins: {
    list: () => ipcRenderer.invoke('plugins:list'),
    read: (id, file) => ipcRenderer.invoke('plugins:read', id, file),
    install: (dir) => ipcRenderer.invoke('plugins:install', dir),
    remove: (id) => ipcRenderer.invoke('plugins:remove', id),
    createFromCsv: (csv, opts) => ipcRenderer.invoke('plugins:createFromCsv', csv, opts),
    openFolder: () => ipcRenderer.invoke('plugins:openFolder'),
  },
  djlib: {
    status: () => ipcRenderer.invoke('djlib:status'),
    read: () => ipcRenderer.invoke('djlib:read'),
    icon: () => ipcRenderer.invoke('djlib:icon'),
    send: (job) => ipcRenderer.invoke('djlib:send', job),
    restore: (name) => ipcRenderer.invoke('djlib:restore', name),
    deleteBackup: (name) => ipcRenderer.invoke('djlib:deleteBackup', name),
  },
  rbxd: {
    write: (file, manifest) => ipcRenderer.invoke('rbxd:write', file, manifest),
    read: (file) => ipcRenderer.invoke('rbxd:read', file),
    unpack: (file, ids) => ipcRenderer.invoke('rbxd:unpack', file, ids),
    onProgress: (cb) => { const l = (_e, d, n) => cb(d, n); ipcRenderer.on('rbxd:progress', l); return () => ipcRenderer.off('rbxd:progress', l); },
  },
  cdj: {
    drives: () => ipcRenderer.invoke('cdj:drives'),
    export: (job) => ipcRenderer.invoke('cdj:export', job),
    backups: (root) => ipcRenderer.invoke('cdj:backups', root),
    undo: (root, dir) => ipcRenderer.invoke('cdj:undo', root, dir),
    onProgress: (cb) => { const l = (_e, p) => cb(p); ipcRenderer.on('cdj:progress', l); return () => ipcRenderer.off('cdj:progress', l); },
  },
  version: () => ipcRenderer.invoke('app:version'),
  ramGB: () => ipcRenderer.invoke('app:ramGB'),
  smokePriority: () => ipcRenderer.invoke('smoke:priority'),
  ai: {
    status: () => ipcRenderer.invoke('ai:status'),
    configure: (cfg) => ipcRenderer.invoke('ai:configure', cfg),
    ask: (prompt) => ipcRenderer.invoke('ai:ask', prompt),
  },
  license: {
    status: () => ipcRenderer.invoke('license:status'),
    activate: (key) => ipcRenderer.invoke('license:activate', key),
    validate: () => ipcRenderer.invoke('license:validate'),
    deactivate: () => ipcRenderer.invoke('license:deactivate'),
  },
  update: {
    check: () => ipcRenderer.invoke('update:check'),
    download: (asset) => ipcRenderer.invoke('update:download', asset),
    install: (file) => ipcRenderer.invoke('update:install', file),
    onProgress: (cb) => { const l = (_e, got, total) => cb(got, total); ipcRenderer.on('update:progress', l); return () => ipcRenderer.off('update:progress', l); },
  },
  fullscreen: () => ipcRenderer.invoke('win:fullscreen'),
  setFullscreen: (opts) => ipcRenderer.invoke('win:setFullscreen', opts),
  storage: {
    info: () => ipcRenderer.invoke('storage:info'),
    hasLibrary: (dir) => ipcRenderer.invoke('storage:hasLibrary', dir),
    setDatabase: (dir, mode) => ipcRenderer.invoke('storage:setDatabase', dir, mode),
    setStems: (mode, dir, move) => ipcRenderer.invoke('storage:setStems', mode, dir, move),
  },
  pathForFile: (file) => webUtils.getPathForFile(file),
  paths: () => ipcRenderer.invoke('app:paths'),
  recStart: (name, rate) => ipcRenderer.invoke('rec:start', name, rate),
  recWrite: (id, data) => ipcRenderer.invoke('rec:write', id, data),
  recStop: (id) => ipcRenderer.invoke('rec:stop', id),
  smokeReady: (report) => ipcRenderer.send('smoke:ready', report),
  smokeDir: () => ipcRenderer.invoke('smoke:dir'),
  smokeShot: (name) => ipcRenderer.invoke('smoke:shot', name),
  smokeLyricsShot: (name, clickText) => ipcRenderer.invoke('smoke:lyricsShot', name, clickText),
  smokeDlTest: () => ipcRenderer.invoke('smoke:dlTest'),
  smokeEnv: (name) => ipcRenderer.invoke('smoke:env', name),
  smokeDemoSong: () => ipcRenderer.invoke('smoke:demoSong'),
  rbMapping: (deviceName) => ipcRenderer.invoke('controller:rbMapping', deviceName),
  dl: {
    tools: (dir) => ipcRenderer.invoke('dl:tools', dir),
    search: (q, n, platform) => ipcRenderer.invoke('dl:search', q, n, platform),
    feed: (url, n) => ipcRenderer.invoke('dl:feed', url, n),
    resolve: (url) => ipcRenderer.invoke('dl:resolve', url),
    resolveList: (url) => ipcRenderer.invoke('dl:resolveList', url),
    download: (item, opts) => ipcRenderer.invoke('dl:download', item, opts),
    cancel: (key) => ipcRenderer.invoke('dl:cancel', key),
    onProgress: (cb) => {
      const listener = (_e, key, p) => cb(key, p);
      ipcRenderer.on('dl:progress', listener);
      return () => ipcRenderer.off('dl:progress', listener);
    },
    installTools: (names) => ipcRenderer.invoke('tools:install', names),
    updateYtdlp: () => ipcRenderer.invoke('tools:updateYtdlp'),
    onToolsProgress: (cb) => {
      const listener = (_e, name, received, total, phase) => cb(name, received, total, phase);
      ipcRenderer.on('tools:progress', listener);
      return () => ipcRenderer.off('tools:progress', listener);
    },
  },
  nvidia: {
    status: () => ipcRenderer.invoke('nvidia:status'),
    install: () => ipcRenderer.invoke('nvidia:install'),
    remove: () => ipcRenderer.invoke('nvidia:remove'),
    onProgress: (cb) => { const l = (_e, p) => cb(p); ipcRenderer.on('nvidia:progress', l); return () => ipcRenderer.off('nvidia:progress', l); },
  },
  stems: {
    status: () => ipcRenderer.invoke('stems:status'),
    download: (quality) => ipcRenderer.invoke('stems:download', quality),
    meta: (id, trackPath) => ipcRenderer.invoke('stems:meta', id, trackPath),
    exportTo: (id, trackPath, dest) => ipcRenderer.invoke('stems:exportTo', id, trackPath, dest),
    whereMany: (list) => ipcRenderer.invoke('stems:whereMany', list),
    useFolder: (root) => ipcRenderer.invoke('stems:useFolder', root),
    adopt: (id, trackPath, src) => ipcRenderer.invoke('stems:adopt', id, trackPath, src),
    feed: (id, length, at, left, right) => ipcRenderer.invoke('stems:feed', id, length, at, left, right),
    separate: (id, opts) => ipcRenderer.invoke('stems:separate', id, opts),
    listen: (id, wanted) => ipcRenderer.invoke('stems:listen', id, wanted),
    space: (trackPath) => ipcRenderer.invoke('stems:space', trackPath),
    hush: (on) => ipcRenderer.invoke('stems:hush', on),
    cancel: (id) => ipcRenderer.invoke('stems:cancel', id),
    remove: (id, trackPath) => ipcRenderer.invoke('stems:delete', id, trackPath),
    relocate: (id, oldPath, newPath) => ipcRenderer.invoke('stems:relocate', id, oldPath, newPath),
    removeAll: () => ipcRenderer.invoke('stems:deleteAll'),
    bench: (quality, ep, seconds) => ipcRenderer.invoke('stems:bench', quality, ep, seconds),
    convertToMp3: (tracks, kbps) => ipcRenderer.invoke('stems:convertToMp3', tracks, kbps),
    on: (channel, cb) => {
      const allowed = ['stems:progress', 'stems:download', 'stems:fallback', 'stems:block', 'stems:job', 'stems:convert'];
      if (!allowed.includes(channel)) throw new Error(`unknown channel ${channel}`);
      const listener = (_e, ...args) => cb(...args);
      ipcRenderer.on(channel, listener);
      return () => ipcRenderer.off(channel, listener);
    },
  },
};

if (trusted) contextBridge.exposeInMainWorld('rb', api);
