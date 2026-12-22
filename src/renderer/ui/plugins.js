// Preferences > Plugins: hardware plugins (built-in and installed), enable/disable, install, create
// from a rekordbox controller mapping, remove. Format: docs/PLUGINS.md.
import { errText, tx } from '../../shared/i18n.js';
import { h, modal, toast, help } from './dom.js';

/** A description kept to two lines; a click (or hover) shows all of it. */
function clamped(text) {
  const el = h('div.dim.clamp', { title: text ?? '' }, text ?? '');
  el.onclick = (e) => { e.preventDefault(); el.classList.toggle('open'); };
  return el;
}

export async function pluginsSection(app) {
  const reg = app.plugins;
  const list = h('div.plugin-list');
  const connected = () => new Set([...(app.midi?.controllers?.values() ?? [])].map((d) => d.plugin?.id).filter(Boolean));

  const changed = async () => { await reg.refresh(); await app.midi?.reattach(); render(); };

  const render = () => {
    const live = connected();
    list.replaceChildren(...reg.all.map((p) => {
      const problem = reg.problem(p);
      const toggle = h('input', { type: 'checkbox', checked: reg.isEnabled(p), disabled: !!problem,
        onchange: async (e) => { reg.setEnabled(p.id, e.target.checked); await app.midi?.reattach(); render(); } });
      return h('div.plugin-card', { class: problem ? 'bad' : undefined },
        h('label.plugin-head', {}, toggle,
          h('b', {}, p.name ?? p.id), h('span.dim', {}, ` ${p.version ?? ''}`),
          p.builtin ? h('span.plugin-tag', {}, tx('built in')) : h('span.plugin-tag.user', {}, p.overrides ? tx('installed · replaces built in') : tx('installed')),
          live.has(p.id) ? h('span.plugin-tag.live', {}, tx('● connected')) : null),
        clamped(p.description),
        h('div.plugin-meta', {},
          h('span', {}, tx`MIDI port: ${(p.match ?? []).join(', ') || '—'}`),
          p.decks ? h('span', {}, `${p.decks} decks`) : null,
          p.audio?.device ? h('span', {}, tx`sound card: ${p.audio.device} (${p.audio.layout ?? 'stereo'})`) : null,
          p.author ? h('span', {}, tx`by ${p.author}`) : null),
        problem ? h('div.plugin-error', {}, `⚠ ${problem}`) : null,
        p.builtin ? null : h('button.dbtn.small', { onclick: async () => {
          const ok = await modal(tx('Remove plugin'), h('p', {}, tx`Remove ${p.name ?? p.id}?`), [{ label: tx('Remove'), value: true, primary: true }, { label: tx('Cancel'), value: false }]);
          if (!ok) return;
          await window.rb.plugins.remove(p.id); toast(`${p.name ?? p.id} removed`); await changed();
        } }, tx('Remove')));
    }));
  };

  const install = async () => {
    const [dir] = await window.rb.openFolder();
    if (!dir) return;
    try { const m = await window.rb.plugins.install(dir); toast(`${m.name ?? m.id} installed`); await changed(); }
    catch (err) { toast(tx`Install failed: ${errText(err)}`, 6000); }
  };

  const fromCsv = async () => {
    const [csv] = await window.rb.openFiles('csv');
    if (!csv) return;
    const name = h('input', { type: 'text', placeholder: tx('e.g. Pioneer DDJ-400') });
    const match = h('input', { type: 'text', placeholder: tx('part of the MIDI port name, e.g. DDJ-400') });
    const decks = h('select', {}, h('option', { value: 2 }, '2 decks'), h('option', { value: 4 }, '4 decks'));
    const ok = await modal(tx('New plugin from a controller mapping (CSV)'), h('div.form-grid', {},
      h('label', {}, 'Mapping'), h('code.path', { title: csv }, csv),
      h('label', {}, tx('Name')), name, h('label', {}, tx('MIDI port name')), match, h('label', {}, 'Decks'), decks,
      h('label', {}, ''), h('span.dim', {}, tx('Empty fields: taken from the mapping file (a .midi.csv from the MidiMappings folder of your DJ software).'))),
    [{ label: tx('Create'), value: true, primary: true }, { label: tx('Cancel'), value: false }]);
    if (!ok) return;
    try {
      const m = await window.rb.plugins.createFromCsv(csv, { name: name.value.trim() || undefined, match: match.value.trim() || undefined, decks: Number(decks.value) });
      toast(tx`Plugin ${m.name} created`); await changed();
    } catch (err) { toast(tx`Could not create the plugin: ${errText(err)}`, 6000); }
  };

  // Mods: changes a controller plugin offers for part of the hardware, turned on per controller.
  const modsBox = h('div.plugin-list.mods-list');
  const renderMods = () => {
    const live = connected();
    const withMods = reg.all.filter((p) => !reg.problem(p) && reg.modsOf(p).length);
    modsBox.replaceChildren(...(withMods.length ? withMods.map((p) => {
      const on = new Set(reg.enabledModIds(p));
      return h('div.plugin-card', {},
        h('div.plugin-head', {}, h('b', {}, p.name ?? p.id), live.has(p.id) ? h('span.plugin-tag.live', {}, tx('● connected')) : null),
        ...reg.modsOf(p).map((m) => h('label.mod-row', {},
          h('input', { type: 'checkbox', checked: on.has(m.id), onchange: (e) => { reg.setModEnabled(p, m.id, e.target.checked); toast(`${m.name ?? m.id}: ${e.target.checked ? tx('on') : tx('off')}`, 1500); renderMods(); } }),
          h('span', {}, h('b', {}, m.name ?? m.id), clamped(m.description)))));
    }) : [h('p.dim', {}, tx('No controller plugin offers mods yet.'))]));
  };

  await reg.refresh();
  render();
  renderMods();
  // Extensions: parts of Reboxed that only some DJs need, turned on here
  const padsOn = h('input', { type: 'checkbox', checked: app.padsEnabled, onchange: (e) => {
    app.setPadsEnabled(e.target.checked);
    toast(e.target.checked ? tx('PADS on: its button is in the top bar') : tx('PADS off'), 2500);
  } });
  const extensions = h('section.mp-extensions', {},
    h('h3.settings-sub', {}, tx('Extensions')),
    h('label.mod-row', {}, padsOn,
      h('span', {}, h('b', {}, 'PADS'), h('small.hint', {}, tx('64-pad sampler, instrument and light show, played with the mouse or a Launchpad X.')))),
    help(tx('Off: the PADS button is hidden and a Launchpad X is left alone. Your kits are kept.'), null, { wiki: 'wiki-sampler' }),
    h('label.mod-row', {},
      h('input', { type: 'checkbox', checked: app.plannerEnabled, onchange: (e) => {
        app.setPlannerEnabled(e.target.checked);
        toast(e.target.checked ? tx('PLANNER on: choose it in the mode list of the top bar (next to LIBRARY)') : tx('PLANNER off'), 3500);
      } }),
      h('span', {}, h('b', {}, 'PLANNER'), h('small.hint', {}, tx('Prepare your sets on a map of your tracks, with the energy curve of the set and a rating for each transition.')))),
    help(tx('Off: PLANNER leaves the mode list. Your plans are kept.'), null, { wiki: 'wiki-planner' }),
    relightedRow(app),
    h('label.mod-row', {},
      h('input', { type: 'checkbox', checked: app.remashedEnabled, onchange: (e) => {
        app.setRemashedEnabled(e.target.checked);
        toast(e.target.checked ? tx('REMASHED on: its button is in the top bar, its mashups come into the playlist Remashed') : tx('REMASHED off'), 3500);
      } }),
      h('span', {}, h('b', {}, 'REMASHED'), h('small.hint', {}, tx('Separate app: a mashup editor. The AI proposes, you rework it on a timeline, and the result comes into your collection as an MP3.')))),
    help(tx('Experimental. A mashup needs the stems of both tracks.'), tx('A mashup puts the vocals of one track over the instrumental of another. What you export in Remashed comes into your collection, in the playlist Remashed. Off: the button is hidden; what was brought in stays.')));
  // two columns side by side: Mods | Plugins, under the extensions
  return h('div', {}, extensions, h('div.mods-plugins', {},
    h('section.mp-col', {},
      h('h3.settings-sub', {}, 'Mods'),
      help(tx('A mod changes what some of a controller\'s buttons do. It applies at once.'),
        tx('Example: stem buttons on pads that had effects. The controller can stay connected while you turn a mod on or off.')),
      h('div.frow', {}, h('button.dbtn.modder-open', {
        title: tx('Choose what each pad mode key of your controller opens (also: click the controller name in the top bar)'),
        onclick: () => { document.querySelectorAll('.overlay').forEach((o) => o.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))); app.modder.show(); },
      }, tx('Open the Modder'))),
      modsBox),
    h('section.mp-col', {},
      h('h3.settings-sub', {}, 'Plugins'),
      help(tx('A plugin makes Reboxed understand a controller.'),
        tx('It describes the MIDI messages of the buttons, the LEDs and the sound card. Anyone can write one for a controller that is not supported yet: see docs/PLUGINS.md in the Reboxed repository.')),
      h('div.frow', {},
        h('button.dbtn.small', { onclick: install }, tx('Install a plugin folder…')),
        h('button.dbtn.small', { onclick: fromCsv }, tx('Create from a controller mapping (CSV)…')),
        h('button.dbtn.small', { onclick: () => window.rb.plugins.openFolder() }, tx('Open the plugins folder')),
        h('button.dbtn.small', { onclick: changed }, tx('Reload'))),
      list)));
}

