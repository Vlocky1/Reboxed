// Genres shown as coloured tags: in the list, in the track information, in the menu of the tracks, and
// the window where they are renamed, coloured and deleted.
import { tx } from '../../shared/i18n.js';
import { addGenres, countGenres, genreColor, genreKey, genresOf, hasGenre, joinGenres, removeGenre, renameGenre } from '../../shared/genre-tags.js';
import { confirmDialog, h, modal, promptText } from './dom.js';

const colorsOf = (lib) => lib.settings.genreColors ?? {};
export function genreChip(lib, name, ...more) { return h('span.gtag', { style: { '--g': genreColor(name, colorsOf(lib)) }, title: name }, h('span', {}, name), ...more); }

function setColor(lib, name, color) { lib.setSetting('genreColors', { ...colorsOf(lib), [genreKey(name)]: color }); }

/** Field of the track information: `.value` is the text kept on the track. */
export function genreField(lib, text) {
  let list = genresOf(text);
  const names = h('datalist', { id: 'genre-names' }, countGenres(lib.all()).map((g) => h('option', { value: g.name })));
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
  const lib = app.library; const all = countGenres(lib.all()); const tracks = ids.map((id) => lib.get(id)).filter(Boolean);
  const mine = all.filter((g) => tracks.some((t) => hasGenre(t, g.name))); const shown = [...mine, ...all.filter((g) => !mine.includes(g))].slice(0, 24);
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
  const change = (from, to) => { for (const t of [...lib.all()]) if (hasGenre(t, from)) lib.update(t.id, { genre: renameGenre(t.genre, from, to) }); };
  const paint = () => {
    const all = countGenres(lib.all());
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
