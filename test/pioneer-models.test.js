// The Pioneer driver with every built-in controller plugin (GRV6, FLX2, FLX4, FLX6, FLX10): each mapped
// input is handled, and the model differences (SHIFT rows, CALL buttons, FX PART SELECT, PAD9-16) behave
// like the GRV6 where the hardware is the same.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const PLUGINS = fileURLToPath(new URL('../src/plugins/', import.meta.url));

/** Stand-in object: any property is another stand-in, calls are logged; `over` gives real values. */
function fake(log, path, over = {}) {
  return new Proxy(function () {}, {
    get(_t, k) {
      if (k in over) return over[k];
      if (k === Symbol.toPrimitive) return () => 0;
      if (k === Symbol.iterator) return function* () {};
      if (typeof k === 'symbol') return undefined;
      if (k === 'length') return 0;
      if (k === 'then') return () => fake(log, `${path}.then()`);
      return fake(log, `${path}.${k}`);
    },
    set(_t, k, v) { over[k] = v; return true; },
    apply(_t, _self, args) { log.push({ path, args }); return fake(log, `${path}()`); },
  });
}
// The driver imports UI modules that touch the DOM when loaded and when showing messages.
globalThis.document ??= fake([], 'document');
globalThis.Node ??= class {};
const { PioneerController } = await import('../src/renderer/controller/pioneer.js');

function rig(id) {
  const plugin = JSON.parse(readFileSync(`${PLUGINS}${id}/plugin.json`, 'utf8'));
  const mapping = JSON.parse(readFileSync(`${PLUGINS}${id}/${plugin.mapping}`, 'utf8'));
  const log = [];
  const decks = [0, 1, 2, 3].map((i) => ({
    index: i, loaded: true, loop: null, playing: false, scratching: false, vinyl: true, keyShift: 0, tempoPct: 0, tempoRange: 10,
    cuePoint: 0, beatLoopSize: 4, stemsReady: true, stemGains: [1, 1, 1, 1], fxParts: [false, false, false, false],
    grid: { bpm: 120, firstBeat: 0 }, track: { id: `t${i}`, gridLocked: false },
    memoryCues: () => [{ start: 1 }], hotCue: () => null, position: () => 10, slipPosition: () => null,
  }));
  const engine = fake(log, 'engine', {
    decks: decks.map((d, i) => fake(log, `deck${i}`, d)),
    channels: [0, 1, 2, 3].map((i) => fake(log, `ch${i}`, { state: { cue: false, assign: 'A' } })),
    fx: fake(log, 'fx', { target: 'ch2', beats: 1, effectId: 'ECHO', on: false }),
    masterDeck: null, colorFx: 'FILTER',
    levels: () => ({ channels: [0, 0, 0, 0] }),
  });
  const app = fake(log, 'app', {
    engine,
    deckCount: 4,
    deckViews: [0, 1, 2, 3].map((i) => fake(log, `view${i}`, { padPage: 0, samplerBank: i % 2 })),
    sampler: fake(log, 'sampler', { slots: Array.from({ length: 16 }, () => ({ buffer: null })), cue: false, isPlaying: () => false }),
    groove: [0, 1, 2, 3].map((i) => fake(log, `groove${i}`, { bank: 0, multi: false, captureArmed: false, captureBars: 1, isPlaying: () => false })),
    library: fake(log, 'library', { settings: {} }),
    padFx: [],
    ensureStems: () => true,
  });
  const sent = [];
  const ctrl = new PioneerController(app, mapping, (b) => sent.push(b), plugin);
  /** Input bytes of a mapped function (first row with that name, or with that label). */
  const addr = (name, deck = 0, label) => {
    const e = mapping.entries.find((x) => x.name === name && (label === undefined || x.label === label) && x.inputs.length);
    assert.ok(e, `${id}: no input row for ${name}`);
    const a = e.inputs.find((x) => x.deck === deck) ?? e.inputs[0];
    return [a.status, a.data1];
  };
  const press = (name, deck, label) => { const [s, d1] = addr(name, deck, label); ctrl.receive([s, d1, 0x7f]); ctrl.receive([s, d1, 0]); };
  const calls = (path) => log.filter((c) => c.path === path);
  return { ctrl, mapping, decks, engine, app, log, sent, addr, press, calls };
}

