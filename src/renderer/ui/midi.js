// MIDI controller support via Web MIDI: learnable mappings from note/CC/pitch-bend messages to
// app actions. Mappings persist in settings.midiMappings as {key, target, label}.
import { errText, tx } from '../../shared/i18n.js';
import { h, toast } from './dom.js';
import { BEAT_FX } from '../audio/fx.js';
import { showFxList } from './fx-list.js';
import { decodeMessage } from '../../shared/midi.js';
import { parseRekordboxMapping } from '../../shared/controllers/rbcsv.js';
import { PioneerController } from '../controller/pioneer.js';
import { LaunchpadDriver } from '../controller/launchpad.js';
import { isLpxPort } from '../../shared/launchpad.js';

/** All mappable targets: id -> {label, kind: 'button'|'abs'|'rel', run(msg)} */
export function buildTargets(app) {
  const t = new Map();
  const add = (id, label, kind, run) => t.set(id, { label, kind, run });
  const pressOnly = (fn) => (m) => { if (m.press) fn(); };
  app.engine.decks.forEach((d, i) => {
    const n = i + 1;
    add(`deck${n}.play`, tx`Deck ${n} Play/Pause`, 'button', pressOnly(() => d.playPause()));
    add(`deck${n}.cue`, `Deck ${n} Cue`, 'button', (m) => (m.press ? d.cueDown() : d.cueUp()));
    add(`deck${n}.sync`, `Deck ${n} Sync`, 'button', pressOnly(() => d.toggleSync()));
    add(`deck${n}.master`, `Deck ${n} Master`, 'button', pressOnly(() => app.engine.setMasterDeck(i)));
    add(`deck${n}.keylock`, `Deck ${n} Master Tempo`, 'button', pressOnly(() => d.toggleKeyLock()));
    add(`deck${n}.slip`, `Deck ${n} Slip`, 'button', pressOnly(() => d.toggleSlip()));
    add(`deck${n}.quantize`, `Deck ${n} Quantize`, 'button', pressOnly(() => d.toggleQuantize()));
    add(`deck${n}.reverse`, tx`Deck ${n} Reverse (hold)`, 'button', (m) => d.setReverse(!!m.press));
    for (let s = 0; s < 8; s++) {
      add(`deck${n}.hotcue${s + 1}`, `Deck ${n} Hot Cue ${String.fromCharCode(65 + s)}`, 'button', pressOnly(() => d.hotCuePress(s)));
    }
    add(`deck${n}.loop`, `Deck ${n} Auto Beat Loop`, 'button', pressOnly(() => d.beatLoop(d.beatLoopSize)));
    add(`deck${n}.reloop`, tx`Deck ${n} Reloop/Exit`, 'button', pressOnly(() => d.reloopExit()));
    add(`deck${n}.loopHalf`, tx`Deck ${n} Loop 1/2`, 'button', pressOnly(() => d.resizeLoop(0.5)));
    add(`deck${n}.loopDouble`, tx`Deck ${n} Loop x2`, 'button', pressOnly(() => d.resizeLoop(2)));
    add(`deck${n}.jumpBack`, tx`Deck ${n} Beat Jump Back`, 'button', pressOnly(() => d.beatJump(-d.beatJumpSize)));
    add(`deck${n}.jumpFwd`, tx`Deck ${n} Beat Jump Forward`, 'button', pressOnly(() => d.beatJump(d.beatJumpSize)));
    add(`deck${n}.load`, tx`Deck ${n} Load Selected Track`, 'button', pressOnly(() => { const id = app.browser.currentTrackId(); if (id) app.loadTrack(i, id); }));
    // Tempo slider: top = slower like a CDJ (value 0 -> -range).
    add(`deck${n}.tempo`, tx`Deck ${n} Tempo Slider`, 'abs', (m) => d.userTempo((m.value01 * 2 - 1) * d.tempoRange));
    add(`deck${n}.jog`, tx`Deck ${n} Jog (relative)`, 'rel', (m) => {
      if (d.playing) { d.setBend(1 + Math.max(-0.1, Math.min(0.1, m.delta * 0.01))); clearTimeout(d.jogTimer); d.jogTimer = setTimeout(() => d.setBend(1), 60); }
      else d.seek(d.position() + m.delta * 0.01);
    });
  });
  for (const [id, c] of app.mixer.controls) {
    add(id, c.label, c.button ? 'button' : 'abs', c.button ? pressOnly(() => c.apply()) : (m) => c.apply(m.value01));
  }
  const fx = app.engine.fx;
  add('fx.on', tx('Beat FX On/Off'), 'button', pressOnly(() => fx.setOn(!fx.on)));
  add('fx.depth', 'Beat FX Level/Depth', 'abs', (m) => fx.setDepth(m.value01));
  const turnFx = (dir) => {
    const ids = BEAT_FX.map((f) => f.id);
    const next = ids[(ids.indexOf(fx.effectId) + dir + ids.length) % ids.length];
    fx.setEffect(next);
    showFxList('BEAT FX', ids, next);
  };
  add('fx.next', tx('Beat FX Next Effect'), 'button', pressOnly(() => turnFx(1)));
  add('fx.prev', tx('Beat FX Previous Effect'), 'button', pressOnly(() => turnFx(-1)));
  add('browse.scroll', tx('Browser Scroll (relative)'), 'rel', (m) => app.browser.moveSelection(m.delta));
  return t;
}

