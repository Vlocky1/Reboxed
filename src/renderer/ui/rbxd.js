// "Reboxed export" / "Reboxed import": the whole collection in one .rbxd file (titles, cues, grids,
// analyses, covers, playlists) that also says where the music and the stems are. The other Reboxed
// finds them by itself, shows what it found, and analyses nothing again. No file is copied when it is
// already on the drive / computer.
import { errText, locale, tx } from '../../shared/i18n.js';
import { h, toast } from './dom.js';
import { baseOf, collectForRbxd, countPlaylists, dirOf, driveOf, keyOf, mapIds, onSameDrive, pathCandidates, pickExisting, RBXD_MUSIC, RBXD_STEMS, RBXD_VERSION, sameFile, topFolders, trackCandidates } from '../../shared/rbxd.js';
import { today } from '../library.js';

const num = (n) => n.toLocaleString(locale);
const size = (bytes) => (bytes >= 1e9 ? `${(bytes / 1e9).toLocaleString(locale, { maximumFractionDigits: 1 })} ${tx('GB')}` : `${Math.max(1, Math.round(bytes / 1e6))} ${tx('MB')}`);

/** A window whose content changes from step to step. */
function wizard(heading) {
  const body = h('div.dialog-body.rbxd');
  const buttons = h('div.dialog-buttons');
  const title = h('h2', {}, heading);
  const overlay = h('div.overlay', {}, h('div.dialog.rbxd-dialog', { role: 'dialog' }, title, body, buttons));
  let done; const result = new Promise((r) => { done = r; });
  let busy = false;
  const close = (v) => { overlay.remove(); done(v); };
  overlay.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !busy) close(null); e.stopPropagation(); });
  document.body.append(overlay);
  return {
    result, close, title,
    show(content, list = []) {
      busy = !list.length;
      body.replaceChildren(...content.filter(Boolean));
      buttons.replaceChildren(...list.filter(Boolean).map((b) => h(`button${b.primary ? '.primary' : ''}`, { onclick: b.run, disabled: b.disabled }, b.label)));
      buttons.querySelector('.primary')?.focus();
    },
    /** A progress line; returns a function (text, done, total). */
    progress(text) {
      const line = h('p', {}, text); const bar = h('progress', { max: 1 });
      this.show([line, bar]);
      return (t, d, n) => { line.textContent = t; if (n) bar.value = d / n; else bar.removeAttribute('value'); };
    },
  };
}

const place = (label, found, total, folders, extra = null) => h('div.rbxd-place', { class: found === total ? 'ok' : 'part' },
  h('b', {}, found === total ? '✓ ' : '', label), h('span.rbxd-count', {}, `${num(found)} / ${num(total)}`),
  folders.length ? h('ul', {}, folders.map((f) => h('li', {}, h('code.path', {}, f.dir), h('span.dim', {}, ` ${num(f.count)}`)))) : null, extra);

// ---- export --------------------------------------------------------------------------------------