const pioneerPlugins = readdirSync(PLUGINS).filter((id) => {
  try { return JSON.parse(readFileSync(`${PLUGINS}${id}/plugin.json`, 'utf8')).driver === 'pioneer'; } catch { return false; }
});

test('every built-in Pioneer controller: all mapped inputs are handled, LEDs update', () => {
  assert.deepEqual(pioneerPlugins.sort(), ['numark-dj2go2-touch', 'numark-mixtrack-go', 'numark-mixtrack-platinum-fx', 'numark-mixtrack-pro-fx', 'numark-ns4fx', 'numark-party-mix-iii',
    'pioneer-ddj-flx10', 'pioneer-ddj-flx2', 'pioneer-ddj-flx4', 'pioneer-ddj-flx6', 'pioneer-ddj-grv6']);
  const errors = [];
  const origError = console.error;
  console.error = (...a) => errors.push(a.map(String).join(' '));
  try {
    for (const id of pioneerPlugins) {
      const { ctrl, mapping } = rig(id);
      for (const e of mapping.entries) {
        for (const a of e.inputs) {
          const cc = (a.status & 0xf0) === 0xb0;
          ctrl.receive([a.status, a.data1, cc ? 0x41 : 0x7f]);
          ctrl.receive([a.status, a.data1, cc ? 0x3f : 0]);
        }
      }
      ctrl.updateLeds(true);
      assert.deepEqual([...ctrl.unknown], [], `${id}: functions without handling`);
    }
  } finally { console.error = origError; }
  assert.deepEqual(errors, []);
});

test('DDJ-FLX4 BEAT FX CH SELECT lever: 1 → deck 1, 2 → deck 2, 1&2 → master; the in-between state keeps the target', () => {
  const r = rig('pioneer-ddj-flx4');
  const [s1, d1] = r.addr('FX1ChSelect.1');
  const [s2, d2] = r.addr('FX1ChSelect.2');
  const targets = () => r.calls('fx.setTarget').map((c) => c.args[0]);
  // the stand-in fx follows setTarget, like the real one
  const receive = r.ctrl.receive.bind(r.ctrl);
  r.ctrl.receive = (b) => { const out = receive(b); r.engine.fx.target = targets().at(-1) ?? r.engine.fx.target; return out; };
  r.ctrl.receive([s1, d1, 0x7f]); r.ctrl.receive([s2, d2, 0x7f]);          // 1&2
  assert.equal(targets().at(-1), 'master');
  r.ctrl.receive([s2, d2, 0]);                                             // → 1
  assert.equal(targets().at(-1), 'ch1');
  r.ctrl.receive([s1, d1, 0]);                                             // passing between 1 and 2: nothing on
  assert.equal(targets().at(-1), 'ch1');
  r.ctrl.receive([0x95, d2, 0x7f]);                                        // → 2 (CH2 also read on 95 11)
  assert.equal(targets().at(-1), 'ch2');
});

test('DDJ-FLX4 BEAT FX SELECT: down the list, SHIFT = back up, round at both ends', () => {
  const r = rig('pioneer-ddj-flx4');
  const last = () => r.calls('fx.setEffect').at(-1).args[0];
  const press = (d1) => { r.ctrl.receive([0x94, d1, 0x7f]); r.ctrl.receive([0x94, d1, 0]); };
  press(99); assert.equal(last(), 'PING PONG');            // after ECHO
  press(100); assert.equal(last(), 'DELAY');               // before ECHO
  r.engine.fx.effectId = 'DELAY'; press(100); assert.equal(last(), 'MOBIUS TRI');
  r.engine.fx.effectId = 'MOBIUS TRI'; press(99); assert.equal(last(), 'DELAY');
});

