// Track information ▸ "Search info": find the track on Deezer (no account needed) or Spotify (set
// up in Preferences), as the user chooses; show what was found next to each field, and copy only the
// ticked values into the form (Genre is ticked by default). Nothing is saved until the Track
// information dialog is saved.
import { errText, tx } from '../../shared/i18n.js';
import { h, fmtTime } from './dom.js';

const FIELDS = [
  ['title', tx('Title')], ['mixName', tx('Mix name')], ['artist', tx('Artist')], ['album', 'Album'], ['albumArtist', tx('Album artist')],
  ['genre', 'Genre'], ['year', tx('Year')], ['trackNumber', tx('Track number')], ['discNumber', tx('Disc number')], ['label', 'Label'],
  ['artwork', tx('Artwork')],
];
const DEFAULT_ON = new Set(['genre']);
const SOURCE = { spotify: 'Spotify', deezer: 'Deezer', itunes: 'Apple Music' };
/** Online search (replaced by the smoke test, which runs offline). */
export const lookupApi = { lookup: (q, source) => window.rb.metadata.lookup(q, source) };

/** The service chosen last time (per computer). */
function savedSource() { try { const v = localStorage.getItem('reboxed.lookupSource'); return SOURCE[v] ? v : 'deezer'; } catch { return 'deezer'; } }
function saveSource(v) { try { localStorage.setItem('reboxed.lookupSource', v); } catch { /* private storage */ } }

/** Results with the closest duration first (within 3 s), keeping the services' order otherwise. */
export function orderByDuration(list, duration) {
  if (!duration) return list;
  const near = (c) => (c.duration && Math.abs(c.duration - duration) <= 3 ? 0 : 1);
  return list.map((c, i) => [c, i]).sort((a, b) => near(a[0]) - near(b[0]) || a[1] - b[1]).map(([c]) => c);
}

/**
 * @param {object} t the track
 * @param {Record<string, HTMLInputElement>} inputs Track information fields
 * @param {{artwork: string|null}} pending receives the chosen artwork URL (applied on save)
 */
