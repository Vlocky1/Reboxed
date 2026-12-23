// Genres shown as coloured tags: in the list, in the track information, in the menu of the tracks, and
// the window where they are renamed, coloured and deleted.
import { tx } from '../../shared/i18n.js';
import { addGenres, countGenres, genreColor, genreKey, genresOf, hasGenre, joinGenres, removeGenre, renameGenre } from '../../shared/genre-tags.js';
import { confirmDialog, h, modal, promptText, toast } from './dom.js';

export const GENRE_TYPE = 'application/x-rb-genre';
const TRACKS_TYPE = 'application/x-rb-tracks';
export const allGenres = (lib) => countGenres(lib.all(), lib.settings.genreNames ?? []);
const keepNames = (lib, change) => lib.setSetting('genreNames', genresOf(joinGenres(change(lib.settings.genreNames ?? []))));

/** Put a genre on tracks (their other genres stay). */
export function giveGenre(lib, ids, name) {
  const to = [...new Set(ids)].map((id) => lib.get(id)).filter((t) => t && !hasGenre(t, name));
  for (const t of to) lib.update(t.id, { genre: addGenres(t.genre, name) });
  toast(to.length ? tx`${name}: added to ${to.length} track(s)` : tx`${name}: already there`);
}

const colorsOf = (lib) => lib.settings.genreColors ?? {};
export function genreChip(lib, name, ...more) { return h('span.gtag', { style: { '--g': genreColor(name, colorsOf(lib)) }, title: name }, h('span', {}, name), ...more); }

function setColor(lib, name, color) { lib.setSetting('genreColors', { ...colorsOf(lib), [genreKey(name)]: color }); }

/** Field of the track information: `.value` is the text kept on the track. */
export function genreField(lib, text) {
  let list = genresOf(text);
  const names = h('datalist', { id: 'genre-names' }, allGenres(lib).map((g) => h('option', { value: g.name })));
  const input = h('input.gtag-in', { spellcheck: false, placeholder: tx('Add a genre…') }); input.setAttribute('list', 'genre-names');
  const box = h('div.gtag-field.text', { onclick: (e) => { if (e.target === box) input.focus(); } });
  const paint = () => box.replaceChildren(...list.map((g) => {
    const chip = genreChip(lib, g, h('button', { type: 'button', title: tx('Remove'), onclick: () => { list = list.filter((x) => x !== g); paint(); } }, '×'));
    const pick = h('input', { type: 'color', value: genreColor(g, colorsOf(lib)), title: tx('Colour of this genre, on every track'), onchange: () => { setColor(lib, g, pick.value); paint(); } });
    chip.prepend(pick); return chip;
  }), input, names);
  const take = () => { if (input.value.trim()) { list = genresOf(joinGenres([...list, input.value])); input.value = ''; paint(); input.focus(); } };
  input.addEventListener('keydown', (e) => {
    if ((e.key === 'Enter' || e.key === ',') && input.value.trim()) { e.preventDefault(); e.stopPropagation(); take(); }
    else if (e.key === 'Backspace' && !input.value && list.length) { list.pop(); paint(); input.focus(); }
  });
  input.addEventListener('change', take);
  Object.defineProperty(box, 'value', { get: () => joinGenres([...list, input.value]), set: (v) => { list = genresOf(v); input.value = ''; paint(); } });
  paint();
  return box;
}

/** "Genres" of the menu of the tracks: a tick puts the tag on all of them, or takes it off. */
export function genreMenu(app, ids) {
  const lib = app.library; const all = allGenres(lib); const tracks = ids.map((id) => lib.get(id)).filter(Boolean);
  const mine = all.filter((g) => tracks.some((t) => hasGenre(t, g.name))); const shown = [...mine, ...all.filter((g) => !mine.includes(g))];
  const put = (name, on) => ids.forEach((id) => { const t = lib.get(id); if (t) lib.update(id, { genre: on ? addGenres(t.genre, name) : removeGenre(t.genre, name) }); });
  return { label: tx('Genres'), submenu: [
    { label: tx('New genre…'), action: async () => { const n = await promptText(tx('New genre'), ''); if (n?.trim()) put(n, true); } },
    { label: tx('Colours and names…'), action: () => openGenres(app) }, shown.length ? '-' : null,
    ...shown.map((g) => { const on = tracks.every((t) => hasGenre(t, g.name)); return { label: g.name, dot: genreColor(g.name, colorsOf(lib)), checked: on, action: () => put(g.name, !on) }; }),
  ] };
}