test('DDJ-FLX4 "stems" mod: PAD FX → STEMS pads (parts / FX parts), SHIFT+CUE → EQ knobs control the parts, LEDs follow', () => {
  const r = rig('pioneer-ddj-flx4');
  const plugin = JSON.parse(readFileSync(`${PLUGINS}pioneer-ddj-flx4/plugin.json`, 'utf8'));
  const mod = plugin.mods.find((m) => m.id === 'stems');
  assert.ok(mod, 'the FLX4 plugin offers the stems mod');
  // off: PAD FX is pad effects, SHIFT + CUE jumps to the track start
  r.press('PadFx1', 0);
  assert.equal(r.ctrl.decks[0].mode, 'PAD FX');
  r.press('JumpToTrackStart', 0);
  assert.equal(r.calls('deck0.jumpToStart').length, 1);
  // on
  r.app.plugins = { enabledMods: () => [mod] };
  r.press('PadFx1', 0);
  assert.equal(r.ctrl.decks[0].mode, 'STEMS', 'PAD FX opens the STEMS pads');
  r.press('PAD1_PadFx1', 0);                                          // top row: vocal part on / off
  assert.deepEqual(r.calls('deck0.setStemOn').at(-1).args, [3, false]);
  r.press('PAD8_PadFx1', 0);                                          // bottom row: Beat FX on the drums part
  assert.deepEqual(r.calls('deck0.setFxPart').at(-1).args, [0, true]);
  // EQ knobs: EQ while the isolator is off
  r.decks[0].partIso = false;
  const [hs, hd] = r.addr('EQHigh', 0);
  r.ctrl.receive([hs, hd, 20]);
  assert.equal(r.calls('deck0.setIsoKnob').length, 0);
  // SHIFT + CUE: the isolator starts where the knobs are, then the knobs move the parts
  r.press('JumpToTrackStart', 0);
  assert.equal(r.calls('deck0.jumpToStart').length, 1, 'no jump to start with the mod');
  assert.deepEqual(r.calls('deck0.setPartIso').at(-1).args, [true]);
  assert.ok(Math.abs(r.decks[0].isoKnobs[0] - r.ctrl.decks[0].eqKnobs[0]) < 1e-9);
  r.decks[0].partIso = true;
  r.ctrl.receive([hs, hd, 100]);
  assert.equal(r.calls('deck0.setIsoKnob').at(-1).args[0], 0, 'HI knob → vocal band');
  // LEDs: the STEMS state lights the PAD FX button and pads, not the pad effects
  r.sent.length = 0;
  r.ctrl.updateLeds(true);
  const [ps, pd] = r.addr('PadFx1', 0);
  assert.ok(r.sent.some((b) => b[0] === ps && b[1] === pd && b[2] === 0x7f), 'PAD FX button lit for the STEMS mode');
});

test('Numark: pads follow the deck’s pad mode, 7-bit knobs, jog in two’s complement, pitch fader up = slower', () => {
  for (const id of ['numark-mixtrack-pro-fx', 'numark-mixtrack-platinum-fx', 'numark-ns4fx']) {
    const r = rig(id);
    r.press('PadMode2', 0); // AUTO LOOP
    assert.equal(r.ctrl.decks[0].mode, 'BEAT LOOP', `${id}: mode button`);
    r.press('PadMode1', 0); // CUES
    r.press('PAD1_Current', 0);
    assert.equal(r.calls('deck0.hotCuePress').length, 1, `${id}: pad 1 = hot cue A in CUES mode`);
    const [gs, gd] = r.addr('ChannelFader', 0);
    r.ctrl.receive([gs, gd, 127]);
    assert.deepEqual(r.calls('app.mixer.controls.get().apply').at(-1)?.args ?? r.log.filter((c) => /apply$/.test(c.path)).at(-1).args, [1]);
    const [js, jd] = r.addr('JogScratch', 0);
    r.ctrl.receive([js, jd, 0x7e]); // two's complement: -2
    assert.deepEqual(r.calls('deck0.jogBend').at(-1).args, [-2], `${id}: jog`);
  }
  const go = rig('numark-mixtrack-go');
  go.press('PadModeSelect', 1);
  assert.equal(go.ctrl.decks[1].mode, 'BEAT LOOP', 'MixTrack Go PAD MODE cycles its own modes');
  const dj = rig('numark-dj2go2-touch');
  dj.press('PAD2_PadMode4', 0);
  assert.equal(dj.ctrl.decks[0].mode, 'SAMPLER', 'DJ2GO2 Touch: the pad pressed sets the page');
  dj.decks[0].tempoRange = 10;
  const [ts, td] = dj.addr('TempoSlider', 0);
  dj.ctrl.receive([ts, td, 64]); // centre: soft takeover catches the deck's tempo
  dj.ctrl.receive([ts, td, 127]); // then the top
  assert.ok(dj.log.some((c) => c.path.startsWith('deck0.') && typeof c.args[0] === 'number' && c.args[0] < -5), 'top of the pitch fader = slower');
});

