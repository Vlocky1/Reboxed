// Find missing covers: tracks without artwork (the whole collection, or one drive / folder such as a
// USB drive prepared by the other DJ software) are looked up on Deezer, then Apple Music (Spotify too when linked);
// you tick the covers to keep, they go into the Reboxed library (with an Undo button at the end).
import { errText, tx } from '../../shared/i18n.js';
import { missingCovers, coverFor } from '../../shared/covers.js';
import { queryFor } from '../../shared/autotag.js';
import { h, toast } from './dom.js';
import { undoAutoTag } from './autotag.js';

/** What the tool calls (the smoke test replaces it). */
export const coversApi = { names: { deezer: 'Deezer', itunes: 'Apple Music', spotify: 'Spotify' }, lookup: (q, source) => window.rb.metadata.lookup(q, source, { max: 8 }), pause: 250, spotify: () => window.rb.spotify.status().then((s) => !!(s.clientId && s.hasSecret)).catch(() => false), fromUrl: (url) => window.rb.artworkFromUrl(url) };

export function openFindCovers(app, { root = null } = {}) {
  const lib = app.library;
  return new Promise((resolve) => {
    const title = h('h2', {}, tx('Find missing covers'));
    const body = h('div.dialog-body.covers');
    const buttons = h('div.dialog-buttons');
    const overlay = h('div.overlay', {}, h('div.dialog.covers-dialog', { role: 'dialog' }, title, body, buttons));
    let stop = false;
    const close = (v) => { stop = true; overlay.remove(); resolve(v); };
    overlay.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(null); e.stopPropagation(); });

    // ---- 1. where ----
    function setup() {
      const where = h('code.path', {}, root ?? tx('The whole collection'));
      const count = h('b');
      const refresh = () => {
        where.textContent = root ?? tx('The whole collection');
        const n = missingCovers(lib.all(), root).length;
        count.textContent = tx`${n} track(s) without a cover`;
        start.disabled = !n;
      };
      const start = h('button.primary', { onclick: () => search(missingCovers(lib.all(), root)) }, tx('Search the covers'));
      body.replaceChildren(
        h('p.dim', {}, tx('Tracks that came without a cover (from your other DJ software, a USB drive, rips…) get one from Deezer, Apple Music, or Spotify when it is linked. You check each cover before it is saved.')),
        h('div.form-grid', {},
          h('label', {}, tx('Tracks')), h('div', {}, where, ' ',
            h('button.dbtn.small', { onclick: async () => { const [d] = await window.rb.openFolder(); if (d) { root = d; refresh(); } } }, tx('A drive or folder…')),
            ' ', h('button.dbtn.small', { onclick: () => { root = null; refresh(); } }, tx('Whole collection'))),
          h('label', {}, ''), h('div', {}, count)),
        h('p.dim', {}, tx('A USB drive: add its tracks first (folder button, or the Import/Export menu), then choose the drive here. The audio files are not modified.')));
      buttons.replaceChildren(h('button', { onclick: () => close(null) }, tx('Cancel')), start);
      refresh();
    }

    // ---- 2. search ----
    async function search(tracks) {
      const bar = h('progress', { max: tracks.length, value: 0 });
      const status = h('span.dim');
      body.replaceChildren(h('p', {}, status), bar);
      buttons.replaceChildren(h('button', { onclick: () => { stop = true; } }, tx('Stop')));
      const useSpotify = await coversApi.spotify();
      const found = [];
      let errors = 0;
      for (const [i, t] of tracks.entries()) {
        if (stop) break;
        status.textContent = tx`${i + 1} / ${tracks.length} · ${found.length} found · ${t.artist ? `${t.artist} - ` : ''}${t.title}`;
        bar.value = i;
        const q = queryFor(t);
        if (!q.title) continue;
        let hit = null;
        for (const source of useSpotify ? ['deezer', 'spotify', 'itunes'] : ['deezer', 'itunes']) {
          try {
            const r = await coversApi.lookup(q, source);
            hit = coverFor(r.candidates, t);
          } catch { errors++; }
          if (hit) break;
        }
        if (hit) found.push({ track: t, ...hit });
        if (coversApi.pause) await new Promise((r) => setTimeout(r, coversApi.pause));
      }
      if (!overlay.isConnected) return;
      stop = false;
      review(found, tracks.length, errors);
    }

    // ---- 3. review ----
    function review(found, total, errors) {
      const items = found.map((f) => ({ ...f, box: h('input', { type: 'checkbox', checked: true }) }));
      const count = h('span');
      const apply = h('button.primary', { onclick: () => save(items.filter((x) => x.box.checked)) }, tx('Save the covers'));
      const refresh = () => { const n = items.filter((x) => x.box.checked).length; count.textContent = tx`${n} cover(s) ticked`; apply.disabled = !n; };
      items.forEach((x) => x.box.addEventListener('change', refresh));
      title.textContent = tx`${found.length} cover(s) found for ${total} track(s)`;
      body.replaceChildren(
        h('div.frow', {}, count, h('span.dim', {}, errors ? tx` · ${errors} search(es) failed (network?)` : ''), h('span.spacer'),
          h('button.dbtn.small', { onclick: () => { const on = !items.every((x) => x.box.checked); items.forEach((x) => { x.box.checked = on; }); refresh(); } }, tx('All / none'))),
        h('div.cv-grid', {}, items.length ? items.map((x) => h('label.cv-item', { title: x.album }, x.box,
          h('img', { src: x.thumb, alt: '', loading: 'lazy' }),
          h('b', {}, x.track.title), h('span.dim', {}, x.track.artist ?? ''))) : h('p.dim', {}, tx('No cover found. Auto-tag (right click on the tracks) can fix titles and artists first, then try again.'))));
      buttons.replaceChildren(h('button', { onclick: () => setup() }, tx('Back')), h('button', { onclick: () => close(null) }, tx('Cancel')), apply);
      refresh();
    }

    // ---- 4. save ----
    async function save(chosen) {
      const bar = h('progress', { max: chosen.length, value: 0 });
      body.replaceChildren(h('p', {}, tx('Saving the covers…')), bar);
      buttons.replaceChildren();
      const undo = [];
      let failed = 0;
      for (const [i, x] of chosen.entries()) {
        bar.value = i;
        const t = lib.get(x.track.id);
        if (!t) continue;
        try {
          const artwork = await coversApi.fromUrl(x.url);
          undo.push({ id: t.id, before: { artwork: t.artwork ?? '' } });
          lib.update(t.id, { artwork });
          app.onTrackEdited?.(t.id);
        } catch (err) { failed++; console.warn('cover', errText(err)); }
      }
      app.lastAutoTag = undo;
      title.textContent = tx('Covers saved');
      body.replaceChildren(h('p', {}, tx`${undo.length} cover(s) saved${failed ? tx`, ${failed} could not be downloaded` : ''}.`),
        h('p.dim', {}, tx('They are in your Reboxed library (and its exports); the audio files are not modified.')));
      buttons.replaceChildren(
        h('button', { onclick: () => { undoAutoTag(app); close({ undone: true }); } }, tx('Undo')),
        h('button.primary', { onclick: () => close({ saved: undo.length }) }, tx('Close')));
      if (undo.length) toast(tx`${undo.length} cover(s) added`);
    }

    document.body.append(overlay);
    setup();
  });
}
