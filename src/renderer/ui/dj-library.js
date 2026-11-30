// "Write into my other DJ software's library" (experimental): adds tracks, cues and playlists straight
// into that software's own library on this computer. A warning and an "I understand" box every time;
// the main process puts a full copy of that library aside before each send (restorable here).
import { errText, locale, tx } from '../../shared/i18n.js';
import { h, modal, toast } from './dom.js';

const FIELDS = ['id', 'path', 'title', 'artist', 'album', 'genre', 'label', 'remixer', 'composer', 'originalArtist', 'mixName', 'key', 'bpm', 'duration',
  'trackNumber', 'discNumber', 'bitrate', 'sampleRate', 'comments', 'rating', 'year', 'color', 'dateAdded', 'cues', 'beatgrid'];
const plain = (t) => Object.fromEntries(FIELDS.map((k) => [k, k === 'cues' ? (t.cues ?? []).map((c) => ({ ...c })) : k === 'beatgrid' && t.beatgrid ? JSON.parse(JSON.stringify(t.beatgrid)) : t[k]]).filter(([, v]) => v !== undefined));

/** Playlists ticked (or all) -> plain tree with track ids; intelligent playlists take their current tracks. */
function tree(lib, nodes, keep) {
  const out = [];
  for (const n of nodes) {
    if (n.type === 'folder') { const children = tree(lib, n.children, keep); if (children.length) out.push({ type: 'folder', name: n.name, children }); }
    else if (keep(n.id)) out.push({ type: 'playlist', name: n.name, trackIds: n.type === 'smart' ? lib.rowsFor(n.id).map((r) => r.track.id) : [...n.trackIds] });
  }
  return out;
}

const when = (name) => {
  const d = new Date(name.replace(/T(\d\d)-(\d\d)-(\d\d)-(\d+)Z$/, 'T$1:$2:$3.$4Z'));
  return Number.isNaN(d.getTime()) ? name : d.toLocaleString(locale);
};