test('SHIFT + jog searches on every model (FLX10 SHIFT rows carry no deck column)', () => {
  for (const id of pioneerPlugins.filter((x) => x.startsWith('pioneer-'))) {
    const r = rig(id);
    const deck = id.includes('flx2') || id.includes('flx4') ? 1 : 2;
    const shift = r.mapping.entries.filter((e) => e.name === 'Shift').flatMap((e) => e.inputs).find((a) => a.deck === deck || (a.deck === null && (a.status & 0x0f) === deck));
    assert.ok(shift, `${id}: SHIFT of deck ${deck + 1}`);
    r.ctrl.receive([shift.status, shift.data1, 0x7f]);
    assert.equal(r.ctrl.decks[deck].shift, true, `${id}: SHIFT held`);
    const [js, jd] = r.addr('JogScratch', deck);
    r.ctrl.receive([js, jd, 0x45]);
    assert.equal(r.calls(`deck${deck}.jogSearch`).length, 1, `${id}: SHIFT + jog = search`);
    assert.equal(r.calls(`deck${deck}.scratchMove`).length + r.calls(`deck${deck}.jogBend`).length, 0, `${id}: no scratch / bend`);
  }
});

test('CALL < >: halve / double a loop where the button doubles as LOOP 1/2X (GRV6, FLX4, FLX6); FLX10 MEMORY CUE CALL only calls', () => {
  for (const [id, resizes] of [['pioneer-ddj-grv6', true], ['pioneer-ddj-flx4', true], ['pioneer-ddj-flx6', true], ['pioneer-ddj-flx10', false]]) {
    const r = rig(id);
    r.decks[0].loop = { beats: 4 };
    r.press('Parameter1Left_HotCue', 0);
    assert.equal(r.calls('deck0.resizeLoop').length, resizes ? 1 : 0, `${id}: resize`);
    assert.equal(r.calls('deck0.callMemoryCue').length, resizes ? 0 : 1, `${id}: memory call`);
    assert.equal(r.ctrl.callResizesLoop, resizes);
  }
});

test('FX PART SELECT: GRV6 per deck with its pad-channel LEDs, FLX10 global for the Beat FX channel, none on FLX2/4/6', () => {
  // GRV6: LEDs on the pad channels, notes 0x14-0x17. On the FLX models those notes are pads (PAD FX
  // slot 5..8 on the FLX2): parts on must not light them.
  const lit = (r) => r.sent.filter(([s, d, v]) => [0x97, 0x99, 0x9b, 0x9d].includes(s) && d >= 0x14 && d <= 0x17 && v === 0x7f);
  for (const id of pioneerPlugins) {
    const r = rig(id);
    for (const d of r.decks) d.fxParts = [true, true, true, true];
    r.ctrl.updateLeds(true);
    assert.equal(lit(r).length, id === 'pioneer-ddj-grv6' ? 16 : 0, `${id}: FX PART LEDs on the pad channels`);
  }
  const flx = rig('pioneer-ddj-flx10'); // Beat FX on CH2 in the rig
  flx.press('FXPartSelectVocal', null, 'FXPartSelectVocal');
  assert.deepEqual(flx.calls('deck1.setFxPart').map((c) => c.args), [[3, true]]);
  flx.decks[1].fxParts[3] = true;
  flx.ctrl.updateLeds(true);
  assert.ok(flx.sent.some(([s, d, v]) => s === 0x96 && d === 0x1b && v === 0x7f), 'FX PART SELECT VOCAL LED on');
});

