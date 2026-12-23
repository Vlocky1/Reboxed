// "Unused files" (Preferences > Library): the audio files of the music folders that are not in the
// collection. Nothing is ticked at first; the ticked ones are imported or deleted.
import { errText, locale, tx } from '../../shared/i18n.js';
import { musicFolders, unusedFiles } from '../../shared/unused-files.js';
import { mediaUrl } from '../analysis/analyzer.js';
import { confirmDialog, h, modal, toast } from './dom.js';

const size = (n) => (n >= 1e9 ? `${(n / 1e9).toLocaleString(locale, { maximumFractionDigits: 1 })} GB` : `${Math.max(1, Math.round(n / 1e6)).toLocaleString(locale)} MB`);
const nameOf = (p) => p.split(/[\\/]/).pop();
const dirOf = (p) => p.slice(0, -nameOf(p).length - 1);

/**
 * Delete files after a yes: Recycle Bin, or for good (second question) on a drive that has none.
 * @returns {Promise<string[]>} the files that are gone
 */
export async function deleteForReal(paths) {
  const r = await window.rb.deleteFiles(paths, false);
  if (r.noBin.length) {
    const yes = await modal(tx('Delete for good?'), h('p', {}, tx`${r.noBin.length} file(s) cannot go to the Recycle Bin (a USB drive has none, or the file is in use). Delete them for good? This cannot be undone.`),
      [{ label: tx('Delete for good'), value: true }, { label: tx('Cancel'), primary: true, value: false }]);
    if (yes) {
      const f = await window.rb.deleteFiles(r.noBin, true);
      r.done.push(...f.done); r.failed.push(...f.failed);
    }
  }
  if (r.failed.length) toast(tx`${r.failed.length} file(s) could not be deleted (in use, protected, or the drive is unplugged)`, 7000);
  return r.done;
}

/** Look for the unused files. folders: from musicFolders(), or one chosen by the user. */
export async function findUnused(app, folders) {
  const info = await window.rb.storage.info();
  const lists = await Promise.all(folders.map((f) => window.rb.listAudio(f.dir, f.deep)));
  // the sounds of the sampler and of the pad kits are kept in the settings, under "path"
  const kept = [];
  JSON.stringify(app.library.settings, (k, v) => { if (k === 'path' && typeof v === 'string') kept.push(v); return v; });
  const used = [...app.library.all().map((t) => t.path), ...kept, ...(app.sampler?.slots ?? []).map((s) => s.path)];
  return unusedFiles(lists.flat(), { used, skip: [info.stemsRoot, ...['stems', 'groove', 'analysis'].map((d) => `${info.databaseDir}\\${d}`)] });
}

export async function openUnusedFiles(app, { folders = null } = {}) {
  let where = folders ?? musicFolders(app.library.all().filter((t) => !t.missing).map((t) => t.path));
  let files = [];
  const picked = new Set();
  const whereEl = h('div.uf-where');
  const list = h('div.transfer-list.uf-list');
  const count = h('span.uf-count');
  const all = h('input', { type: 'checkbox', onchange: () => { files.forEach((f) => (all.checked ? picked.add(f.path) : picked.delete(f.path))); draw(); } });
  const importBtn = h('button.dbtn', { onclick: () => run(async (paths) => { await app.importPaths(paths); return paths.filter((p) => app.library.idForPath(p)); }) }, tx('Import into the collection'));
  const deleteBtn = h('button.dbtn.uf-delete', { onclick: () => run(async (paths) => {
    const bytes = files.filter((f) => picked.has(f.path)).reduce((a, f) => a + f.size, 0);
    if (!(await confirmDialog(tx('Delete the files'), tx`Delete ${paths.length} file(s) (${size(bytes)}) from the disk?`))) return [];
    return deleteForReal(paths);
  }) }, tx('Delete the files…'));
  const state = () => {
    const chosen = files.filter((f) => picked.has(f.path));
    count.textContent = chosen.length ? tx`${chosen.length} of ${files.length} selected (${size(chosen.reduce((a, f) => a + f.size, 0))})` : tx`${files.length} unused file(s), ${size(files.reduce((a, f) => a + f.size, 0))}`;
    importBtn.disabled = deleteBtn.disabled = !chosen.length;
    all.checked = !!files.length && chosen.length === files.length;
    all.indeterminate = !!chosen.length && !all.checked;
  };
  function draw() {
    list.replaceChildren(...(files.length ? files.map((f) => h('label.uf-row', { title: f.path },
      h('input', { type: 'checkbox', checked: picked.has(f.path), onchange: (e) => { if (e.target.checked) picked.add(f.path); else picked.delete(f.path); state(); } }),
      h('button.dbtn.small', { type: 'button', title: tx('Listen (headphones)'), onclick: (e) => { e.preventDefault(); app.engine.preview(mediaUrl(f.path)); } }, '▶'),
      h('div.dup-info', {}, h('div.dup-title', {}, nameOf(f.path)), h('div.dup-path', {}, dirOf(f.path))),
      h('span.dim', {}, size(f.size)))) : [h('p.dim', {}, tx('Every file of these folders is in the collection.'))]));
    state();
  }
  async function run(work) {
    const paths = files.filter((f) => picked.has(f.path)).map((f) => f.path);
    if (!paths.length) return;
    importBtn.disabled = deleteBtn.disabled = true;
    try {
      const gone = new Set(await work(paths));
      files = files.filter((f) => !gone.has(f.path));
      gone.forEach((p) => picked.delete(p));
    } catch (err) { toast(errText(err), 6000); }
    draw();
  }
  async function scan() {
    whereEl.replaceChildren(...where.map((f) => h('code.path', { title: f.dir }, f.dir)));
    picked.clear(); files = []; state();
    list.replaceChildren(h('p.dim', {}, tx('Looking through the folders…')));
    try { files = await findUnused(app, where); draw(); } catch (err) { list.replaceChildren(h('p.dim', {}, errText(err))); }
  }
  await app.checkMissing();
  const lost = app.library.all().filter((t) => t.missing).length;
  const ready = scan();
  const shown = modal(tx('Unused files'), h('div.unused', {},
    h('p', {}, tx('Audio files of your music folders that are not in the collection. Stems and sampler sounds are left out.')),
    lost ? h('p.uf-warn', {}, tx`${lost} track(s) of the collection have lost their file: it may be in this list under another name. Use "Find missing files" first (Collection menu).`) : null,
    h('div.frow', {}, whereEl, h('button.dbtn.small', { onclick: async () => { const [d] = await window.rb.openFolder(); if (d) { where = [{ dir: d, deep: true }]; scan(); } } }, tx('Another folder…'))),
    h('div.uf-bar', {}, h('label.check', {}, all, tx('Select all')), count),
    list,
    h('div.dup-actions', {}, deleteBtn, importBtn)), [{ label: tx('Close'), value: null }]);
  await ready;
  return shown;
}