export async function openDjLibrary(app) {
  const lib = app.library;
  let st;
  try { st = await window.rb.djlib.status(); } catch (err) { toast(errText(err), 6000); return; }
  const picked = new Set();
  const scope = { value: 'some' };
  const radio = (v) => h('input', { type: 'radio', name: 'djlib-scope', checked: scope.value === v, onchange: () => { scope.value = v; } });
  const radios = { all: radio('all'), some: radio('some') };
  const rows = [];
  const walk = (nodes, depth) => nodes.forEach((n) => {
    if (n.type === 'folder') { rows.push(h('div.transfer-folder', { style: { paddingLeft: `${depth * 14}px` } }, `▾ ${n.name}`)); walk(n.children, depth + 1); return; }
    const box = h('input', { type: 'checkbox', onchange: (e) => { if (e.target.checked) picked.add(n.id); else picked.delete(n.id); scope.value = 'some'; radios.some.checked = true; } });
    const count = n.type === 'smart' ? lib.rowsFor(n.id).length : n.trackIds.length;
    rows.push(h('label.transfer-row', { style: { paddingLeft: `${depth * 14}px` } }, box, h('span', {}, n.name), h('span.dim', {}, ` ${count}`)));
  });
  walk(lib.playlists, 0);
  const understood = h('input', { type: 'checkbox' });
  const state = !st.found ? h('p.rbi-error', {}, tx("Your other DJ software's library was not found on this computer."))
    : st.running ? h('p.rbi-error', {}, tx('Your other DJ software is open: close it, then open this window again.'))
      : h('p.dim', {}, tx`Library found: ${st.dir}`);
  const restoreBox = h('div');
  const showBackups = (list) => restoreBox.replaceChildren(...(list.length ? [
    h('h4', {}, tx('Copies put aside')),
    h('p.dim', {}, tx('A full copy of that library is made before each send. Restoring one undoes every send made after it.')),
    ...list.map((name) => h('div.frow', {}, h('span', {}, when(name)), h('button.dbtn.small', { onclick: async () => {
      if (!(await modal(tx('Restore this copy?'), h('p', {}, tx`The library of your other DJ software goes back to how it was on ${when(name)}. Anything done in it since is lost.`)))) return;
      try { showBackups(await window.rb.djlib.restore(name)); toast(tx('Copy restored')); } catch (err) { toast(errText(err), 8000); }
    } }, tx('Restore')), h('button.dbtn.small.djlib-del', { title: tx('Delete this copy'), onclick: async () => {
      try { showBackups(await window.rb.djlib.deleteBackup(name)); } catch (err) { toast(errText(err), 8000); }
    } }, '✕'))),
  ] : []));
  showBackups(st.backups ?? []);

  const ok = await modal(tx("Write into my other DJ software's library"), h('div.transfer', {},
    h('div.djlib-warning', {},
      h('b', {}, tx('⚠ Experimental: read this every time.')),
      h('p', {}, tx('Reboxed writes straight into the library of your other DJ software, which does not allow it officially. An update of that software can make this fail, and in the worst case its library could be damaged.')),
      h('p', {}, tx('A full copy of that library is put aside before each send, and can be restored below. Tracks already there are never changed (Reboxed only adds its cues when they have none).'))),
    state,
    h('label.transfer-row', {}, radios.some, h('b', {}, tx('Only these playlists'))),
    h('div.transfer-list', {}, ...(rows.length ? rows : [h('p.dim', {}, tx('No playlists yet.'))])),
    h('label.transfer-row', {}, radios.all, h('b', {}, tx('The whole collection')), h('span.dim', {}, tx` ${lib.tracks.size} tracks, every playlist`)),
    h('label.transfer-row', {}, understood, h('b', {}, tx('I understand the risk, write into that library'))),
    restoreBox),
  [{ label: tx('Write'), primary: true, value: () => (understood.checked ? 'go' : 'unchecked') }, { label: tx('Cancel'), value: null }]);
  if (!ok) return;
  if (ok === 'unchecked') { toast(tx('Tick "I understand the risk" first'), 5000); return; }
  if (!st.found) { toast(tx("Your other DJ software's library was not found on this computer."), 6000); return; }
  if (st.running) { toast(tx('Your other DJ software is open: close it, then open this window again.'), 6000); return; }
  const all = scope.value === 'all';
  if (!all && !picked.size) { toast(tx('Tick at least one playlist')); return; }
  const playlists = tree(lib, lib.playlists, (id) => all || picked.has(id));
  const ids = new Set();
  const collect = (nodes) => nodes.forEach((n) => (n.type === 'folder' ? collect(n.children) : n.trackIds.forEach((id) => ids.add(id))));
  collect(playlists);
  const tracks = (all ? lib.all() : [...ids].map((id) => lib.get(id)).filter(Boolean)).map(plain);
  const status = toast(tx`Writing ${tracks.length} track(s)…`, 600000);
  try {
    const r = await window.rb.djlib.send({ tracks, playlists });
    status.remove();
    await modal(tx('Written'), h('div', {},
      h('p', {}, tx`${r.added} track(s) added, ${r.existing} already there, ${r.cues} cue(s), ${r.playlists} playlist(s) in the "Reboxed" folder.`),
      r.missing ? h('p.dim', {}, tx`${r.missing} file(s) not found or in a format it cannot read: left out.`) : null,
      h('p', {}, r.analysed ? tx`Open your other DJ software: the new tracks are in its collection, ${r.analysed} with Reboxed's analysis (beatgrid, waveform), so it does not analyse them again.` : tx('Open your other DJ software: the new tracks are in its collection. It analyses them (beatgrid, waveform) when they are loaded or with Analyze.'))),
    [{ label: tx('OK'), primary: true, value: true }]);
  } catch (err) {
    status.remove();
    toast(errText(err), 10000);
  }
}
