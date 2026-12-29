// "Play in a club (USB drive)": Reboxed writes the drive that club players and standalone units read.
// Going through the other DJ software stays possible. A drive can be put back as it was.
import { errText, tx } from '../../shared/i18n.js';
import { h, toast, modal, help, openWiki } from './dom.js';
import { openDjLibrary } from './dj-library.js';
import { openCdjExport } from './cdj-export.js';

export async function openClubUsb(app) {
  const drives = await window.rb.cdj.drives().catch(() => []);
  const undoable = drives.filter((d) => d.backups);
  return new Promise((resolve) => {
    const close = (v) => { overlay.remove(); resolve(v); };
    const step = (n, text) => h('li', {}, h('b', {}, `${n}. `), text);
    const body = h('div.dialog-body.club-usb', {},
      h('p', {}, tx('Reboxed writes a USB drive that club players and standalone units read, with your playlists and cues.')),
      h('ol.club-steps', {},
        step(1, tx('Plug in the USB drive and click the button below.')),
        step(2, tx('Choose the playlists to put on it.')),
        step(3, tx('Try it on a player before a night out: it works on standalone units, club players are not tested yet.'))),
      help(tx('To mix with Reboxed itself, plug in your controller: no USB drive needed.'), null, { wiki: 'wiki-cle-usb' }),
      undoable.length ? h('div.frow.club-undo', {}, h('span.dim', {}, tx`A drive written by Reboxed can be put back as it was: ${undoable.map((d) => d.root).join(', ')}`),
        h('button.dbtn.small', { onclick: () => undoLast(undoable[0].root) }, tx('Put it back…'))) : null);
    const buttons = h('div.dialog-buttons', {},
      h('button', { onclick: () => close(null) }, tx('Close')),
      h('button', { onclick: () => { close('djlib'); openDjLibrary(app); } }, tx('Write into my other DJ software…')),
      h('button.primary', { onclick: () => { close('drive'); openCdjExport(app); } }, tx('Write the USB drive…')));
    const overlay = h('div.overlay', { onclick: (e) => { if (e.target === overlay) close(null); } },
      h('div.dialog.club-usb-dialog', { role: 'dialog' }, h('h2', {}, tx('Play in a club (USB drive)')), body, buttons));
    overlay.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(null); e.stopPropagation(); });
    document.body.append(overlay);
  });
}

/** Puts a drive back as it was before the last export made by an earlier Reboxed version. */
async function undoLast(root) {
  const list = await window.rb.cdj.backups(root).catch(() => []);
  if (!list.length) { toast(tx('Nothing to undo on this drive')); return; }
  const b = list[0];
  const ok = await modal(tx('Undo the last export'),
    h('div', {}, h('p', {}, tx`Puts the drive back as it was before the export of ${b.name.replace(/^backup-/, '').replace(/T(\d\d)-(\d\d).*/, ' $1:$2')} (UTC).`),
      help(tx('Nothing is deleted.'), tx('Reboxed\'s database and the files it created are moved to a folder "reboxed-undone-<date>" next to the backup; the previous databases and the files it had overwritten come back.'))),
    [{ label: tx('Undo it'), primary: true, value: true }, { label: tx('Cancel'), value: null }]);
  if (!ok) return;
  try {
    const r = await window.rb.cdj.undo(root, b.dir);
    toast(tx`Drive put back: ${r.restored} file(s) restored, Reboxed's export kept aside in ${r.dir}`, 9000);
  } catch (err) { toast(tx`Undo failed: ${errText(err)}`, 8000); }
}
