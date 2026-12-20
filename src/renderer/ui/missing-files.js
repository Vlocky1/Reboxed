// "Find missing files": the tracks whose file is gone (renamed folder, moved music) are looked for in
// a folder the user picks, by file name and size, and linked again: nothing of the track is lost.
import { locale, tx } from '../../shared/i18n.js';
import { baseOf, sameFile } from '../../shared/rbxd.js';
import { h, modal, toast } from './dom.js';

export async function openMissingFiles(app, opts = {}) {
  await app.checkMissing();
  const lost = app.library.all().filter((t) => t.missing);
  if (!lost.length) { toast(tx('All files found')); return 0; }
  const dir = opts.dir ?? await modal(tx('Find missing files'), (close) => h('div.transfer', {},
    h('p', {}, tx`The file of ${lost.length.toLocaleString(locale)} track(s) is no longer where it was. Choose the folder or drive where the music is now: Reboxed finds it by name and size, cues and playlists stay.`),
    h('div.transfer-list', {}, lost.slice(0, 200).map((t) => h('div', { title: t.path }, `${t.artist ? `${t.artist} — ` : ''}${t.title}`, h('span.dim', {}, `  ${t.path}`)))),
    h('button.dbtn', { onclick: async () => { const [d] = await window.rb.openFolder(); if (d) close(d); } }, tx('Search in a folder…'))),
  [{ label: tx('Close'), value: null }]);
  if (!dir) return 0;
  const status = toast(tx`Searching ${dir}…`, 600000);
  let n = 0;
  try {
    const hits = await window.rb.findFiles(dir, [...new Set(lost.map((t) => baseOf(t.path)))]);
    for (const t of lost) {
      const p = sameFile(t, hits[baseOf(t.path).toLowerCase()]);
      if (p && !app.library.idForPath(p)) { app.library.relink(t.id, p); n++; }
    }
  } finally { status.remove(); }
  app.browser.refreshRows();
  toast(tx`${n} of ${lost.length} file(s) found`, 6000);
  return n;
}
