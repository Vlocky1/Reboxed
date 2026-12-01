// "Play in a club (USB drive)": club players and standalone units read a drive made by the other DJ
// software. Reboxed hands it the collection (written into its library, or as XML); the drive is
// exported from there. Drives exported by earlier Reboxed versions can still be put back.
import { errText, tx } from '../../shared/i18n.js';
import { h, toast, modal, help, openWiki } from './dom.js';
import { openDjLibrary } from './dj-library.js';

export async function openClubUsb(app) {
  const drives = await window.rb.cdj.drives().catch(() => []);
  const undoable = drives.filter((d) => d.backups);
  return new Promise((resolve) => {
    const close = (v) => { overlay.remove(); resolve(v); };
    const step = (n, text) => h('li', {}, h('b', {}, `${n}. `), text);
    const body = h('div.dialog-body.club-usb', {},
      h('p', {}, tx('Club players and standalone units read a USB drive made by your other DJ software. Reboxed gives it your collection, cues and playlists included; the drive is exported from there.')),
      h('ol.club-steps', {},
        step(1, tx('Send your tracks and playlists to your other DJ software (button below).')),
        step(2, tx('Open your other DJ software: they are in the "Reboxed" folder, already analysed.')),
        step(3, tx('Export the USB drive from there, as usual.'))),
      help(tx('To mix with Reboxed itself, plug in your controller: no USB drive needed.'), null, { wiki: 'wiki-cle-usb' }),
      undoable.length ? h('div.frow.club-undo', {}, h('span.dim', {}, tx`A drive exported by an earlier Reboxed can be put back as it was: ${undoable.map((d) => d.root).join(', ')}`),
        h('button.dbtn.small', { onclick: () => undoLast(undoable[0].root) }, tx('Put it back…'))) : null);
    const buttons = h('div.dialog-buttons', {},
      h('button', { onclick: () => close(null) }, tx('Close')),
      h('button', { onclick: () => { close('xml'); app.exportXml(); } }, tx('Export collection as XML…')),
      h('button.primary', { onclick: () => { close('djlib'); openDjLibrary(app); } }, tx('Write into my other DJ software…')));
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