/**
 * Pioneer "send me the position of every control" SysEx: F0 00 40 05 00 00 <model> 00 03 01 F7.
 * The model code differs per controller and only the controller it names answers, so the request
 * goes out for each known code (one model per entry, 12 bytes each). A plugin can give its own
 * ("statusRequest": ["F0 ..."]).
 */
const PIONEER_MODELS = ['00 02', '00 04', '03 24', '00 0e', '00 0d', '00 14', '01 00', '00 09', '01 0b', '00 0a', '00 13', '00 17',
  '03 05', '01 0c', '02 07', '01 0d', '03 0d', '02 00', '02 09', '03 08', '02 06', '02 0a', '02 0c', '02 0d', '04 0b', '00 34',
  '03 0c', '04 07', '05 08', '04 05', '04 02', '04 01', '04 04', '04 06', '04 0c', '04 08', '06 08', '04 0d'];
const hexBytes = (hex) => String(hex).trim().split(/\s+/).map((x) => parseInt(x, 16));
export function statusRequests(device, plugin = {}) {
  if (Array.isArray(plugin.statusRequest)) return plugin.statusRequest.map(hexBytes).filter((b) => b.every((x) => x >= 0 && x <= 255));
  if (!/^(DDJ|XDJ|DJM)-/i.test(device ?? '')) return [];
  return PIONEER_MODELS.map((m) => hexBytes(`F0 00 40 05 00 00 ${m} 00 03 01 F7`));
}

export class MidiController {
  constructor(app) {
    this.app = app;
    this.access = null;
    this.learnTarget = null;
    this.onLearn = null;
    this.targets = new Map();
    /** @type {Map<string, LaunchpadDriver>} input id -> Launchpad X (pad sampler) */
    this.launchpads = new Map();
  }

  get mappings() { return this.app.library.settings.midiMappings ?? []; }

  async init() {
    this.targets = buildTargets(this.app);
    /** @type {Map<string, PioneerController>} input id -> driver for a recognised controller */
    this.controllers = new Map();
    if (!navigator.requestMIDIAccess) return;
    try {
      // SysEx: the Launchpad X takes its Programmer mode and RGB colours as SysEx.
      this.access = await navigator.requestMIDIAccess({ sysex: true }).catch(() => navigator.requestMIDIAccess({ sysex: false }));
    } catch (err) {
      console.warn('MIDI unavailable', err);
      return;
    }
    // The self-test brings its own controllers: one really plugged in is left alone.
    const testing = new URLSearchParams(location.search).has('smoke');
    const bind = () => {
      for (const input of testing ? [] : this.access.inputs.values()) {
        input.onmidimessage = (e) => this.onMessage(e.data, input);
        if (input.state === 'connected') this.attach(input);
      }
      for (const [id] of this.controllers) {
        const port = this.access.inputs.get(id);
        if (!port || port.state !== 'connected') { this.controllers.delete(id); this.app.onControllerChange?.(); }
      }
      for (const [id] of this.launchpads) {
        const port = this.access.inputs.get(id);
        if (!port || port.state !== 'connected') { this.launchpads.delete(id); this.app.onPadControllerChange?.(); }
      }
    };
    window.addEventListener('beforeunload', () => { for (const lp of this.launchpads.values()) lp.close(); });
    this.rebind = bind; // the PADS extension turned on: a Launchpad already plugged in is taken
    bind();
    this.access.onstatechange = (e) => {
      bind();
      if (e.port.type === 'input') toast(`MIDI ${e.port.state === 'connected' ? 'connected' : 'disconnected'}: ${e.port.name}`);
    };
  }