/** preselect: playlist ids ticked at the start. opts.file / opts.copy: chosen beforehand (the smoke test). */
export function openRbxdExport(app, preselect = null, opts = {}) {
  const lib = app.library;
  const w = wizard(tx('Export my collection to a Reboxed file'));
  const picked = new Set(preselect ?? []);
  let all = !preselect;

  function choose() {
    const rows = [];
    const radio = (v) => h('input', { type: 'radio', name: 'rbxd-scope', checked: all === v, onchange: () => { all = v; } });
    const some = radio(false);
    const walk = (nodes, depth) => nodes.forEach((n) => {
      const pad = { style: { paddingLeft: `${depth * 14}px` } };
      if (n.type === 'folder') { rows.push(h('div.transfer-folder', pad, `▾ ${n.name}`)); walk(n.children, depth + 1); return; }
      const box = h('input', { type: 'checkbox', checked: picked.has(n.id), onchange: (e) => { if (e.target.checked) picked.add(n.id); else picked.delete(n.id); all = false; some.checked = true; } });
      rows.push(h('label.transfer-row', pad, box, h('span', {}, n.name), h('span.dim', {}, ` ${n.type === 'smart' ? lib.rowsFor(n.id).length : n.trackIds.length}`)));
    });
    walk(lib.playlists, 0);
    w.show([
      h('p', {}, tx('One .rbxd file holds everything Reboxed knows about your tracks: titles, tags, cues, grids, analyses, covers, playlists, and where the music and the stems are. The other Reboxed opens that file and analyses nothing again.')),
      h('label.transfer-row', {}, radio(true), h('b', {}, tx('The whole collection')), h('span.dim', {}, tx` ${lib.tracks.size} tracks, every playlist`)),
      h('label.transfer-row', {}, some, h('b', {}, tx('Only these playlists'))),
      h('div.transfer-list', {}, rows.length ? rows : h('p.dim', {}, tx('No playlists yet.'))),
      h('p.dim', {}, tx('Next, choose where to save the file. To take your collection to another computer, save it on the USB drive that has (or will have) the music.')),
    ], [{ label: tx('Cancel'), run: () => w.close(null) }, { label: tx('Save the .rbxd file…'), primary: true, run: pickFile }]);
  }

  async function pickFile() {
    if (!all && !picked.size) { toast(tx('Tick at least one playlist')); return; }
    const file = opts.file ?? await window.rb.saveFileDialog(`Reboxed ${today()}.rbxd`, 'rbxd');
    if (file) look(file).catch(failed);
  }

  /** Where everything is now, compared with the drive the file goes to. */
  async function look(file) {
    const say = w.progress(tx('Looking at where your music and stems are…'));
    const data = collectForRbxd(lib, all ? null : picked);
    const drive = driveOf(file);
    const there = await window.rb.existsMany(data.tracks.map((t) => t.path));
    const paths = new Map(data.tracks.map((t) => [t.id, t.path])); // track -> path written in the file
    const gone = data.tracks.filter((_, i) => !there[i]);
    let away = data.tracks.filter((t, i) => there[i] && !onSameDrive(t.path, file));
    // the same music may already be on that drive, in another folder: looked for by name and size
    const { music } = await window.rb.paths();
    let found = 0;
    if (away.length && (opts.file || driveOf(music) !== drive)) {
      say(tx`Looking for these tracks on ${drive}, so nothing is copied twice…`);
      const hits = await window.rb.findFiles(opts.file ? dirOf(file) : `${drive}\\`, [...new Set(away.map((t) => baseOf(t.path)))]);
      away = away.filter((t) => { const p = sameFile(t, hits[baseOf(t.path).toLowerCase()]); if (p) { paths.set(t.id, p); found++; } return !p; });
    }
    const stemmed = data.tracks.filter((t) => t.stems);
    const metas = await window.rb.stems.whereMany(stemmed.map((t) => ({ id: t.id, path: t.path })));
    const stems = new Map(stemmed.map((t, i) => [t.id, metas[i]]).filter(([, m]) => m));
    const stemsAway = [...stems].filter(([, m]) => !onSameDrive(m.dir, file));
    const st = { file, data, paths, stems, away, stemsAway, gone };
    if (opts.file) { await write(st, opts.copy ?? true); return; }
    const copy = h('input', { type: 'checkbox', checked: true });
    const bytes = away.reduce((a, t) => a + (t.fileSize || 0), 0);
    const onDrive = data.tracks.length - away.length - gone.length;
    const toCopy = away.length || stemsAway.length;
    const raw = data.tracks.filter((t, i) => !t.analyzed && there[i]);
    w.show([
      place(tx`Music already on ${drive}`, onDrive, data.tracks.length - gone.length, topFolders(data.tracks.map((t) => paths.get(t.id)).filter((p) => onSameDrive(p, file)), 4)),
      stems.size ? place(tx`Stems already on ${drive}`, stems.size - stemsAway.length, stems.size, topFolders([...stems.values()].map((m) => m.dir).filter((d) => onSameDrive(d, file)), 3)) : null,
      found ? h('p.dim', {}, tx`${found} of them were found in another folder of the drive.`) : null,
      raw.length ? h('div.rbi-warn', {}, h('span', {}, tx`${num(raw.length)} track(s) are not analyzed here yet: the other computer would have to do it. Analyze them first to spare it.`),
        h('button.dbtn.small', { onclick: () => { w.close(null); app.analyzeTracks(raw.map((t) => t.id)); } }, tx('Analyze'))) : null,
      toCopy ? h('label.transfer-row', {}, copy, h('span', {}, tx`Copy the rest next to the file: ${away.length} track(s) (${size(bytes)}), ${stemsAway.length} stem folder(s)`)) : h('p.rbi-ok', {}, tx('Nothing to copy: only the .rbxd file is written.')),
      driveOf(music) === drive ? h('p.dim', {}, tx('This file stays on this computer: another computer will need the music too (a copy, or the same USB drive).')) : null,
      gone.length ? h('p.dim', {}, tx`${gone.length} track(s) whose file is missing go along without music.`) : null,
    ], [{ label: tx('Back'), run: choose }, { label: tx('Export'), primary: true, run: () => write(st, copy.checked).catch(failed) }]);
  }

  async function write({ file, data, paths, stems, away, stemsAway }, copy) {
    const say = w.progress(tx('Exporting…'));
    const dir = dirOf(file); let failedCopies = 0; let copied = 0; let stemsCopied = 0;
    if (copy) {
      for (const [i, t] of away.entries()) {
        say(tx`Copying the music ${i + 1} / ${away.length}…`, i, away.length);
        try { paths.set(t.id, await window.rb.copyInto(t.path, `${dir}\\${RBXD_MUSIC}`)); copied++; } catch { failedCopies++; }
      }
      for (const [i, [id, m]] of stemsAway.entries()) {
        say(tx`Copying the stems ${i + 1} / ${stemsAway.length}…`, i, stemsAway.length);
        const t = lib.get(id); const to = `${dir}\\${RBXD_STEMS}\\${baseOf(m.dir)}`;
        try { const r = await window.rb.stems.exportTo(id, t.path, to); if (r) { stems.set(id, { dir: to, quality: r.quality }); stemsCopied++; } } catch { failedCopies++; }
      }
    }
    const tracks = data.tracks.map((t) => ({ ...t, path: paths.get(t.id) }));
    const off = window.rb.rbxd.onProgress((d, n) => say(tx`Writing the analyses ${d} / ${n}…`, d, n));
    try {
      const r = await window.rb.rbxd.write(file, { format: 'rbxd', v: RBXD_VERSION, created: new Date().toISOString(), file, all, tracks, playlists: data.playlists, histories: data.histories, tagList: data.tagList, stems: Object.fromEntries(stems) });
      const report = { file, ...r, copied, stems: stems.size, stemsCopied, failed: failedCopies };
      if (opts.file) { w.close(report); return; }
      w.title.textContent = tx('Export finished');
      w.show([h('p', {}, tx('On the other computer: Import/Export ▸ Reboxed import, then choose this file:')), h('p', {}, h('code.path', {}, file)),
        h('ul.rbi-report', {}, h('li', {}, tx`${r.tracks} tracks, ${r.analyses} with their analysis, ${r.covers} covers`), h('li', {}, tx`${countPlaylists(data.playlists)} playlist(s), ${stems.size} tracks with stems`),
          h('li', {}, tx`${copied} music file(s) copied, the others were already there`), failedCopies ? h('li', {}, tx`${failedCopies} file(s) could not be copied`) : null)],
      [{ label: tx('Show'), run: () => window.rb.showItem(file) }, { label: tx('Close'), primary: true, run: () => w.close(report) }]);
    } finally { off(); }
  }

  const failed = (err) => w.show([h('p.rbi-error', {}, tx`Export failed: ${errText(err)}`)], [{ label: tx('Back'), run: choose }, { label: tx('Close'), primary: true, run: () => w.close(null) }]);
  if (opts.file) look(opts.file).catch((err) => { w.close(null); throw err; }); else choose();
  return w.result;
}