export function lookupPanel(t, inputs, pending) {
  const panel = h('div.ti-spotify', { hidden: true });
  const query = h('input.text', { value: [t.artist, t.title].filter(Boolean).join(' - '), spellcheck: false });
  const status = h('span.dim');
  const pick = h('select', { hidden: true });
  const table = h('div.ti-sp-table');
  const applyBtn = h('button.dbtn.dlc-primary', { hidden: true }, tx('Use the ticked values'));
  let results = [];
  let checks = new Map();
  let source = savedSource();
  const srcBtns = Object.entries(SOURCE).map(([id, label]) => h(`button.seg-btn${id === source ? '.on' : ''}`, {
    type: 'button', dataset: { source: id },
    title: id === 'itunes' ? tx('Apple Music: no account needed; covers, albums and broad genres') : id === 'deezer' ? tx('Deezer: no account needed; has genres and labels') : tx('Spotify: needs your Client ID / Secret (Preferences > Accounts); genres come from the same track on Deezer'),
    onclick: () => { source = id; saveSource(id); srcBtns.forEach((b) => b.classList.toggle('on', b.dataset.source === id)); search(); },
  }, label));

  const current = (k) => (k === 'artwork' ? (pending.artwork ? tx('new cover') : t.artwork ? tx('current cover') : '') : String(inputs[k]?.value ?? ''));

  const showCandidate = () => {
    const c = results[Number(pick.value) || 0];
    const src = SOURCE[c.source] ?? c.source;
    checks = new Map();
    const rows = FIELDS.map(([k, label]) => {
      let found = k === 'artwork' ? c.artworkUrl : c[k];
      if (found === 0) found = '';
      const same = k !== 'artwork' && String(found ?? '').toLowerCase() === current(k).toLowerCase();
      const box = h('input', { type: 'checkbox', checked: DEFAULT_ON.has(k) && !!found && !same, disabled: !found || same });
      let value = () => found;
      let cell;
      if (k === 'artwork') cell = found ? h('img.ti-sp-cover', { src: c.thumbUrl || found, alt: '' }) : h('span.dim', {}, '—');
      else if (k === 'genre' && c.genres.length > 1) {
        // Every genre found: tick those that go on the track.
        const on = new Set([c.genre]);
        value = () => c.genres.filter((g) => on.has(g)).join(', ');
        cell = h('span.chips', {}, c.genres.map((g) => { const b = h(`button.chip${on.has(g) ? '.on' : ''}`, { type: 'button', onclick: (e) => { e.preventDefault(); if (!on.delete(g)) on.add(g); b.classList.toggle('on', on.has(g)); box.disabled = false; box.checked = on.size > 0; } }, g); return b; }));
      } else cell = found ? h('span', { title: String(found) }, String(found)) : h('span.dim', {}, k === 'genre' ? tx('no genre found') : '—');
      if (k === 'genre' && c.completedFrom === 'deezer' && found) cell = h('span', {}, cell, h('small.dim', {}, ' (Deezer)'));
      checks.set(k, { box, value });
      return h('label.ti-sp-row', { class: same ? 'same' : undefined },
        box, h('span.ti-sp-k', {}, label),
        h('span.ti-sp-cur', { title: current(k) }, current(k) || h('span.dim', {}, tx('(empty)'))),
        h('span.ti-sp-arrow', {}, same ? '=' : '→'), h('span.ti-sp-new', {}, cell));
    });
    table.replaceChildren(...[h('div.ti-sp-head', {}, h('span'), h('span', {}, tx('Field')), h('span', {}, tx('Now')), h('span'), h('span', {}, tx`Found on ${src}`)), ...rows,
      h('div.ti-sp-foot', {},
        c.url ? h('a', { href: '#', onclick: (e) => { e.preventDefault(); window.rb.openExternal(c.url); } }, tx`Open on ${src}`) : null,
        c.duration ? h('span.dim', {}, tx`${c.url ? ' · ' : ''}Length ${fmtTime(c.duration)}${t.duration ? tx` (this file: ${fmtTime(t.duration)})` : ''}`) : null)].filter(Boolean));
    applyBtn.hidden = false;
  };

  let searchSeq = 0;
  const search = async () => {
    const seq = ++searchSeq; // a slower, older search must not replace the newer one
    panel.hidden = false;
    status.textContent = tx`Searching ${SOURCE[source]}…`;
    table.replaceChildren(); pick.hidden = true; applyBtn.hidden = true;
    let r;
    try {
      const q = query.value.trim();
      const same = q === [t.artist, t.title].filter(Boolean).join(' - ');
      r = await lookupApi.lookup(same ? { title: inputs.title.value || t.title, artist: inputs.artist.value || t.artist } : { query: q }, source);
    } catch (err) {
      if (seq !== searchSeq) return;
      status.textContent = `✗ ${SOURCE[source]}: ${errText(err)}`;
      return;
    }
    if (seq !== searchSeq) return;
    results = orderByDuration(r.candidates, t.duration);
    const where = r.sources.join(' + ');
    const problems = r.errors.length ? ` (${r.errors.join('; ')})` : '';
    if (!results.length) { status.textContent = tx`Nothing found on ${where}${problems}. Change the search words and try again.`; return; }
    status.textContent = tx`${results.length} result(s) on ${where}${problems}${results.length > 1 ? tx(' — choose the right one:') : ':'}`;
    pick.replaceChildren(...results.map((c, i) => h('option', { value: i },
      `[${SOURCE[c.source] ?? c.source}] ${c.artist} — ${c.title}${c.mixName ? ` (${c.mixName})` : ''} · ${c.album}${c.year ? `, ${c.year}` : ''}${c.genre ? ` · ${c.genre}` : ''}${c.duration ? ` · ${fmtTime(c.duration)}` : ''}`)));
    pick.hidden = results.length < 2;
    showCandidate();
  };
  pick.onchange = showCandidate;
  query.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); search(); } });

  applyBtn.onclick = () => {
    let n = 0;
    for (const [k, { box, value }] of checks) {
      if (!box.checked) continue;
      if (k === 'artwork') { pending.artwork = value(); n++; continue; }
      const input = inputs[k];
      if (!input) continue;
      input.value = String(value());
      input.classList.add('ti-changed');
      n++;
    }
    status.textContent = n ? tx`✓ ${n} field(s) filled in — press Save to keep them.` : tx('Nothing ticked.');
    if (n) showCandidate();
  };

  const open = h('button.dbtn.small.ti-sp-open', { type: 'button', onclick: search, title: tx('Find genre, album, year, label, cover… on Deezer, Spotify or Apple Music') }, tx('Search info online'));
  panel.append(
    h('div.dlc-bar', {}, h('div.seg.ti-sp-source', {}, srcBtns), query, h('button.dbtn', { type: 'button', onclick: search }, tx('Search')), h('button.dbtn.small', { type: 'button', onclick: () => { panel.hidden = true; } }, tx('Close'))),
    h('div.ti-sp-status', {}, status, ' ', pick), table, applyBtn);
  return { button: open, panel };
}