  inputs() { return this.access ? [...this.access.inputs.values()].map((i) => i.name) : []; }

  /** Plugin and mapping for a device: an enabled plugin, else the mapping of the user's rekordbox install. */
  async profileFor(name) {
    const plugin = this.app.plugins?.forPort(name);
    if (plugin) {
      try { return { plugin, profile: await this.app.plugins.mapping(plugin) }; } catch (err) {
        toast(tx`Plugin ${plugin.name}: ${errText(err)}`, 6000);
      }
    }
    const found = await window.rb.rbMapping(name).catch(() => null);
    return found ? { plugin: null, profile: parseRekordboxMapping(found.text) } : null;
  }

  async attach(input) {
    if (this.controllers.has(input.id) || this.launchpads.has(input.id) || this.pending?.has(input.id)) return;
    if (isLpxPort(input.name)) {
      // the Launchpad X drives the PADS extension: nothing to do while it is off
      if (!this.app.padsEnabled) {
        if (!this.lpxNoticed) { this.lpxNoticed = true; toast(tx`${input.name}: turn on the PADS extension (Preferences > Mods / Plugins) to use it`, 7000); }
        return;
      }
      const output = [...this.access.outputs.values()].find((o) => isLpxPort(o.name) && o.state === 'connected');
      // Windows can list the same pad port twice ("LPX MIDI", "MIDIIN2 (LPX MIDI)"): one driver per output.
      const same = output && [...this.launchpads.values()].find((lp) => lp.outputId === output.id);
      if (same) { (this.lpAliases ??= new Map()).set(input.id, same); return; }
      if (!output || !this.access.sysexEnabled) { toast(tx`${input.name}: SysEx is not allowed, the pad lights stay off`, 5000); }
      const lp = this.attachLaunchpad(input.id, (bytes) => { try { output?.send(bytes); } catch { /* port closed */ } }, 'Launchpad X');
      lp.outputId = output?.id ?? null;
      return;
    }
    (this.pending ??= new Set()).add(input.id);
    try {
      const { plugin, profile } = (await this.profileFor(input.name)) ?? {};
      if (!profile?.entries?.length) return;
      const norm = (s) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
      const output = [...this.access.outputs.values()].find((o) => norm(o.name) === norm(input.name))
        ?? [...this.access.outputs.values()].find((o) => norm(o.name).startsWith(norm(profile.device)));
      this.attachDriver(input.id, profile, (bytes) => { try { output?.send(bytes); } catch { /* port closed */ } }, input.name, plugin ?? {});
    } finally {
      this.pending.delete(input.id);
    }
  }

  /** Detach and re-attach every port (after plugins were enabled, installed or removed). */
  async reattach() {
    if (!this.access) return;
    this.controllers.clear();
    this.launchpads.clear();
    this.lpAliases?.clear();
    this.app.onControllerChange?.();
    for (const input of this.access.inputs.values()) if (input.state === 'connected') await this.attach(input);
  }

  /** Also used by the smoke test with a virtual port. */
  attachDriver(id, profile, send, name = profile.device, plugin = {}) {
    // Plugin "init": hex messages sent on connection (e.g. Numark: leave the demo light show).
    for (const hex of plugin.init ?? []) {
      const bytes = String(hex).trim().split(/\s+/).map((x) => parseInt(x, 16));
      if (bytes.every((b) => b >= 0 && b <= 255) && (bytes[0] !== 0xf0 || this.access?.sysexEnabled !== false)) send(bytes);
    }
    const driver = new PioneerController(this.app, profile, send, plugin);
    this.controllers.set(id, driver);
    driver.updateLeds(true);
    // The faders and knobs as they physically are: the controller sends them all when asked, so a
    // fader pulled down is not shown up until it moves (after the lights, like the other software).
    if (this.access?.sysexEnabled !== false) {
      const ask = statusRequests(profile.device, plugin);
      if (ask.length) setTimeout(() => { if (this.controllers.get(id) === driver) { driver.statusUntil = performance.now() + 3000; for (const b of ask) send(b); } }, 150);
    }
    toast(tx`${name}: controller mapping loaded (${profile.entries.length} functions)`, 4000);
    this.app.onControllerChange?.(driver);
    return driver;
  }

  /** Launchpad X as the pad sampler's surface (also used by the smoke test with a virtual port). */
  /** PADS extension turned off: the Launchpads let go (lights off). */
  dropLaunchpads() {
    for (const lp of this.launchpads.values()) lp.close();
    this.launchpads.clear();
    this.lpAliases?.clear();
    this.app.onPadControllerChange?.();
  }