test('FLX10 PAD9-16 on its second page play the values of pads 1-8; FLX6 SAMPLE SCRATCH opens the sampler pads', () => {
  const r = rig('pioneer-ddj-flx10');
  r.press('PAD1_PadMode3', 0);
  r.press('PAD9_PadMode3', 0);
  const jumps = r.calls('deck0.beatJump').map((c) => c.args[0]);
  assert.equal(jumps.length, 2);
  assert.equal(jumps[0], jumps[1]);
  assert.ok(Number.isFinite(jumps[0]));
  r.press('PAD9_PadMode1', 0);
  assert.deepEqual(r.calls('deck0.hotCuePress').map((c) => c.args[0]), [8], 'hot cue 9');

  const f6 = rig('pioneer-ddj-flx6');
  f6.press('SampleScratch', 0);
  assert.equal(f6.calls('view0.setPadMode').at(-1)?.args[0], 'SAMPLER');
});

test('FLX10 extras: SAMPLER VOLUME / CUE, BEAT GRID SLIDE with the jog, unsupported buttons only warn', () => {
  const r = rig('pioneer-ddj-flx10');
  const [vs, vd] = r.addr('SamplerVolume', null);
  r.ctrl.receive([0xb6, vd, 0x40]);
  assert.equal(vs, 0xb6);
  assert.equal(r.calls('app.samplerView.setVolume').length, 1);
  r.press('SamplerCue', null);
  assert.deepEqual(r.calls('sampler.setCue').map((c) => c.args), [[true]]);
  const [gs, gd] = r.addr('GridSlide', 0);
  r.ctrl.receive([gs, gd, 0x7f]);
  const [js, jd] = r.addr('JogScratch', 0);
  r.ctrl.receive([js, jd, 0x42]);
  r.ctrl.receive([gs, gd, 0]);
  r.ctrl.receive([js, jd, 0x42]);
  assert.equal(r.calls('app.setTrackGrid').length, 1, 'grid moved only while SLIDE is held');
  for (const n of ['SyncRate', 'MixPointSelectNext', 'FX1-1Select.ENIGMAJET']) r.press(n, 0);
  assert.deepEqual([...r.ctrl.unknown], []);
});

// ---- mode keys (Modder) ----------------------------------------------------------------------------
const { modeKeysOf } = await import('../src/shared/controllers/mode-keys.js');

test('mode keys of each controller: buttons with their SHIFT function, the DDJ-FLX2 top row', () => {
  const keys = (id) => { const r = rig(id); return r.ctrl.modeKeys.keys.map((k) => `${k.main}/${k.shift ?? '-'}`).join(' '); };
  assert.equal(keys('pioneer-ddj-flx4'), 'HotCue/Keyboard PadFx1/PadFx2 BeatJump/BeatLoop Sampler/KeyShift');
  assert.equal(keys('pioneer-ddj-grv6'), 'HotCue/Keyboard Stems/PadFx1 BeatJump/BeatLoop Sampler/KeyShift');
  assert.equal(keys('pioneer-ddj-flx6'), 'HotCue/Keyboard PadFx1/KeyShift BeatJump/BeatLoop Sampler/-');
  assert.equal(keys('pioneer-ddj-flx10'), 'PadMode1/PadMode5 PadMode2/PadMode6 PadMode3/PadMode7 PadMode4/PadMode8');
  const flx2 = rig('pioneer-ddj-flx2').ctrl.modeKeys;
  assert.equal(flx2.style, 'pads');
  assert.deepEqual(flx2.keys.map((k) => k.main), ['HotCue', 'PadFx1', 'BeatLoop', 'Sampler']);
  assert.deepEqual(modeKeysOf([], {}).keys, []);
});