/** Every genre of the collection: its colour, its name, how many tracks. */
export function openGenres(app) {
  const lib = app.library; const list = h('div.gtag-list');
  const change = (from, to) => { for (const t of [...lib.all()]) if (hasGenre(t, from)) lib.update(t.id, { genre: renameGenre(t.genre, from, to) }); if ((lib.settings.genreNames ?? []).length) keepNames(lib, (l) => l.map((x) => (genreKey(x) === genreKey(from) ? to : x))); };
  const paint = () => {
    const all = allGenres(lib);
    list.replaceChildren(...(all.length ? all.map((g) => {
      const pick = h('input', { type: 'color', value: genreColor(g.name, colorsOf(lib)), title: tx('Colour of this genre, on every track'), onchange: () => { setColor(lib, g.name, pick.value); paint(); } });
      return h('div.gtag-row', {}, pick, genreChip(lib, g.name), h('span.spacer'), h('span.dim', {}, tx`${g.n} track(s)`),
        h('button.dbtn.small', { onclick: async () => {
          const n = (await promptText(tx('Rename the genre'), g.name))?.trim(); if (!n || n === g.name) return;
          if (genreKey(n) !== genreKey(g.name) && colorsOf(lib)[genreKey(g.name)] && !colorsOf(lib)[genreKey(n)]) setColor(lib, n, colorsOf(lib)[genreKey(g.name)]);
          change(g.name, n); paint();
        }, title: tx('Give it the name of another genre to join them') }, tx('Rename')),
        h('button.dbtn.small', { onclick: async () => { if (await confirmDialog(tx('Delete the genre'), tx`Take "${g.name}" off ${g.n} track(s)? The tracks stay.`)) { change(g.name, ''); paint(); } } }, tx('Delete')));
    }) : [h('p.dim', {}, tx('No genre yet: right-click tracks, then Genres.'))]));
  };
  paint();
  return modal(tx('Genres'), list, [{ label: tx('Close'), primary: true, value: true }]);
}

/**
 * Every genre beside the tracks: drag one onto a track (or onto the selected tracks), drag tracks onto
 * one, click to see only its tracks.
 * @param {{isOn: (name: string) => boolean, toggle: (name: string) => void}} filter
 */
export function genrePane(app, filter) {
  const lib = app.library; const list = h('div.gpane-list'); let query = ''; let asked = 0;
  const paint = () => {
    asked = 0; const all = allGenres(lib); const shown = all.filter((g) => genreKey(g.name).includes(query));
    list.replaceChildren(...(shown.length ? shown.map((g) => {
      const row = h(`button.gpane-row${filter.isOn(g.name) ? '.on' : ''}`, { type: 'button', draggable: true, title: tx('Drag it onto a track, or drop tracks here. Click: only its tracks'), onclick: () => filter.toggle(g.name),
        ondragstart: (e) => { e.dataTransfer.setData(GENRE_TYPE, g.name); e.dataTransfer.effectAllowed = 'copy'; },
        ondragover: (e) => { if (e.dataTransfer.types.includes(TRACKS_TYPE)) { e.preventDefault(); row.classList.add('drop'); } },
        ondragleave: () => row.classList.remove('drop'),
        ondrop: (e) => { row.classList.remove('drop'); const ids = JSON.parse(e.dataTransfer.getData(TRACKS_TYPE) || '[]'); if (ids.length) { e.preventDefault(); giveGenre(lib, ids, g.name); } },
      }, genreChip(lib, g.name), h('span.dim', {}, String(g.n)));
      return row;
    }) : [h('p.dim', {}, all.length ? tx('No genre with this name.') : tx('No genre yet: add one with +.'))]));
  };
  const add = async () => { const n = (await promptText(tx('New genre'), query))?.trim(); if (n) { keepNames(lib, (l) => [...l, n]); paint(); } };
  const el = h('aside.genre-pane', { hidden: true },
    h('div.gpane-head', {}, h('b', {}, tx('Genres')), h('span.spacer'),
      h('button.dbtn.small', { title: tx('New genre…'), onclick: add }, '+'),
      h('button.dbtn.small', { title: tx('Colours and names…'), onclick: () => openGenres(app) }, '⋯')),
    h('input.text', { type: 'search', placeholder: tx('Find a genre…'), spellcheck: false, onkeydown: (e) => e.stopPropagation(), oninput: (e) => { query = genreKey(e.target.value); paint(); } }),
    list);
  return { el, show(on) { el.hidden = !on; if (on) paint(); }, refresh() { if (!el.hidden && !asked) asked = setTimeout(paint, 60); } };
}
