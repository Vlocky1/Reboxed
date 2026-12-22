// Analyse the collection again with the new engine: what it will do, and what it leaves alone, before
// it starts. The numbers come while the window is open (each track's analysis is read).
import { h, modal, put } from './dom.js';
import { tx } from '../../shared/i18n.js';
import { BPM_RANGES } from '../analysis/analyzer.js';
import { toAnalyse } from '../../shared/analyse-again.js';

/** The select of the BPM range (Preferences, and this window). */
export function rangeSelect(app) {
  const now = app.library.settings.bpmRange;
  return h('select', { onchange: (e) => app.applySetting('bpmRange', e.target.value ? e.target.value.split('-').map(Number) : null) },
    h('option', { value: '', selected: !now }, tx('Automatic')),
    BPM_RANGES.map(([a, b]) => h('option', { value: `${a}-${b}`, selected: now?.[0] === a && now?.[1] === b }, `${a} - ${b}`)));
}

/** @param {object} app @param {string[]|null} [ids] these tracks only (default: the collection) */
export async function askAnalysis(app, ids = null) {
  const lib = app.library;
  const tracks = (ids ? ids.map((id) => lib.get(id)).filter(Boolean) : lib.all());
  const todo = h('b', {}, '…'); const kept = h('span', {}, '…'); const theirs = h('span'); const away = tracks.filter((t) => t.missing).length;
  const box = h('input', { type: 'checkbox' }); const line = h('label.check', { hidden: true }, box, theirs);
  let list = null; let open = true;
  const show = () => {
    if (!list) return;
    const n = (k) => list.filter((t) => t.owner === k).length;
    put(todo, tx`${toAnalyse(list, { imported: box.checked }).length} track(s)`);
    line.hidden = !n('imported'); put(theirs, tx`Also the ${n('imported')} imported grid(s)`);
    put(kept, [[n('locked') + n('moved'), (k) => tx`${k} grid(s) locked or moved by you`], [n('new'), (k) => tx`${k} already done`], [away, (k) => tx`${k} file(s) not found`]]
      .filter(([k]) => k).map(([k, f]) => f(k)).join(' · ') || tx('nothing'));
  };
  box.onchange = show;
  app.gridOwners(tracks.filter((t) => !t.missing)).then((l) => { if (open) { list = l; show(); } }).catch((err) => { put(todo, String(err.message ?? err)); });
  const go = await modal(tx('Analyze again'), h('div.stem-ask', {},
    h('p', {}, tx('The analysis engine is new: tempo, place of the beat, bar 1.1 and phrases. Each track keeps its grid until the new one is ready; your cue points do not move.')),
    h('div.form-grid', {},
      h('label', {}, tx('To do')), h('div', {}, todo, line),
      h('label', {}, tx('Left alone')), kept,
      h('label', {}, tx('BPM range')), h('div', {}, rangeSelect(app), h('small', {}, tx('Automatic finds the tempo as it is heard: 90 for rap, 200 for uptempo.'))))),
  [{ label: tx('Start'), primary: true, value: true }, { label: tx('Cancel'), value: null }]);
  open = false;
  if (!go) return;
  const imported = box.checked;
  list ??= await app.gridOwners(tracks.filter((t) => !t.missing));
  app.analyzeAgain(toAnalyse(list, { imported }), { run: ids ? null : { imported } });
}