// ---- import --------------------------------------------------------------------------------------

/** opts.file: the .rbxd (dropped on the window); opts.auto {copyTo}: no question asked (the smoke test). */
export async function openRbxdImport(app, opts = {}) {
  const lib = app.library;
  const file = opts.file ?? (await window.rb.openFiles('rbxd'))[0];
  if (!file) return null;
  const w = wizard(tx('Import a Reboxed file'));
  const fail = (err) => w.show([h('p.rbi-error', {}, tx`Import failed: ${errText(err)}`), h('p.dim', {}, tx('Your collection was not changed.'))], [{ label: tx('Close'), primary: true, run: () => w.close(null) }]);
  const say = w.progress(tx('Reading the file…'));
  let m; let music = new Map(); const stems = new Map(); let mine = []; let keep = 'file'; let base = '';

  async function locate() {
    const cand = trackCandidates(m, file, lib.all());
    music = pickExisting(cand, await window.rb.existsMany([...cand.values()].flat()));
    const dirs = new Map(Object.entries(m.stems ?? {}).filter(([, s]) => typeof s?.dir === 'string').map(([id, s]) => [id, pathCandidates(s.dir, m.file, file)]));
    for (const [id, d] of pickExisting(dirs, await window.rb.existsMany([...dirs.values()].flat()))) stems.set(id, d);
    mine = m.tracks.filter((t) => lib.get(mapIds({ tracks: [t] }, music, lib).get(t.id)));
  }

  async function searchMusic() {
    const [dir] = await window.rb.openFolder(); if (!dir) return;
    w.progress(tx`Searching ${dir}…`);
    const lost = m.tracks.filter((t) => !music.has(t.id));
    const hits = await window.rb.findFiles(dir, [...new Set(lost.map((t) => baseOf(t.path)))]);
    let n = 0;
    for (const t of lost) { const p = sameFile(t, hits[baseOf(t.path).toLowerCase()]); if (p) { music.set(t.id, p); n++; } }
    toast(tx`${n} of ${lost.length} file(s) found`); guide();
  }

  async function searchStems() {
    const [dir] = await window.rb.openFolder(); if (!dir) return;
    const lost = Object.entries(m.stems ?? {}).filter(([id]) => !stems.has(id));
    const ok = await window.rb.existsMany(lost.map(([, s]) => `${dir}\\${baseOf(s.dir)}`));
    lost.forEach(([id, s], i) => { if (ok[i]) stems.set(id, `${dir}\\${baseOf(s.dir)}`); });
    toast(tx`${ok.filter(Boolean).length} of ${lost.length} file(s) found`); guide();
  }

  /** "The music is here, the stems there." */
  function guide() {
    const total = m.tracks.length; const nStems = Object.keys(m.stems ?? {}).length;
    const outside = [...music.values()].filter((p) => driveOf(p) === driveOf(file) && driveOf(p) !== driveOf(base));
    const copy = h('input', { type: 'checkbox' });
    const radio = (v, label, hint) => h('label.rbi-opt', {}, h('input', { type: 'radio', name: 'rbxd-keep', checked: keep === v, onchange: () => { keep = v; } }), h('span', {}, label, h('small', {}, hint)));
    const made = new Date(m.created);
    w.show([
      h('p', {}, tx`${num(total)} tracks and ${countPlaylists(m.playlists)} playlist(s), exported on ${Number.isNaN(made.getTime()) ? '?' : made.toLocaleDateString(locale)}. Their analyses, cues, grids, titles and covers are in the file.`),
      place(tx('The music is here'), music.size, total, topFolders([...music.values()], 5), music.size < total ? h('div.frow', {},
        h('button.dbtn.small', { onclick: () => searchMusic().catch(fail) }, tx('Search in a folder…')), h('span.dim', {}, tx('The tracks not found are still imported, in red.'))) : null),
      nStems ? place(tx('The stems are here'), stems.size, nStems, topFolders([...stems.values()], 3), stems.size < nStems ? h('div.frow', {},
        h('button.dbtn.small', { onclick: () => searchStems().catch(fail) }, tx('Search in a folder…'))) : null) : null,
      outside.length ? h('label.transfer-row', {}, copy, h('span', {}, tx`Copy the ${outside.length} track(s) of ${driveOf(file)} to this computer, to play without that drive`)) : null,
      mine.length ? h('div', {}, h('h3', {}, tx`${mine.length} track(s) already in this collection`),
        radio('file', tx('Take the information of the file'), tx('titles, cues, grids, ratings… as on the other computer')),
        radio('mine', tx('Keep mine'), tx('only what is empty here is filled in'))) : null,
    ], [{ label: tx('Cancel'), run: () => w.close(null) }, { label: tx`Import ${num(total)} track(s)`, primary: true, run: () => bring(copy.checked ? `${base}\\Reboxed Imports` : null).catch(fail) }]);
  }

  async function bring(copyTo) {
    const step = w.progress(tx('Importing…'));
    const ids = mapIds(m, music, lib);
    if (copyTo) {
      const list = [...music].filter(([id, p]) => driveOf(p) === driveOf(file) && keyOf(lib.get(ids.get(id))?.path ?? '') !== keyOf(p));
      for (const [i, [id, p]] of list.entries()) {
        step(tx`Copying the music ${i + 1} / ${list.length}…`, i, list.length);
        try { music.set(id, await window.rb.copyInto(p, copyTo)); } catch { /* played from the drive */ }
      }
    }
    // analyses: every track, except the ones kept as they are here
    const want = Object.fromEntries([...ids].filter(([, id]) => keep === 'file' || !lib.get(id)?.analyzed));
    const off = window.rb.rbxd.onProgress((d, n) => step(tx`Bringing the analyses ${d} / ${n}…`, d, n));
    let got;
    try { got = await window.rb.rbxd.unpack(file, want); } finally { off(); }
    const report = lib.importRbxd(m, { ids, music, covers: got.covers, analysed: new Set(got.analysed), keep });
    report.stems = 0;
    const roots = new Set();
    const todo = [...stems].filter(([id]) => lib.get(ids.get(id)));
    const own = await window.rb.stems.whereMany(todo.map(([id]) => ({ id: ids.get(id), path: lib.get(ids.get(id)).path })));
    for (const [i, [id, dir]] of todo.entries()) {
      step(tx`Bringing the stems ${i + 1} / ${todo.length}…`, i, todo.length);
      const t = lib.get(ids.get(id)); let r = own[i];
      try {
        if (!r && !copyTo) { // read where they are
          const root = dirOf(dir);
          if (!roots.has(root)) { roots.add(root); await window.rb.stems.useFolder(root); }
          [r] = await window.rb.stems.whereMany([{ id: t.id, path: t.path }]);
        }
        r ??= await window.rb.stems.adopt(t.id, t.path, dir);
      } catch { /* separated again later if needed */ }
      if (r) { lib.update(t.id, { stems: r.quality === 'hq' ? 'hq' : 'fast' }, { silent: true }); report.stems++; }
    }
    await lib.saveNow();
    app.browser.refreshRows(); app.browser.renderTree();
    const fresh = [...ids.values()].filter((id) => { const t = lib.get(id); return t && !t.analyzed && !t.missing; });
    report.toAnalyse = fresh.length;
    if (opts.auto) { w.close(report); return; }
    w.title.textContent = tx('Import finished');
    w.show([h('ul.rbi-report', {},
      h('li', {}, tx`${num(report.added)} new track(s), ${num(report.updated)} updated`), h('li', {}, tx`${num(report.analyses)} analyses brought in, ${num(fresh.length)} to make`),
      h('li', {}, tx`${report.playlists} playlist(s), ${num(report.stems)} tracks with stems`), report.missing ? h('li', {}, tx`${num(report.missing)} track(s) without their file (in red): Collection ▸ Find missing files`) : null)],
    [fresh.length ? { label: tx('Analyze'), run: () => { w.close(report); app.analyzeTracks(fresh); } } : null, { label: tx('Close'), primary: true, run: () => w.close(report) }]);
  }

  (async () => {
    ({ music: base } = await window.rb.paths());
    ({ manifest: m } = await window.rb.rbxd.read(file));
    say(tx('Looking for the music and the stems on this computer…'));
    await locate();
    if (opts.auto) await bring(opts.auto.copyTo ?? null); else guide();
  })().catch(fail);
  return w.result;
}