  attachLaunchpad(id, send, name = 'Launchpad X') {
    const lp = new LaunchpadDriver(this.app.padSurface, send, name);
    this.app.padSurface.startOnVisualizer?.();
    this.launchpads.set(id, lp);
    lp.frame(performance.now(), true);
    toast(tx`${name}: pad sampler ready — PADS in the top bar (Session = pads, Note = instrument, Custom = light show)`, 6000);
    this.app.onPadControllerChange?.(lp);
    return lp;
  }

  onMessage(data, input) {
    const lp = input ? this.launchpads?.get(input.id) ?? this.lpAliases?.get(input.id) : null;
    if (lp) { lp.receive(data); return; }
    const driver = input ? this.controllers.get(input.id) : null;
    if (driver && !this.learnTarget) driver.receive(data);
    const msg = decodeMessage(data);
    if (!msg) return;
    if (this.learnTarget) {
      if (msg.press === false) return; // learn on press, ignore the release
      const target = this.learnTarget;
      const mappings = this.mappings.filter((m) => m.key !== msg.key && m.target !== target);
      mappings.push({ key: msg.key, target });
      this.app.library.setSetting('midiMappings', mappings);
      this.learnTarget = null;
      this.onLearn?.(target, msg.key);
      return;
    }
    for (const m of this.mappings) {
      if (m.key !== msg.key) continue;
      try { this.targets.get(m.target)?.run(msg); } catch (err) { console.error('MIDI action failed', m.target, err); }
    }
  }

  /** Settings section: devices, mappings table, learn. */
  renderSettings() {
    const table = h('table.shortcuts');
    const status = h('span.dim');
    const targetSel = h('select', {}, [...this.targets].map(([id, t]) => h('option', { value: id }, t.label)));
    const learnBtn = h('button.dbtn.small', {}, 'LEARN');
    const render = () => {
      table.replaceChildren(h('tr', {}, h('th', {}, tx('Function')), h('th', {}, tx('MIDI message')), h('th', {}, '')),
        ...this.mappings.map((m) => h('tr', {}, h('td', {}, this.targets.get(m.target)?.label ?? m.target), h('td', {}, m.key),
          h('td', {}, h('button.icon', { title: tx('Delete'), onclick: () => {
            this.app.library.setSetting('midiMappings', this.mappings.filter((x) => x !== m)); render();
          } }, '✕')))));
    };
    learnBtn.onclick = () => {
      if (!this.access) { status.textContent = tx('Web MIDI not available'); return; }
      this.learnTarget = targetSel.value;
      learnBtn.classList.add('on');
      status.textContent = tx('Move or press a control on your MIDI device…');
    };
    this.onLearn = (target, key) => { learnBtn.classList.remove('on'); status.textContent = `${this.targets.get(target).label} ← ${key}`; render(); };
    render();
    const devices = this.inputs();
    const drivers = [...(this.controllers?.values() ?? []), ...this.launchpads.values()];
    // Live MIDI monitor: last messages and the functions they triggered.
    const monitor = h('pre.midi-monitor', {}, '—');
    const tick = setInterval(() => {
      if (!monitor.isConnected) { clearInterval(tick); return; }
      const lines = drivers.flatMap((dr) => dr.monitor.slice(-12).map((m) => `${m.bytes.map((b) => b.toString(16).padStart(2, '0')).join(' ')}  ${m.names.join(', ') || tx('(not mapped)')}`));
      monitor.textContent = lines.length ? lines.join('\n') : tx('Move a control on the controller…');
    }, 200);
    const invert = h('input', { type: 'checkbox', checked: this.app.library.settings.controllerTempoInvert, onchange: (e) => this.app.library.setSetting('controllerTempoInvert', e.target.checked) });
    return h('div', {},
      h('p.dim', {}, devices.length ? tx`Inputs: ${devices.join(', ')}` : tx('No MIDI input detected (plug a controller, it is picked up automatically).')),
      drivers.length
        ? h('div', {}, h('p', {}, tx`Controller mapping active: ${drivers.map((d) => d.device).join(', ')}`),
          h('label', {}, invert, tx(' Invert tempo slider direction')), monitor)
        : h('p.dim', {}, tx('Works automatically with any controller that has a plugin (Preferences > Mods / Plugins) or an installed mapping file.')),
      h('h4', {}, tx('MIDI learn (extra mappings)')),
      h('div.frow', {}, targetSel, learnBtn, status),
      table);
  }
}