test('DDJ-FLX2: SHIFT + a top-row pad, or SHIFT + BEAT SYNC then a pad, changes the pad mode', () => {
  const r = rig('pioneer-ddj-flx2');
  const { ctrl, calls } = r;
  const on = (name, label) => { const [s, d1] = r.addr(name, 0, label); ctrl.receive([s, d1, 0x7f]); };
  const off = (name, label) => { const [s, d1] = r.addr(name, 0, label); ctrl.receive([s, d1, 0]); };
  // SHIFT held + pad 3 of the hot cue layer: LOOP, no hot cue deleted
  on('Shift'); on('PAD3_HotCue+Shift'); off('PAD3_HotCue+Shift'); off('Shift');
  assert.equal(ctrl.decks[0].mode, 'BEAT LOOP');
  assert.equal(calls('deck0.deleteHotCue').length, 0);
  // the controller may still send hot cue pads: they now set loops
  r.press('PAD1_HotCue');
  assert.equal(calls('deck0.beatLoop').length, 1);
  assert.equal(calls('deck0.hotCuePress').length, 0);
  // SHIFT + pad 4 while the pads send loop notes (rows added to the mapping): SAMPLER
  on('Shift'); on('PAD8_BeatLoop+Shift'); off('PAD8_BeatLoop+Shift'); off('Shift');
  assert.equal(ctrl.decks[0].mode, 'SAMPLER');
  // SHIFT + BEAT SYNC (PAD MODE), then pad 2: PAD FX; its LED blinks while choosing
  on('Shift'); r.press('PadModeSelect'); off('Shift');
  assert.ok(ctrl.decks[0].modeSelect);
  r.press('PAD2_Sampler');
  assert.equal(ctrl.decks[0].mode, 'PAD FX');
  assert.equal(ctrl.decks[0].modeSelect, 0);
  // the mode messages themselves still work
  r.press('HotCue', 0, 'HotCueMode');
  assert.equal(ctrl.decks[0].mode, 'HOT CUE');
  r.press('PAD2_HotCue');
  assert.equal(calls('deck0.hotCuePress').length, 1);
});

test('Modder: a mode key opens the mode you chose; its pads and LEDs follow', () => {
  const r = rig('pioneer-ddj-flx4');
  const { ctrl, calls, app, sent } = r;
  app.library.settings.modeBinds = { 'pioneer-ddj-flx4': { BeatLoop: 'BEAT JUMP' } };
  r.press('BeatLoop');
  assert.equal(ctrl.decks[0].mode, 'BEAT JUMP');
  // pads in the hardware's BEAT LOOP layer jump instead
  r.press('PAD5_BeatLoop');
  assert.equal(calls('deck0.beatJump').length, 1);
  assert.equal(calls('deck0.beatLoop').length, 0);
  // their LEDs show BEAT JUMP (track loaded: lit), not BEAT LOOP (no loop: off)
  sent.length = 0;
  ctrl.updateLeds(true);
  const [st, d1] = r.mapping.entries.find((e) => e.name === 'PAD5_BeatLoop').outputs[0] ? [r.mapping.entries.find((e) => e.name === 'PAD5_BeatLoop').outputs[0].status, r.mapping.entries.find((e) => e.name === 'PAD5_BeatLoop').outputs[0].data1] : [];
  const led = sent.filter((b) => b[0] === st && b[1] === d1);
  assert.ok(led.length && led.every((b) => b[2] === 0x7f), JSON.stringify(led));
  // the LOOP key (SHIFT + BEAT JUMP) is lit, the BEAT JUMP key is not
  const keyLed = (name) => { const o = r.mapping.entries.find((e) => e.name === name && e.outputs.length).outputs[0]; return sent.filter((b) => b[0] === o.status && b[1] === o.data1).at(-1)?.[2]; };
  assert.equal(keyLed('BeatLoop'), 0x7f);
  assert.equal(keyLed('BeatJump'), 0);
  // keys without a choice are unchanged
  r.press('HotCue');
  r.press('PAD1_HotCue');
  assert.equal(ctrl.decks[0].mode, 'HOT CUE');
  assert.equal(calls('deck0.hotCuePress').length, 1);
});