/** RELIGHTED in the extensions: on / off, whether Relighted is linked, open or get it. */
function relightedRow(app) {
  const state = h('small.rl-state');
  const openBtn = h('button', { onclick: () => app.openRelighted() }, tx('Open Relighted'));
  const paint = (n = app.liveLink.listeners) => {
    const on = app.relightedEnabled;
    state.className = `rl-state ${on && n > 0 ? 'ok' : ''}`;
    state.textContent = !on ? tx('Off: Reboxed sends nothing.') : n > 0 ? tx('● Linked: Relighted gets the decks, stems and controller.') : tx('○ Waiting for Relighted (open it: it links by itself).');
    openBtn.hidden = !on;
  };
  app.onRelightedChange = (n) => { if (state.isConnected) paint(n); };
  window.rb.relighted?.find().then((exe) => { if (!exe) openBtn.textContent = tx('Get Relighted'); }).catch(() => {});
  const box = h('input', { type: 'checkbox', checked: app.relightedEnabled, onchange: (e) => {
    app.setRelightedEnabled(e.target.checked);
    toast(e.target.checked ? tx('RELIGHTED on: its button is in the top bar') : tx('RELIGHTED off'), 2500);
    paint();
  } });
  paint();
  return h('div', {},
    h('label.mod-row', {}, box,
      h('span', {}, h('b', {}, 'RELIGHTED'), h('small.hint', {}, tx('Visuals that move with your set: Relighted gets the decks, stems and controller from Reboxed, on this computer only.')))),
    h('div.rl-row', {}, state, openBtn));
}
