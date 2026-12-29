import { errText, tx } from '../shared/i18n.js';
import { LiveLink } from './live-link.js';
import { AgentBridge } from './agent.js';
import { Library } from './library.js';
import { UiMemory } from './ui-memory.js';
import { AudioEngine } from './audio/engine.js';
import { Analyzer, mediaUrl, waveformArrays } from './analysis/analyzer.js';
import { wavePreview } from '../shared/dsp/waveform.js';
import { realQuality } from '../shared/quality.js';
import { letGo, lowMemoryWanted, interleave16Steps, takeOffsetOut16 } from '../shared/pcm.js';
import { STEMS_VERSION, stemsFault } from '../shared/stem-check.js';
import { clockPatch, exportLead, onTheirClock, toTheirClock } from '../shared/mp3-lead.js';
import { Pacer, setListening } from './audio/pace.js';
import { measureLevel } from './audio/level.js';
import { askAnalysis } from './ui/analyse-again.js';
import { GRID_ENGINE, toAnalyse } from '../shared/analyse-again.js';
import { longTime } from '../shared/stem-batch.js';
import { PHRASE_LABELS, PHRASES_VERSION, phraseAt, relabelPhrase, splitPhrase, mergePhrase, moveBoundary, shiftPhrases } from '../shared/dsp/phrase.js';
import { DeckView } from './ui/deck-view.js';
import { Notices } from './ui/notices.js';
import { fitBar } from './ui/fit-bar.js';
import { MixerView, FxView, deckOrder } from './ui/mixer-view.js';
import { Browser } from './ui/browser.js';
import { drawDetail } from './ui/waveform.js';
import { installKeyboard } from './ui/keyboard.js';
import { openSettings } from './ui/settings.js';
import { openStemQueue } from './ui/stem-queue.js';
import { StemBatch } from './stem-batch.js';
import { Modder } from './ui/modder.js';
import { MidiController } from './ui/midi.js';
import { PluginRegistry } from './controller/plugins.js';
import { applyTheme } from './themes.js';
import { playIntro, introWanted, rememberIntro } from './ui/intro.js';
import { editSample } from './ui/sample-editor.js';
import { openDrumSwapEditor } from './ui/drum-swap-editor.js';
import { checkForUpdates, openUpdateDialog } from './ui/updates.js';
import { openLicenseGate } from './ui/license.js';
import { Sampler } from './audio/sampler.js';
import { SamplerView } from './ui/sampler-view.js';
import { PadSampler } from './audio/pad-sampler.js';
import { PadSurface } from './controller/launchpad.js';
import { PadSamplerView } from './ui/pad-sampler-view.js';
import { deleteForReal } from './ui/unused-files.js';
import { openManual } from './ui/manual.js';
import { Automix } from './automix.js';
import { Guard } from './guard.js';
import { automixPrompt, parseAutomixPlan, mixToJson, mixFromJson, mixCoverage } from '../shared/automix-ai.js';
import { walkNodes } from '../shared/source-folders.js';
import { DrumSwap } from './audio/groove.js';
import { BeatFxUnit, PAD_FX, BEAT_FX } from './audio/fx.js';
import { encodeWav } from '../shared/wav.js';
import { Beatgrid, toBeatgrid, shiftGrid, doubleGrid, halveGrid, setDownbeatAt, constantGridAt, constantFromBeats, tapBpm, phrasesOnGrid, remapPhrases } from '../shared/beatgrid.js';
import { createCues, mashupCues } from '../shared/autocues.js';
import { normalizeKeyText, transposeKey } from '../shared/keys.js';
import { RELEASE_FX } from './audio/deck.js';
import { STEM_ENGINES, ENGINE_NAMES, pickEngine } from '../shared/stem-engines.js';
import { RequestsTool } from './ui/requests.js';
import { h, put, toast, fmtTime, contextMenu, closeMenu, modal, openWiki, promptText, confirmDialog } from './ui/dom.js';
import { icon } from './ui/icons.js';
import { exportRekordboxXml, importRekordboxXml } from '../shared/rekordbox-xml.js';
import { openRekordboxImport } from './ui/rekordbox-import.js';
import { openRbxdImport } from './ui/rbxd.js';
import { driveOf } from '../shared/rbxd.js';
import { LyricsLink } from './ui/lyrics-link.js';
import { DownloadCenter, platformOf } from './ui/downloads.js';
import { openRelink } from './ui/relink.js';
import { openSetup } from './ui/setup.js';
import { Planner } from './ui/planner.js';

/** Drag data type of a beatgrid action (menu item or deck bar button). */
const GRID_BTN_TYPE = 'application/x-rb-gridbtn';
const fmtLoopBeats =(b) => (b >= 1 ? String(Math.round(b * 100) / 100) : `1/${Math.round(1 / b)}`);

/** One cached stem as interleaved 16-bit stereo: WAV beside the track (skip the 44-byte header) or legacy raw PCM. */
async function readStem(meta, name) {
  const ext = { wav: 'wav', mp3: 'mp3' }[meta.format] ?? 'pcm';
  const res = await fetch(mediaUrl(`${meta.dir}/${name}.${ext}`));
  if (!res.ok) throw new Error(tx`stem ${name}: ${res.status}`);
  const buf = await res.arrayBuffer();
  if (ext === 'wav') return new Int16Array(buf, 44, (buf.byteLength - 44) >> 1);
  if (ext === 'pcm') return new Int16Array(buf);
  // MP3: decoded at the stems' rate, encoder delay removed, same length as the separation.
  const b = await new OfflineAudioContext(2, 1, meta.rate).decodeAudioData(buf);
  const skip = meta.mp3Delay ?? 0;
  const l = b.getChannelData(0); const r = b.numberOfChannels > 1 ? b.getChannelData(1) : l;
  const n = meta.frames ?? b.length - skip;
  const pcm = await new Pacer().run(interleave16Steps(l, r, skip, n));
  letGo(b);
  return pcm;
}

/** An audio buffer as 16 kHz mono samples (what the speech recogniser reads). */
async function to16k(buffer) {
  const ctx = new OfflineAudioContext(1, Math.max(1, Math.ceil(buffer.duration * 16000)), 16000);
  const src = ctx.createBufferSource();
  src.buffer = buffer;
  src.connect(ctx.destination);
  src.start();
  return (await ctx.startRendering()).getChannelData(0);
}

/** Stem file format from the settings: {format: 'mp3', kbps} or {format: 'wav'}. */
function stemsFormat(s) {
  const f = s.stemsFormat ?? 'mp3';
  return f === 'wav' ? { format: 'wav' } : { format: 'mp3', kbps: f === 'mp3-320' ? 320 : 256 };
}

const STEM_SLICE = 1 << 16; // samples of a track sent at once to the stem engine

const DECK_COLORS = ['#ffffff', '#ffffff', '#ffffff', '#ffffff']; // play head: white like rekordbox

class App {
  async init() {
    // the launch intro covers the loading (its own setting, whatever the Animations choice)
    if (!/[?&](smoke|shots|back)/.test(location.search) && introWanted()) playIntro({ ready: new Promise((r) => { this.introReady = r; }) });
    this.library = await Library.load();
    this.ramGB = await window.rb.ramGB();
    this.engine = new AudioEngine({ buffer: this.library.settings.soundBuffer });
    this.guard = new Guard(this); // what carries on when something gives way
    this.engine.onFault = (part, message) => this.guard.log(`${part}: ${message}`);
    await this.engine.init(4); // 4 decks always exist; the layout shows 2 or 4
    this.analyzer = new Analyzer(this.engine.ctx);
    setListening(() => this.engine.decks.some((d) => d.playing)); // slow work rests longer while people listen
    this.queue = [];
    this.analyzing = false;
    this.modeOverride = new Map(); // trackId -> 'normal' | 'dynamic' for one re-analysis
    this.again = new Set(); // tracks analysed again: their grid is made anew
    this.applySettingsToEngine();
    this.liveLink = new LiveLink(this);
    this.agent = new AgentBridge(this);
    window.rb.live?.onClients((n) => { this.liveLink.setListeners(n); this.refreshRelighted(); });
    window.rb.live?.enable(this.relightedEnabled);
    // REMASHED: its mashups come into the collection (its older sets as playlists), at launch and each time Reboxed gets the focus back
    const fromRemashed = () => { this.syncMashups().catch((err) => console.warn('mashups', err)); this.syncRemashedSets(); };
    fromRemashed(); window.addEventListener('focus', fromRemashed);
    this.keepKeyLocks();

    this.engine.onCuesChanged = (id, cues) => this.library.update(id, { cues });
    // History only in PERFORMANCE mode (CLASSIC: testing, preparing… nothing is written)
    this.engine.onTrackPlayed = (deck) => { if (this.library.settings.playMode === 'performance') this.library.addToHistory(deck.track.id); };
    this.sampler = new Sampler(this.engine);
    // PADS: 64-pad sampler / instrument / light show, on screen and on a Launchpad X.
    this.pads = new PadSampler(this.engine, (path) => this.analyzer.decode(path));
    this.pads.load(this.library.settings.padKits?.kits, this.library.settings.padKits?.index ?? 0);
    this.pads.setVolume(this.library.settings.padVolume ?? 0.9);
    this.padSurface = new PadSurface(this, this.pads);
    this.automix = new Automix(this);
    // Groove Circuit DRUM SWAP per deck (loops enter the channel before trim/EQ) and PAD FX units.
    this.groove = this.engine.decks.map((d, i) => new DrumSwap(d, this.engine.channels[i].trim));
    this.installGroovePersistence();
    this.groove.forEach((g, i) => g.addEventListener('change', () => { if (this.deckViews?.[i]?.padMode === 'GROOVE') this.deckViews[i].renderPads(); }));
    this.padFx = this.engine.decks.map((d, i) => {
      const unit = new BeatFxUnit(this.engine.ctx, this.engine.fx.inserts, this.engine.fx.bpmOf);
      unit.setTarget(`ch${i + 1}`);
      unit.held = null;
      return unit;
    });
    this.automix.settings = { ...this.automix.settings, ...(this.library.settings.automix ?? {}) };

    // interface choices kept between sessions (pad pages, sorts, zoom…; Preferences > General)
    this.ui = new UiMemory(this.library);
    this.deckViews = this.engine.decks.map((d) => new DeckView(d, this));
    this.sampler.addEventListener('change', () => {
      this.deckViews.forEach((v) => { if (v.padMode === 'SAMPLER') v.renderPads(); });
      this.library.settings = { ...this.library.settings, sampler: this.sampler.config() };
      this.library.scheduleSave();
    });
    this.engine.decks.forEach((d) => d.addEventListener('change', (e) => {
      // a track on two decks: its row takes the colour of the one playing it
      if (e.detail === 'play' && this.engine.decks.some((o) => o !== d && o.track && o.track.id === d.track?.id)) { this.browser?.renderBody(); return; }
      if (e.detail !== 'load') return;
      if (this.browser?.seedDependent) this.browser.refreshRows(); else this.browser?.renderBody();
      this.deckViews?.forEach((v) => { if (v.deck !== d) v.refresh(); }); // key fit with the master's new track
      this.renderGridQuick();
    }));
    this.engine.addEventListener('master', () => { if (this.browser?.seedDependent) this.browser.refreshRows(); else this.browser?.renderBody(); });
    // Deck bar: [MASTER BEAT SYNC KEY SYNC] [pinned beatgrid buttons] [beatgrid menu] [deck menu].
    this.gridQuickBars = this.deckViews.map((v, i) => {
      const bar = this.gridQuickBar();
      v.ejectBtn = h('button.dbtn.small.icon-btn.eject', { title: tx('Eject: take the track off this deck and out of the memory'), disabled: true, onclick: () => this.ejectDeck(i) }, icon('eject'));
      v.el.querySelector('.deck-headbtns').append(bar, this.gridBpmField(i),
        h('button.dbtn.small.icon-btn', { title: tx('Beatgrid'), onclick: (e) => this.gridMenu(e, i) }, icon('grid')), v.ejectBtn,
        h('button.dbtn.small.icon-btn', { title: tx('Deck menu'), onclick: (e) => this.deckMenu(e, i) }, icon('more')));
      return bar;
    });
    this.renderGridQuick();
    this.mixer = new MixerView(this.engine, {
      // Color FX starts off (plain FILTER on the COLOR knobs), like the controller; the last type
      // chosen is remembered for CFX ON.
      colorFx: 'FILTER',
      onColorFx: (type) => { if (type !== 'FILTER') this.library.setSetting('colorFx', type); },
      onPartIso: (i) => this.ensureStems(this.engine.decks[i]),
    });
    this.fxView = new FxView(this.engine.fx, this.engine.decks.length);
    // Beat FX as it was last time (effect, beats, where it applies); kept as it changes
    {
      const fx = this.engine.fx;
      const kept = this.ui.get('beatFx');
      if (kept && BEAT_FX.some((f) => f.id === kept.effect)) {
        fx.setEffect(kept.effect);
        if (kept.beats > 0 && kept.beats <= 64) fx.setBeats(kept.beats);
        if (/^(master|sampler|ch[1-4])$/.test(String(kept.target ?? ''))) fx.setTarget(kept.target);
      }
      fx.addEventListener('change', () => this.ui.set('beatFx', { effect: fx.effectId, beats: fx.beats, target: fx.target }));
    }
    this.browser = new Browser(this);
    this.waveCanvases = this.engine.decks.map((d, i) => {
      const c = h('canvas.detail', { title: tx('Drag to scrub, wheel to zoom') });
      this.attachScrub(c, d);
      return c;
    });
    // Enlarged waveforms with a coloured deck marker on the left, like rekordbox.
    // The canvas sits absolutely inside a box so its size always equals the visible area
    // (a flex canvas can be sized from its own pixel width and get clipped, off-centring the play head).
    this.waveRows = this.waveCanvases.map((c, i) => h(`div.wave-row.deck${i + 1}`, {}, h('div.wave-badge', {}, String(i + 1)), h('div.canvas-box', {}, c)));
    this.zoom = this.ui.get('waveZoom', 8);

    // ---- global section (top bar) ----
    const s = this.library.settings;
    const gtoggle = (iconName, label, title, onclick) => h('button.gbtn', { title, onclick }, icon(iconName), h('span', {}, label));
    this.recBtn = gtoggle('rec', 'REC', tx('Record the master output (WAV)'), () => this.toggleRecording());
    this.recBtn.classList.add('rec');
    this.recTime = h('span.rec-time');
    this.downloads = new DownloadCenter(this);
    this.dlBtn = gtoggle('download', 'DOWNLOAD', tx('Download tracks from YouTube, SoundCloud, Spotify or Deezer: search, links, playlists, new releases'), () => this.downloads.open(this.downloads.newCount ? 'feeds' : 'search'));
    this.dlBadge = h('span.dl-badge', { hidden: true });
    // Shown when GitHub has a newer version.
    this.updatePill = h('button.update-pill', { hidden: true, title: tx('A new version of Reboxed is available'), onclick: () => openUpdateDialog(this) });
    this.trialPill = h('button.trial-pill', { hidden: true, title: tx('Free trial: activate a licence in Preferences > About'), onclick: () => this.openSettings('about') });
    this.dlBtn.append(this.dlBadge);
    this.notices = new Notices(this);
    this.requests = new RequestsTool(this);
    this.requestsBtn = gtoggle('request', 'REQUESTS', tx('The public asks for tracks on the website, you get them here'), () => this.requests.open());
    this.requestsBtn.append(this.requests.badge);
    // Lyrics in their own window (can go on a second screen), synced with the deck on air.
    this.lyrics = new LyricsLink(this);
    this.lyricsBtn = gtoggle('lyrics', 'LYRICS', tx('Lyrics of the track on air, synced, in a window you can move to another screen (F11: full screen)'), () => this.lyrics.openWindow());
    this.samplerView = new SamplerView(this.sampler, this);
    this.samplerView.el.hidden = !s.showSampler;
    this.samplerBtn = gtoggle('sampler', 'SAMPLER', tx('Show/hide the sampler'), () => this.toggleSampler());
    this.samplerBtn.classList.toggle('on', !this.samplerView.el.hidden);
    this.padView = new PadSamplerView(this, this.padSurface);
    this.padsBtn = gtoggle('pads', 'PADS', tx('Pad sampler: 64 pads, instrument and light show (Launchpad X)'), () => this.togglePads());
    this.padsBtn.hidden = !this.padsEnabled; // an extension: Preferences > Mods / Plugins
    this.fxBtn =gtoggle('fx', 'FX', tx('Show/hide the Beat FX panel'), () => this.togglePanel('fx'));
    this.mixerBtn = gtoggle('mixer', 'MIXER', tx('Show/hide the mixer'), () => this.togglePanel('mixer'));
    this.automixBtn = gtoggle('automix', 'AUTOMIX', tx('Automix the current list'), (e) => this.automixMenu(e));
    this.automixStatus = h('span.automix-status');
    this.automix.addEventListener('change', () => this.refreshAutomix());
    this.mplBtn = gtoggle('link', 'MIX POINT LINK', tx('Mix Point Link: when a deck reaches its MIX OUT, start the other deck from its MIX IN (synced)'), () => {
      this.library.setSetting('mixPointLink', !this.library.settings.mixPointLink);
      this.mplBtn.classList.toggle('on', this.library.settings.mixPointLink);
    });
    this.refreshMixPoint();
    // CLASSIC / PERFORMANCE: the decks, with or without the history; LIBRARY: the full browser;
    // PLANNER (extension): prepare a set on a map of the library
    this.modeSel = h('select.mode-select', { onchange: (e) => this.setMode(e.target.value) });
    this.renderModeOptions();
    this.modeSel.value = this.library.settings.playMode === 'performance' ? 'performance' : 'classic';
    this.planner = new Planner(this);
    // PLANNER as a panel under the decks, outside the PLANNER mode (shown / hidden from the top bar)
    this.plannerBtn = gtoggle('planner', 'PLANNER', tx('Show/hide the PLANNER under the decks (the PLANNER mode shows it full screen)'), () => this.togglePlannerDock());
    this.plannerBtn.hidden = !this.plannerEnabled;
    // RELIGHTED (extension): visuals linked to the decks; the dot says whether Relighted is listening
    this.relightedDot = h('i.rl-dot');
    this.relightedBtn = gtoggle('wave', 'RELIGHTED', '', () => this.openRelighted());
    this.relightedBtn.querySelector('.ico').replaceChildren(h('img.app-logo', { src: 'assets/relighted.svg', alt: '' }));
    this.relightedBtn.classList.add('rl-btn', 'logo-only');
    this.relightedBtn.prepend(this.relightedDot);
    this.refreshRelighted();
    // REMASHED (extension, off by default): opens the separate app
    this.remashedBtn = gtoggle('automix', 'REMASHED', '', () => this.openRemashed());
    this.remashedBtn.querySelector('.ico').replaceChildren(h('img.app-logo', { src: 'assets/remashed.svg', alt: '' }));
    this.remashedBtn.classList.add('logo-only');
    this.refreshRemashed();
    this.modeSel.classList.toggle('perf', this.modeSel.value === 'performance');
    this.layoutBtns = [
      h('button.lbtn', { title: '2 decks', onclick: () => { this.library.setSetting('deckCount', 2); this.applyLayout(); } }, icon('layout2')),
      h('button.lbtn', { title: '4 decks', onclick: () => { this.library.setSetting('deckCount', 4); this.applyLayout(); } }, icon('layout4')),
      h('button.lbtn', { title: tx('Full browser (Space)'), onclick: () => this.toggleLayout() }, icon('browser')),
    ];
    this.midiStatus = h('span.gstat.midi.clickable', { title: tx('MIDI controller: click to open the Modder (choose what the pad mode keys open)'), onclick: () => this.modder.toggle() }, icon('midi'), h('span', {}, '—'));
    this.stemStatus = h('button.stem-status', { hidden: true, title: tx('Stem separation: click for the queue (sort, reorder, remove)'), onclick: () => openStemQueue(this) }, h('span.ss-dot'), h('span.ss-label', {}, 'STEMS'), h('span.ss-text'), h('span.ss-more'));
    this.clock = h('span.gstat.clock');
    this.fxPanel = h('section.fxpanel', {}, this.fxView.el);
    this.lastPos = [];
    const root = h('div.app', {},
      // Top bar, grouped by use: [logo · mode · layout]   [panels shown | mixing helpers]
      // [tools: download, record]   [status: stems, MIDI, clock · appearance · preferences].
      (this.bar = h('header.gbar', {},
        h('div.gbar-left', {},
          h('div.wordmark', {}, h('img', { src: 'assets/logo.svg', alt: '' }), h('span', {}, 're', h('b', {}, 'box'), 'ed')),
          this.modeSel,
          h('div.lbtns', {}, this.layoutBtns)),
        h('div.gbar-center', {},
          h('div.ggroup', { title: tx('Panels') }, this.fxBtn, this.mixerBtn, this.samplerBtn, this.padsBtn, this.plannerBtn, this.relightedBtn, this.remashedBtn),
          h('div.ggroup', { title: tx('Mixing helpers') }, this.mplBtn, this.automixBtn, this.automixStatus),
          h('div.ggroup', { title: tx('Tools') }, this.dlBtn, this.requestsBtn, this.lyricsBtn, this.recBtn, this.recTime)),
        h('div.gbar-right', {}, this.trialPill, this.updatePill, this.stemStatus, this.perfMeter(), this.midiStatus, this.clock, this.notices.btn,
          h('button.lbtn.help-btn', { title: tx('Help: the wiki'), onclick: (e) => { const r = e.currentTarget.getBoundingClientRect(); contextMenu(r.left, r.bottom + 2, [{ label: tx('Wiki (online) ↗'), action: () => openWiki() }, { label: tx('Accounts to connect ↗'), action: () => openWiki('wiki-comptes') }, '-', { label: tx('Offline manual'), action: () => openManual() }]); } }, '?'),
          h('button.lbtn', { onclick: () => this.openSettings('appearance'), title: tx('Appearance: themes, colours, size') }, icon('palette')),
          h('button.lbtn', { onclick: () => this.openSettings(), title: tx('Preferences') }, icon('gear'))))),
      this.fxPanel,
      (this.wavesEl = h('section.waves')),
      (this.decksEl = h('section.decks')),
      this.samplerView.el,
      this.padView.el,
      this.browser.el,
      this.planner.el);
    if (s.showPads && this.padsEnabled) this.togglePads(true);
    if (this.plannerEnabled && this.ui.get('plannerDock', false)) this.togglePlannerDock(true);
    // keep the launch intro (moving it would restart its animation)
    for (const c of [...document.body.children]) if (!c.classList.contains('intro')) c.remove();
    document.body.prepend(root);
    this.barFit = fitBar(this.bar);
    // tests and screenshots run without motion (a step switches it on to check it)
    if (/[?&](smoke|shots)/.test(location.search)) document.documentElement.dataset.animForce = 'off';
    applyTheme(this.library.settings);
    rememberIntro(this.library.settings.intro !== false);
    if (this.library.settings.intro === false) document.querySelector('.intro')?.end();
    this.applyPanels();
    this.applyLayout();
    this.restoreSampler();
    // the choices kept from last time: each deck's pads and sizes, the list open in the browser
    this.deckViews.forEach((v) => v.restoreUi());
    this.browser.restoreUi();
    this.restoreSession(); // mixer and deck settings as they were (decks empty); a controller then sends what differs

    installKeyboard(this);
    this.installFileDrop();
    this.installStems();
    this.plugins = new PluginRegistry(this.library);
    this.modder = new Modder(this);
    this.midi = new MidiController(this);
    this.plugins.refresh().then(() => this.midi.init());
    this.library.addEventListener('change', (e) => this.onLibraryChange(e.detail));
    this.guard.start();
    requestAnimationFrame((t) => this.frame(t));
    if (/[?&]back/.test(location.search)) this.guard.takeOver().catch((err) => { console.error(err); this.guard.log(`take over: ${err.message}`); });
    // a usual launch: not a test, nor the page back after a crash (nothing may open over a set that plays)
    const usual = !/[?&](smoke|shots|back)/.test(location.search);
    // Licence: trial pill, or the activation dialog once the trial is over; keys are re-checked online.
    window.rb.license.status().then(async (st) => {
      this.applyLicense(st);
      if (st.needsCheck) this.applyLicense(await window.rb.license.validate().catch(() => st));
      // First launch with an empty library: the setup assistant (each step can be skipped).
      if (this.license?.mode !== 'expired' && usual && !this.library.settings.setupDone) {
        if (this.library.tracks.size) this.library.setSetting('setupDone', true); // libraries from before 1.18
        else openSetup(this);
      }
    });
    // A newer Reboxed: checked right at launch, its update window opens at once (Later keeps this version).
    if (usual && this.library.settings.checkUpdates !== false) {
      checkForUpdates(this, { silent: true }).then((info) => { if (info?.newer && !document.querySelector('.update-dialog')) openUpdateDialog(this, info); });
    }
    if (!new URLSearchParams(location.search).has('smoke') && !new URLSearchParams(location.search).has('shots')) {
      setTimeout(() => this.downloads.recoverLost().catch((err) => console.warn('recover downloads', err)), 4000);
      setTimeout(() => this.readBitrates().catch((err) => console.warn('bitrates', err)), 6000);
      setTimeout(() => this.stemBatch.restore().catch((err) => console.warn('stems in the background', err)), 15000);
      setTimeout(() => this.resumeAnalysis().catch((err) => console.warn('analysis again', err)), 20000);
      if (usual) setTimeout(() => this.tellNewEngine(), 9000);
      setTimeout(async () => {
        const n = await this.alignImported().catch((err) => { console.warn('imported grids', err); return 0; });
        if (n) toast(tx`${n} imported track(s): beatgrid and cues put back on the beat (they came 23 to 51 ms late)`, 9000);
      }, 3000);
    }
    // New releases: followed channels and playlists, at startup then every hour
    if (!new URLSearchParams(location.search).has('smoke') && this.downloads.cfg.checkOnStart) {
      const followed = () => this.downloads.cfg.subs.length || this.downloads.cfg.lists?.length;
      setTimeout(() => { if (followed()) this.downloads.checkFeeds().catch(() => {}); }, 8000);
      setInterval(() => { if (followed() && !this.downloads.checking) this.downloads.checkFeeds().catch(() => {}); }, 3600 * 1000);
    }
    // a cover whose file is gone: an empty place, not the browser's torn picture
    document.addEventListener('error', (e) => { if (e.target?.tagName === 'IMG') e.target.classList.add('gone'); }, true);
    window.addEventListener('beforeunload', () => { if (this.library.closed) return; this.saveSession(); this.library.saveNow().catch(() => {}); });
    // everything is on disk before the window goes: a second save here would be cut short by the exit
    window.rb.onClosing?.(async () => { await this.flushForClose(); this.library.closed = true; window.rb.closeReady(); });
  }

  // ---- settings --------------------------------------------------------------------------------

  applySettingsToEngine() {
    const s = this.library.settings;
    this.engine.setCrossfaderCurve(s.crossfaderCurve);
    this.engine.setFaderCurve(s.faderCurve);
    this.engine.setNormalize({ mode: s.normalize, target: s.normalizeTarget, safe: s.normalizeSafe });
    this.engine.compactPcm = lowMemoryWanted(s.lowMemory, this.ramGB ?? 0);
    this.engine.syncMode = s.syncMode;
    this.engine.loadAt = s.loadAt ?? 'bar1';
    this.engine.syncDoubleHalf = s.syncDoubleHalf;
    this.engine.decks.forEach((d) => { if (!d.loaded) d.tempoRange = s.defaultTempoRange; });
    if (s.masterDevice) {
      this.engine.setMasterDevice(s.masterDevice)
        .then(() => { if (s.outputLayout === 'quad') this.engine.setOutputLayout('quad'); })
        .catch(() => { this.guard.away.add('master'); toast(tx('Master output device unavailable')); }); // taken as soon as it is plugged in
    }
    if (s.phonesDevice) this.engine.setPhonesDevice(s.phonesDevice).catch(() => { this.guard.away.add('phones'); toast(tx('Headphone device unavailable')); });
    if ((s.masterCopyDevice ?? '') !== (this.masterCopyApplied ?? '')) {
      this.masterCopyApplied = s.masterCopyDevice ?? '';
      this.engine.setMasterCopyDevice(this.masterCopyApplied).catch(() => { this.guard.away.add('copy'); toast(tx('Second master output unavailable')); });
    }
  }

  /** @param {string} [tab] general | decks | audio | library | stems | downloads | midi | keyboard */
  openSettings(tab) {
    try { localStorage.setItem('reboxed.settingsTab', typeof tab === 'string' ? tab : 'general'); } catch { /* private storage */ }
    return openSettings(this.library, this.engine, (key, value) => this.applySetting(key, value), this.midi, this);
  }

  /** Change one setting and apply it (Preferences, setup assistant). */
  applySetting(key, value) {
    this.library.setSetting(key, value);
    if (key === 'bpmRange') this.library.setSetting('rangeChosen', !!value);
    if (key === 'masterDevice') { this.guard.away.delete('master'); this.engine.setMasterDevice(value).catch((e) => toast(errText(e))); }
    else if (key === 'soundBuffer') toast(tx('The sound buffer changes at the next launch of Reboxed'), 5000);
    else if (key === 'outputLayout') { try { this.engine.setOutputLayout(value); } catch (e) { toast(errText(e), 6000); } }
    else if (key === 'phonesDevice') { this.guard.away.delete('phones'); this.engine.setPhonesDevice(value).catch((e) => toast(errText(e))); }
    else if (key === 'deckCount') this.applyLayout();
    else if (key === 'liveLink') window.rb.live?.enable(this.relightedEnabled);
    else if (key === 'showMixPoint') this.refreshMixPoint();
    else if (['theme', 'themeAccent', 'uiScale', 'topbarLabels', 'animations'].includes(key)) applyTheme(this.library.settings);
    else this.applySettingsToEngine();
    this.deckViews.forEach((v) => v.refresh());
  }

  onLibraryChange({ kind, id }) {
    if (kind === 'track' && id) {
      const t = this.library.get(id);
      for (const d of this.engine.decks) if (d.track?.id === id) d.updateTrack(t, this.deckAnalysis(t, d.analysis));
    }
  }

  toggleLayout() {
    if (document.body.classList.contains('planner-on')) { this.setMode(this.playMode); return; }
    const full = document.body.classList.toggle('browse-full');
    if (this.modeSel) this.modeSel.value = full ? 'library' : this.playMode;
  }

  get playMode() { return this.library.settings.playMode === 'performance' ? 'performance' : 'classic'; }

  /** The mode select: CLASSIC / PERFORMANCE (decks, history off / on) or LIBRARY (full browser). */
  setMode(value) {
    if (value === 'planner' && !this.plannerEnabled) value = this.playMode;
    document.body.classList.toggle('browse-full', value === 'library');
    const planner = value === 'planner';
    if (planner !== document.body.classList.contains('planner-on')) {
      document.body.classList.toggle('planner-on', planner);
      this.planner.show(planner || !!this.plannerDocked);
    }
    if (value === 'classic' || value === 'performance') {
      const changed = value !== this.playMode;
      this.library.setSetting('playMode', value);
      if (changed) toast(value === 'performance' ? tx('PERFORMANCE: the tracks you play go into today\'s history') : tx('CLASSIC: play freely, nothing goes into the history'), 4000);
    }
    if (this.modeSel) {
      this.modeSel.value = value;
      this.modeSel.classList.toggle('perf', this.playMode === 'performance');
    }
  }

  /** The modes offered in the top bar select (PLANNER only when its extension is on). */
  renderModeOptions() {
    const planner = this.plannerEnabled;
    this.modeSel.title = tx('CLASSIC: play freely, nothing goes into the history · PERFORMANCE: every track played goes into the day\'s history (a set) · LIBRARY: the full browser')
      + (planner ? ` · ${tx('PLANNER: prepare a set on a map of your tracks')}` : '');
    const value = this.modeSel.value;
    this.modeSel.replaceChildren(h('option', { value: 'classic' }, 'CLASSIC'), h('option', { value: 'performance' }, 'PERFORMANCE'), h('option', { value: 'library' }, 'LIBRARY'),
      planner ? h('option', { value: 'planner' }, 'PLANNER') : '');
    if (value) this.modeSel.value = value === 'planner' && !planner ? this.playMode : value;
  }

  /** PLANNER is an extension (Preferences > Mods / Plugins), off by default. */
  get plannerEnabled() { return !!this.library.settings.extensions?.planner; }

  /** The PLANNER panel under the decks, shown / hidden (on: force); remembered between sessions. */
  togglePlannerDock(on = !this.plannerDocked) {
    if (on && !this.plannerEnabled) return;
    this.plannerDocked = on;
    document.body.classList.toggle('planner-dock', on);
    this.plannerBtn.classList.toggle('on', on);
    if (!document.body.classList.contains('planner-on')) this.planner.show(on);
    this.ui.set('plannerDock', on);
  }

  setPlannerEnabled(on) {
    this.plannerBtn.hidden = !on;
    if (!on && this.plannerDocked) this.togglePlannerDock(false);
    this.library.setSetting('extensions', { ...(this.library.settings.extensions ?? {}), planner: !!on });
    if (!on && document.body.classList.contains('planner-on')) this.setMode(this.playMode);
    this.renderModeOptions();
  }

  /** RELIGHTED is an extension (Preferences > Mods / Plugins): the live link and its top-bar button. */
  get relightedEnabled() {
    const s = this.library.settings;
    return s.extensions?.relighted ?? (s.liveLink !== false);
  }

  setRelightedEnabled(on) {
    this.library.setSetting('extensions', { ...(this.library.settings.extensions ?? {}), relighted: !!on });
    this.library.setSetting('liveLink', !!on);
    window.rb.live?.enable(!!on);
    if (!on) this.liveLink.setListeners(0);
    this.refreshRelighted();
  }

  /** Top-bar button: hidden when the extension is off; green dot while Relighted listens. */
  refreshRelighted() {
    if (!this.relightedBtn) return;
    const on = this.relightedEnabled;
    const n = on ? this.liveLink.listeners : 0;
    this.relightedBtn.hidden = !on;
    this.relightedBtn.classList.toggle('linked', n > 0);
    this.relightedBtn.setAttribute('aria-label', 'Relighted');
    this.relightedBtn.title = n > 0 ? tx('Relighted is linked: it gets the decks, stems and controller. Click to bring it to the front.')
      : tx('Relighted is not linked yet. Click to open it (it links by itself).');
    this.onRelightedChange?.(n);
  }

  /** REMASHED is an extension (off by default): its top-bar button and its sets as playlists. */
  get remashedEnabled() { return !!this.library.settings.extensions?.remashed; }

  setRemashedEnabled(on) {
    this.library.setSetting('extensions', { ...(this.library.settings.extensions ?? {}), remashed: !!on });
    this.refreshRemashed();
    if (on) this.syncRemashedSets();
  }

  refreshRemashed() {
    if (!this.remashedBtn) return;
    this.remashedBtn.hidden = !this.remashedEnabled;
    this.remashedBtn.setAttribute('aria-label', 'Remashed');
    this.remashedBtn.title = tx('Open Remashed, the mashup editor: what you export there comes into your collection, in the playlist Remashed.');
  }

  /** @param {string|null} project the .rmshd file of a mashup, to work on it again */
  async openRemashed(project = null) {
    const ok = await window.rb.remashed?.open(project).catch(() => false);
    if (ok) { toast(tx('Opening Remashed: its mashups come back into your collection'), 3000); return; }
    toast(tx('Remashed is not installed on this computer: its download page opens'), 5000);
    window.rb.openExternal('https://github.com/Reboxed/remashed/releases/latest');
  }

  /**
   * The sets prepared in Remashed (<database>/remashed/*.json) as playlists of the folder "Remashed":
   * one playlist per set, updated when the set changes, with its transitions (Automix replays them).
   * sets: given by the smoke; otherwise read from disk.
   */
  async syncRemashedSets(sets = null) {
    if (!this.remashedEnabled || this.syncingRemashed) return 0;
    const now = Date.now();
    if (!sets && now - (this.remashedSyncAt ?? 0) < 2000) return 0;
    this.remashedSyncAt = now; this.syncingRemashed = true;
    try {
      sets ??= await window.rb.remashed?.sets().catch(() => []) ?? [];
      if (!sets.length) return 0;
      const lib = this.library;
      let folder = lib.playlists.find((n) => n.type === 'folder' && n.src === 'remashed');
      if (!folder) { folder = lib.createNode('folder', 'Remashed'); folder.src = 'remashed'; }
      const all = []; const walk = (ns) => ns.forEach((n) => { all.push(n); if (n.children) walk(n.children); }); walk(lib.playlists);
      let changed = 0;
      for (const set of sets) {
        let node = all.find((n) => n.type === 'playlist' && n.remashed === set.id);
        if (node && node.remashedUpdated === set.updated) continue;
        node ??= lib.createNode('playlist', set.name, folder.id);
        node.remashed = set.id; node.remashedUpdated = set.updated; node.name = set.name;
        node.trackIds = set.trackIds.filter((id) => lib.get(id));
        node.mix = { v: 1, created: set.updated, by: 'remashed', transitions: set.transitions };
        changed++;
      }
      if (changed) { lib.emit('playlists'); lib.scheduleSave(); }
      return changed;
    } finally { this.syncingRemashed = false; }
  }

  /**
   * The mashups exported by Remashed (<database>/remashed/mashups) as tracks of the collection, on their
   * exact grid, in the playlist "Remashed". One exported again takes the place of the one before; one the
   * DJ took out, of the playlist or of the collection, stays out until then.
   * @param {object[]|null} list given by the self-test; otherwise read from disk
   * @returns {Promise<string[]>} tracks added or renewed
   */
  async syncMashups(list = null) {
    if (this.syncingMashups || (!list && performance.now() - (this.mashupsAt ?? -1e9) < 2000)) return [];
    this.mashupsAt = performance.now(); this.syncingMashups = true;
    try {
      const lib = this.library; const known = { ...(lib.settings.mashups ?? {}) }; const done = [];
      const fresh = (list ?? await window.rb.remashed?.mashups().catch(() => []) ?? []).filter((m) => known[m.id] !== m.updated);
      if (!fresh.length) return done;
      const every = []; const walk = (nodes) => nodes.forEach((n) => { every.push(n); if (n.children) walk(n.children); }); walk(lib.playlists);
      let pl = every.find((n) => n.type === 'playlist' && n.src === 'mashups');
      for (const m of fresh) {
        const { id: mashup, path, updated, title, artist, genre, key, beatgrid, cues, project } = m;
        const before = lib.all().find((t) => t.mashup === mashup) ?? lib.all().find((t) => t.path === path);
        const decks = before ? this.engine.decks.filter((d) => d.track?.id === before.id) : [];
        if (decks.some((d) => d.playing)) continue; // it plays: the new one comes at the next look
        const about = { mashup, title, artist, genre, ...(project ? { mashupProject: project } : {}), ...(key ? { key: normalizeKeyText(key) } : {}), ...(beatgrid ? { beatgrid, bpm: beatgrid.bpm, gridEngine: GRID_ENGINE } : {}) };
        const [read] = await window.rb.scanPaths([path]); let id = before?.id;
        if (id) {
          if (before.path !== path) lib.relink(id, path);
          if (before.stems) await this.deleteStems([id], { ask: false }); // they were made from the sound before
          lib.update(id, { ...about, ...(read?.duration ? { duration: read.duration } : {}), analyzed: false, missing: false });
        } else [id] = lib.addScanned([{ ...(read ?? {}), path, ...about, cues: mashupCues(cues) }]);
        known[mashup] = updated; if (!id) continue;
        if (!pl) { pl = lib.createNode('playlist', 'Remashed'); pl.src = 'mashups'; }
        if (!pl.trackIds.includes(id)) lib.addToPlaylist(pl.id, [id]);
        for (const d of decks) this.loadTrack(d.index, id);
        done.push(id);
      }
      lib.setSetting('mashups', known);
      if (done.length) { this.analyzeTracks(done); toast(done.length === 1 ? tx`Mashup "${lib.get(done[0])?.title ?? ''}" added (playlist Remashed)` : tx`${done.length} mashups added (playlist Remashed)`, 4000); }
      return done;
    } finally { this.syncingMashups = false; }
  }

  /** Open Relighted (or bring it to the front); not installed: its page. */
  async openRelighted() {
    const ok = await window.rb.relighted?.open().catch(() => false);
    if (ok) { if (!this.liveLink.listeners) toast(tx('Opening Relighted: it links to Reboxed by itself'), 3000); return; }
    toast(tx('Relighted is not installed on this computer: its page opens'), 4000);
    window.rb.openExternal('https://reboxed.github.io/relighted.html');
  }

  /** FX / MIXER panels shown or hidden from the global section (saved). */
  togglePanel(name) {
    const key = name === 'fx' ? 'hideFx' : 'hideMixer';
    this.library.settings = { ...this.library.settings, [key]: !this.library.settings[key] };
    this.library.scheduleSave();
    this.applyPanels();
  }

  applyPanels() {
    const s = this.library.settings;
    this.fxPanel.hidden = !!s.hideFx;
    this.fxBtn.classList.toggle('on', !s.hideFx);
    document.body.classList.toggle('no-mixer', !!s.hideMixer);
    this.mixerBtn.classList.toggle('on', !s.hideMixer);
  }

  get deckCount() { return this.library.settings.deckCount === 4 ? 4 : 2; }
  /** In the 2-deck view: the deck on each side (left 1 or 3, right 2 or 4), as the controller's DECK buttons chose. */
  get sides() { return this.deckSides ?? [0, 1]; }
  visibleDecks() { return this.deckOrderNow().map((i) => this.engine.decks[i]).sort((a, b) => a.index - b.index); }
  deckOrderNow() { return this.deckCount === 4 ? deckOrder(4) : this.sides; }

  /**
   * A controller switched one side to deck 3 / 4 (or back to 1 / 2): in the 2-deck view that side
   * shows the deck chosen, the other stays. The 4-deck view is only chosen by hand.
   */
  showDeckOnSide(i) {
    if (!(i >= 0 && i <= 3)) return;
    const s = [...this.sides];
    if (s[i % 2] === i) return;
    s[i % 2] = i;
    this.deckSides = s;
    this.ui?.set('deckSides', s);
    if (this.deckCount === 2) this.applyLayout({ keepPlaying: true });
  }

  /** 2-deck: [1 or 3] mixer [2 or 4]   4-deck: [3][1] mixer [2][4], like the channels of a 4-deck controller. */
  applyLayout({ keepPlaying = false } = {}) {
    const n = this.deckCount;
    this.deckSides ??= (() => { const s = this.ui?.get('deckSides'); return Array.isArray(s) && [0, 2].includes(s[0]) && [1, 3].includes(s[1]) ? s : [0, 1]; })();
    const order = this.deckOrderNow();
    // going back to 2 decks by hand: the decks that leave the screen stop (a DECK button does not stop them)
    if (!keepPlaying && n === 2) this.engine.decks.forEach((d, i) => { if (!order.includes(i) && d.playing) d.pause(); });
    const views = order.map((i) => this.deckViews[i].el);
    this.decksEl.classList.toggle('four', n === 4);
    this.wavesEl.classList.toggle('four', n === 4);
    this.decksEl.replaceChildren(...views.slice(0, n / 2), this.mixer.el, ...views.slice(n / 2));
    this.wavesEl.replaceChildren(...order.map((i) => this.waveRows[i]));
    this.layoutBtns?.forEach((b, k) => b.classList.toggle('on', k === (n === 4 ? 1 : 0)));
    this.mixer.setDeckCount(n, order);
    this.browser?.renderTree();
  }

  /**
   * CPU / GPU / RAM gauge (top bar, left of the controller): three small bars, green → orange → red,
   * the figures in its tooltip. Read every 2 s from the main process.
   */
  perfMeter() {
    const bar = (k) => h(`span.pm-bar.pm-${k}`, {}, h('i'));
    const bars = { cpu: bar('cpu'), gpu: bar('gpu'), ram: bar('ram') };
    const el = h('span.gstat.perf-meter', {}, h('span.pm-lbl', {}, 'C'), bars.cpu, h('span.pm-lbl', {}, 'G'), bars.gpu, h('span.pm-lbl', {}, 'R'), bars.ram);
    const set = (b, pct) => {
      const v = pct === null ? 0 : Math.max(0, Math.min(100, pct));
      b.firstChild.style.transform = `scaleY(${Math.max(8, v) / 100})`;
      b.dataset.level = pct === null ? 'none' : v >= 80 ? 'high' : v >= 50 ? 'mid' : 'low';
    };
    const tick = async () => {
      if (document.hidden || !window.rb.perf) return;
      try {
        const p = await window.rb.perf();
        this.lastPerf = p;
        set(bars.cpu, p.cpu); set(bars.gpu, p.gpu); set(bars.ram, p.ramSysPct);
        const cuts = this.guard.dropouts();
        el.title = tx`CPU ${p.cpu.toFixed(0)}% (Reboxed, whole computer) · GPU ${p.gpu === null ? '—' : `${p.gpu}%`}${p.gpuAll !== null ? tx` (all apps ${p.gpuAll}%)` : ''} · RAM ${p.ramMB} MB for Reboxed, computer ${p.ramSysPct}% full` + (cuts ? `\n${cuts.events ? tx`Sound: ${cuts.events} drop-outs since the start (${cuts.ms} ms)` : tx('Sound: no drop-out since the start')}` : '');
      } catch { /* main process busy: next time */ }
    };
    tick();
    setInterval(tick, 2000);
    return el;
  }

  /**
   * Reboxed opens as it was closed (unless "Remember my last choices" is off): every mixer control,
   * the crossfader assigns, each deck's tempo, range and quantize. The decks start EMPTY: a track is
   * never loaded again on its own (the user's choice). A controller connected afterwards sends its
   * faders and knobs: where they differ, the hardware wins.
   */
  restoreSession() {
    const s = this.ui?.get('session');
    this.sessionReady = true;
    this.sessionPending = [];
    const save = () => { clearTimeout(this.sessionTimer); this.sessionTimer = setTimeout(() => this.saveSession(), 1000); };
    this.mixer.onState = save;
    this.engine.decks.forEach((d) => d.addEventListener('change', (e) => { if (['tempo', 'mode'].includes(e.detail)) save(); }));
    if (!s) return;
    this.mixer.restore(s.mixer);
    (s.decks ?? []).forEach((x, i) => {
      const d = this.engine.decks[i];
      if (!d || !x) return;
      if ([6, 10, 16, 100].includes(x.range)) d.setTempoRange(x.range);
      if (typeof x.tempo === 'number') d.setTempoPct(x.tempo);
      if (typeof x.quantize === 'boolean') d.quantize = x.quantize;
    });
  }

  /** Before the window closes: the session as it is now, and the library written to disk. */
  async flushForClose() {
    try { this.saveSession(); await this.library.saveNow({ whole: true }); } catch (err) { console.warn('save on close', err); }
  }

  saveSession() {
    if (!this.sessionReady || !this.ui) return;
    this.ui.set('session', {
      mixer: this.mixer.snapshot(),
      decks: this.engine.decks.map((d) => ({ tempo: d.tempoPct, range: d.tempoRange, quantize: d.quantize })), // no track: decks start empty
    });
  }

  /**
   * MASTER TEMPO of each deck is kept between launches (settings.keyLocks) and set back before a
   * controller connects, so its MT light shows it from the first pass.
   */
  keepKeyLocks() {
    const saved = this.library.settings.keyLocks ?? [];
    this.engine.decks.forEach((d, i) => {
      if (!!saved[i] !== d.keyLock) d.toggleKeyLock();
      d.addEventListener('change', (e) => {
        if (e.detail !== 'mode') return;
        const now = this.engine.decks.map((x) => x.keyLock);
        const before = this.library.settings.keyLocks ?? [];
        if (now.some((v, k) => v !== !!before[k])) this.library.setSetting('keyLocks', now);
      });
    });
  }

  // ---- loading & analysis ----------------------------------------------------------------------

  /** Stored analysis merged with the track's own grid/key (from xml import or edits). */
  deckAnalysis(track, stored) {
    if (!stored && !track.beatgrid) return stored;
    const beatgrid = track.beatgrid ?? stored?.beatgrid ?? null;
    const phrases = track.rbLead && stored?.phrases?.phrases ? { ...stored.phrases, phrases: phrasesOnGrid(stored.phrases.phrases, beatgrid) } : stored?.phrases;
    return { ...(stored ?? {}), beatgrid, key: track.key || stored?.key || '', ...(phrases ? { phrases } : {}) };
  }

  /**
   * Imported grids and cues put on the clock of the sound (shared/mp3-lead.js): 23 to 51 ms off, SYNC
   * showed the bars together and let the kicks flam. Once per track, as soon as its file can be read; a
   * track playing waits, its grid does not move under a synced deck.
   * @param {string[]} [ids] these tracks only (default: the collection)
   * @returns {Promise<number>} tracks moved
   */
  async alignImported(ids = null) {
    const lib = this.library;
    const todo = (ids ? ids.map((id) => lib.get(id)) : lib.all()).filter((t) => t && onTheirClock(t));
    let moved = 0; let seen = 0;
    for (let i = 0; i < todo.length; i += 60) {
      const part = todo.slice(i, i + 60);
      const clocks = await window.rb.clocks(part.map(({ id, path, beatgrid }) => ({ id, path, beatgrid })));
      for (const [k, { lead, ownGrid }] of clocks.entries()) {
        const t = lib.get(part[k].id);
        const decks = this.engine.decks.filter((d) => d.track?.id === t?.id);
        // file away, changed meanwhile, or playing: next time
        if (lead === null || t !== part[k] || decks.some((d) => d.playing)) continue;
        const fresh = lib.update(t.id, clockPatch(t, lead, { ownGrid }), { silent: true });
        for (const d of decks) d.updateTrack(fresh, this.deckAnalysis(fresh, d.analysis));
        seen++; if (lead) moved++;
      }
    }
    if (seen && !ids) lib.emit('tracks', {});
    return moved;
  }

  /** Tracks as the other DJ software must get them: times on its clock. */
  async forOtherSoftware(tracks) {
    const leads = await window.rb.leads(tracks.map((t) => t.path));
    return tracks.map((t, i) => toTheirClock(t, exportLead(t, leads[i])));
  }

  loadToFreeDeck(trackId) {
    const decks = this.visibleDecks();
    const target = decks.find((d) => !d.loaded) ?? decks.find((d) => !d.playing) ?? null;
    if (!target) { toast(tx('All decks are playing')); return; }
    this.loadTrack(target.index, trackId);
  }

  /**
   * What a track leaves behind (decoder, pictures) goes back to the system a moment after it left,
   * once nothing plays or loads: a pause of the window would show on a moving waveform.
   */
  tidyMemory() {
    clearTimeout(this.tidyTimer);
    if (typeof window.gc !== 'function') return;
    this.tidyTimer = setTimeout(() => {
      if (this.engine.decks.some((d) => d.playing || d.loading)) return;
      requestIdleCallback(() => { try { window.gc({ type: 'major', execution: 'async' }); } catch { /* the browser does it when it wants */ } }, { timeout: 2000 });
    }, 600);
  }

  /** Take the track off a deck: its sound, its stems and its waveform leave the memory. */
  ejectDeck(i) {
    const d = this.engine.decks[i];
    if (!d || (!d.track && !d.loading)) return false;
    // the load lock: a playing deck is not emptied by mistake
    if (d.playing && !this.library.settings.loadOnPlaying) { toast(tx`Deck ${i + 1} is playing: pause it to eject its track`, 3500); return false; }
    if (d.loading) { d.loadTurn = (d.loadTurn ?? 0) + 1; d.loading = false; d.loadInfo = null; } // a track on its way does not come back
    d.unload();
    d.emit('loading');
    this.tidyMemory();
    return true;
  }

  async loadTrack(deckIndex, trackId) {
    const deck = this.engine.decks[deckIndex];
    let track = this.library.get(trackId);
    if (!deck || !track) return;
    // Load lock (Preferences ▸ Decks & Mixer): by default a playing deck cannot be replaced by mistake.
    if (deck.playing && !this.library.settings.loadOnPlaying) { toast(tx`Deck ${deckIndex + 1} is playing — pause it first, or turn on "Load while playing" (deck menu ⋯)`, 4000); return; }
    deck.loading = true;
    // two tracks asked one after the other on the same deck: the last one asked wins, not the slowest to load
    const turn = deck.loadTurn = (deck.loadTurn ?? 0) + 1;
    const late = () => deck.loadTurn !== turn;
    const inTime = () => { if (late()) throw Object.assign(new Error('another track was asked'), { quiet: true }); };
    const meter = this.loadMeter(deck, track, late);
    try {
      if (onTheirClock(track)) { await this.alignImported([trackId]); track = this.library.get(trackId); }
      let stored = await window.rb.getAnalysis(trackId);
      meter.plan(stored ? { read: 0.2, decode: 0.4, prepare: 0.4 } : { read: 0.15, decode: 0.25, analyse: 0.3, prepare: 0.3 });
      meter.phase('read');
      // once read, the bar creeps while the decoder works (it reports no progress)
      let buffer = await this.analyzer.decode(track.path, { onRead: (f) => meter.set(f), onDecode: () => meter.phase('decode', 0) });
      inTime();
      if (!stored) {
        meter.phase('analyse', buffer.duration * 25);
        stored = await this.storeAnalysis(trackId, await this.analyzer.analyzeBuffer(buffer, this.analysisOptions(track)), buffer.duration);
      }
      meter.phase('prepare');
      const prepared = await deck.prepare(buffer, (f) => meter.set(f));
      inTime();
      if (deck.playing && !this.library.settings.loadOnPlaying) { // started meanwhile: the load lock applies
        toast(tx`Deck ${deckIndex + 1} is playing — pause it first, or turn on "Load while playing" (deck menu ⋯)`, 4000);
        throw Object.assign(new Error('playing'), { quiet: true });
      }
      const fresh = this.constantGridIfAsked(this.library.get(trackId));
      deck.setLoaded(fresh, prepared, this.deckAnalysis(fresh, stored));
      const reading = []; // what still needs the decoded sound
      // Phrases from an older analysis (counted a bar off on many tracks) are redone in the background;
      // phrases corrected by hand are kept.
      if (stored?.phrases && !stored.phrases.edited && stored.phrases.v !== PHRASES_VERSION && (fresh.beatgrid ?? stored.beatgrid)) {
        reading.push(this.refreshPhrases(trackId, buffer, fresh.beatgrid ?? stored.beatgrid));
      }
      if (stored && !Number.isFinite(stored.lufs)) reading.push(this.refreshLevel(trackId, buffer)); // analysed before 1.59
      // the deck has its own copy: no reason to keep twice the track in memory
      const decoded = buffer; buffer = null;
      Promise.allSettled(reading).then(() => { letGo(decoded); this.tidyMemory(); });
      if (fresh.missing) this.library.update(trackId, { missing: false });
      if (stored?.vocals) deck.vocals = stored.vocals;
      if (this.stemJobs.has(trackId)) window.rb.stems.listen(trackId); // being separated in the background: the deck hears what is still to come
      // Cached stems load in the background; the deck plays the original mix meanwhile.
      // With "Separate stems on load" (like Serato's "Analyze Stems on song load") new tracks start right away.
      window.rb.stems.meta(trackId, fresh.path).then(async (meta) => {
        if (!fresh.noStems && stemsFault(meta, waveformArrays(stored))) { // silent or saturated stems, made before 1.58.2
          toast(tx('The stems of this track had a fault, made by an earlier version: Reboxed is making them again'), 6000);
          if (await this.separateStems(trackId, { deck, quality: meta.quality === 'fast' ? undefined : 'hq' }) || deck.track?.id !== trackId) return null;
        }
        if (meta) return this.loadStemsInto(deck, meta);
        if (this.library.settings.stemsOnLoad && !this.library.get(trackId)?.noStems) return this.separateStems(trackId, { deck });
        return null;
      }).catch((err) => console.warn('stems', err));
    } catch (err) {
      if (!err.quiet) {
        console.error(err);
        toast(tx`Cannot load "${track.title}": ${errText(err)}`, 5000);
        this.library.update(trackId, { missing: true });
      }
    } finally {
      meter.end();
      if (!late()) deck.loading = false;
      this.browser.renderBody();
    }
  }

  /**
   * Progress of a deck's load, shown on that deck (deck.loadInfo, 'loading' event). Phases share the
   * bar; reading and preparing report their real progress, decoding and analysing (no progress
   * reported by the browser) creep toward their end at the pace they usually take.
   */
  loadMeter(deck, track, late = () => false) {
    let weights = { read: 0.2, decode: 0.4, prepare: 0.4 };
    let name = 'read'; let base = 0; let f = 0; let timer = null;
    const order = () => ['read', 'decode', 'analyse', 'prepare'].filter((k) => weights[k]);
    const show = () => {
      if (late()) return; // the bar belongs to the track asked after this one
      const pct = Math.min(1, base + (weights[name] ?? 0) * Math.min(1, f));
      deck.loadInfo = { track, phase: name, pct };
      deck.emit('loading');
    };
    const meter = {
      plan(w) { weights = w; show(); },
      set(x) { f = x; show(); },
      /** @param {string} phase @param {number} [expectMs] creep over about this long (0: from the file size) */
      phase(phase, expectMs) {
        clearInterval(timer); timer = null;
        base = order().slice(0, order().indexOf(phase)).reduce((a, k) => a + weights[k], 0);
        name = phase; f = 0; show();
        if (expectMs === undefined) return;
        const ms = expectMs || Math.max(400, (track.duration || 240) * 4);
        const t0 = performance.now();
        timer = setInterval(() => { f = 0.95 * (1 - Math.exp(-(performance.now() - t0) / ms)); show(); }, 80);
      },
      end() { clearInterval(timer); if (late()) return; deck.loadInfo = null; deck.emit('loading'); },
    };
    show();
    return meter;
  }

  /**
   * "Constant tempo" applies to tracks analysed earlier too: their grid is kept once made, so one made
   * in dynamic mode kept moving the BPM. Left alone: a locked grid, a track re-analysed in dynamic on
   * purpose, and an imported grid whose tempo really changes (made by hand, or a live recording):
   * that one is converted only on request (grid menu, Preferences > General).
   */
  constantGridIfAsked(t) {
    if (this.library.settings.analysisMode !== 'normal' || !t.beatgrid?.beats || t.gridLocked || t.dynamicGrid) return t;
    const { grid, drift } = constantFromBeats(t.beatgrid);
    if (t.source === 'rekordbox' && drift > 0.03) {
      toast(tx`"${t.title}": its imported grid has real tempo changes, so its BPM moves. To make it constant: grid button on the deck > Convert to constant grid`, 7000);
      return t;
    }
    return this.library.update(t.id, { beatgrid: grid, bpm: grid.bpm });
  }

  /** The phrases of a track, analysing it when needed (the whole analysis if it never had one). */
  async structureOf(trackId) {
    const t = this.library.get(trackId);
    if (!t?.path) return [];
    const buffer = await this.analyzer.decode(t.path);
    const stored = await window.rb.getAnalysis(trackId).catch(() => null);
    if (!stored) return (await this.storeAnalysis(trackId, await this.analyzer.analyzeBuffer(buffer, this.analysisOptions(t)), buffer.duration))?.phrases?.phrases ?? [];
    const grid = t.beatgrid ?? stored.beatgrid;
    if (!grid) return [];
    const { phrases } = await this.analyzer.phrasesFor(buffer, grid);
    if (!stored.phrases?.edited) await window.rb.putAnalysis(trackId, { ...stored, phrases });
    return phrases?.phrases ?? [];
  }

  /** Loudness and peak of a track analysed before 1.59: stored, and used at once by the decks that hold it, unless they play. */
  async refreshLevel(trackId, buffer) {
    try {
      const level = await measureLevel(buffer);
      const stored = await window.rb.getAnalysis(trackId);
      if (stored) await window.rb.putAnalysis(trackId, { ...stored, ...level });
      for (const d of this.engine.decks) {
        if (d.track?.id !== trackId) continue;
        d.analysis = { ...d.analysis, ...level };
        if (!d.playing) this.engine.setLevel(d.index, d.analysis);
      }
    } catch (err) { console.warn('level', err); }
  }

  /** New phrase analysis on the track's own grid; stored and shown on the decks that hold the track. */
  async refreshPhrases(trackId, buffer, grid) {
    try {
      const { phrases } = await this.analyzer.phrasesFor(buffer, grid);
      const stored = await window.rb.getAnalysis(trackId);
      if (!stored || stored.phrases?.edited) return;
      await window.rb.putAnalysis(trackId, { ...stored, phrases });
      const t = this.library.get(trackId);
      for (const d of this.engine.decks) if (d.track?.id === trackId) d.analysed(t, this.deckAnalysis(t, { ...d.analysis, phrases }));
    } catch (err) { console.warn('phrases', err); }
  }

  /** Once, for a collection analysed by the engine before: it can be analysed again. */
  tellNewEngine() {
    const s = this.library.settings;
    if (s.engineTold === GRID_ENGINE) return;
    this.library.setSetting('engineTold', GRID_ENGINE);
    if (s.analysisAgain || !this.library.all().some((t) => t.analyzed && t.beatgrid && t.gridEngine !== GRID_ENGINE)) return;
    const note = toast(tx('New analysis engine: tempo, bar 1.1 and phrases are right far more often. '), 25000);
    note.append(h('button.dbtn.small', { onclick: () => { note.remove(); askAnalysis(this); } }, tx('Analyze the collection again…')));
  }

  /** Every variable grid becomes constant (Preferences > General). Locked grids stay. */
  makeAllGridsConstant() {
    let n = 0;
    for (const t of this.library.all()) {
      if (!t.beatgrid?.beats || t.gridLocked) continue;
      const { grid } = constantFromBeats(t.beatgrid);
      const fresh = this.library.update(t.id, { beatgrid: grid, bpm: grid.bpm, dynamicGrid: false }, { silent: true });
      for (const d of this.engine.decks) if (d.track?.id === t.id) d.updateTrack(fresh, this.deckAnalysis(fresh, d.analysis));
      n++;
    }
    if (n) this.library.emit('tracks', {});
    return n;
  }

  /** Options for the analysis worker; a track's own grid (xml import, edits, lock) is kept. */
  analysisOptions(track) {
    const s = this.library.settings;
    const mode = this.modeOverride.get(track?.id) ?? (track?.dynamicGrid ? 'dynamic' : s.analysisMode);
    this.modeOverride.delete(track?.id);
    return { bpmRange: s.bpmRange, mode, fixedGrid: (this.again.has(track?.id) ? null : track?.beatgrid) ?? null };
  }

  async storeAnalysis(trackId, result, duration) {
    // Phrases corrected by hand survive a new analysis.
    const before = await window.rb.getAnalysis(trackId).catch(() => null);
    if (before?.phrases?.edited) result = { ...result, phrases: before.phrases };
    const t = this.library.get(trackId);
    const again = this.again.delete(trackId);
    if (again && t?.gridLocked) result = { ...result, beatgrid: t.beatgrid, phrases: before?.phrases ?? null }; // locked meanwhile
    await window.rb.putAnalysis(trackId, result);
    if (t) {
      const wf = waveformArrays(result);
      const patch = { analyzed: true, key: ((t.source === 'rekordbox' || t.mashup) && t.key) || result.key || t.key, duration: duration || t.duration, features: result.features, ...(result.quality !== undefined ? { quality: result.quality } : {}),
        ...(wf ? { wavePreview: wavePreview(wf) } : {}) };
      if (result.beatgrid && !t.gridLocked && (again || !t.beatgrid)) { patch.beatgrid = result.beatgrid; patch.bpm = result.beatgrid.bpm; patch.gridEngine = GRID_ENGINE; }
      // Intelligent cue creation (Preferences > Analysis), never overwriting the DJ's cues.
      if (this.library.settings.autoCues && result.phrases?.phrases?.length && !t.cues?.length) {
        patch.cues = createCues(result.phrases, toBeatgrid(patch.beatgrid ?? t.beatgrid), t.cues ?? []);
      }
      const fresh = this.library.update(trackId, patch);
      // Decks holding this track pick up the new grid/phrases immediately.
      for (const d of this.engine.decks) if (d.track?.id === trackId) d.analysed(fresh, this.deckAnalysis(fresh, { ...d.analysis, ...result }));
      // a download waiting to be checked by ear against the collection
      this.downloads?.analysed?.(trackId);
    }
    return result;
  }

  /**
   * Browser Preview column for a track analysed before 1.18: the small waveform is made from its
   * stored analysis, a few at a time (rows on screen ask for it).
   */
  fillPreview(trackId) {
    this.previewQueue ??= new Set();
    if (this.previewQueue.has(trackId) || this.previewTried?.has(trackId)) return;
    this.previewQueue.add(trackId);
    if (this.previewRunning) return;
    this.previewRunning = true;
    this.previewTried ??= new Set();
    (async () => {
      while (this.previewQueue.size) {
        const id = this.previewQueue.values().next().value;
        this.previewQueue.delete(id);
        this.previewTried.add(id);
        try {
          const wf = waveformArrays(await window.rb.getAnalysis(id));
          if (wf) this.library.update(id, { wavePreview: wavePreview(wf) });
        } catch { /* no stored analysis: the cell stays empty */ }
      }
      this.previewRunning = false;
    })();
  }

  /**
   * The real quality of tracks analysed before 1.61.5 (where their highs stop). Rows on screen ask for
   * theirs: only while nothing plays, the last ones shown first. asked: from the menu, all of them.
   */
  checkQuality(ids, { asked = false } = {}) {
    this.qualityTried ??= new Set(); this.qualityQueue ??= [];
    const fresh = ids.filter((id) => { const t = this.library.get(id); return t && !t.missing && (asked || (t.quality === undefined && !this.qualityTried.has(id))); });
    if (!fresh.length) return;
    fresh.forEach((id) => this.qualityTried.add(id));
    if (asked) { this.qualityQueue.unshift(...fresh); this.qualityAsked = new Set([...(this.qualityAsked ?? []), ...fresh]); toast(tx`Checking the quality of ${fresh.length} track(s)…`); }
    else {
      this.qualityQueue.push(...fresh);
      // scrolled past: they ask again when they come back
      const own = this.qualityQueue.filter((id) => !this.qualityAsked?.has(id));
      if (own.length > 60) { const old = new Set(own.slice(0, own.length - 60)); old.forEach((id) => this.qualityTried.delete(id)); this.qualityQueue = this.qualityQueue.filter((id) => !old.has(id)); }
    }
    if (!this.qualityRunning) this.runQuality();
  }

  async runQuality() {
    this.qualityRunning = true;
    let fakes = 0; let done = 0;
    while (this.qualityQueue.length) {
      const id = this.qualityQueue.shift(); const asked = !!this.qualityAsked?.delete(id);
      await this.quietTurn();
      while (!asked && !this.qualityAsked?.size && (this.analyzing || this.engine.decks.some((d) => d.playing || d.loading))) await new Promise((r) => setTimeout(r, 1000));
      const t = this.library.get(id);
      if (!t) continue;
      try {
        const fresh = this.library.update(id, { quality: await this.analyzer.qualityOf(t.path) });
        if (asked) { done++; if (realQuality(fresh).state === 'fake') fakes++; }
      } catch (err) { console.warn('quality', err.message); }
      if (asked && !this.qualityAsked.size) { this.notices.add('quality', tx`Quality checked: ${fakes} of ${done} track(s) are below the bitrate they show`, fakes ? 'fake320' : null); toast(tx`Quality checked: ${fakes} of ${done} track(s) are below the bitrate they show`, 9000); fakes = 0; done = 0; }
    }
    this.qualityRunning = false;
  }

  /**
   * Imports bring the bitrate the other software wrote down (32 kbps for many variable bitrate files):
   * it is read once in the files themselves.
   */
  async readBitrates() {
    const lib = this.library; let changed = 0;
    const todo = lib.all().filter((t) => t.source === 'rekordbox' && !t.bitrateRead && !t.missing);
    for (let i = 0; i < todo.length; i += 40) {
      await this.quietTurn();
      const part = todo.slice(i, i + 40);
      for (const [k, bitrate] of (await window.rb.readBitrates(part.map((t) => t.path))).entries()) {
        if (!bitrate || lib.get(part[k].id)?.path !== part[k].path) continue;
        lib.update(part[k].id, { bitrate, bitrateRead: true }, { silent: true }); changed++;
      }
    }
    if (changed) lib.emit('tracks', {});
    return changed;
  }

  /** Stop the check asked from the menu. */
  stopQuality() { this.qualityQueue = []; this.qualityAsked?.clear(); }

  /** Deck/browser action: add phrase-based cues to a track (keeps existing hot cue slots). */
  async createCuesFor(trackId) {
    const t = this.library.get(trackId);
    const stored = await window.rb.getAnalysis(trackId);
    if (!t || !stored?.phrases?.phrases?.length) { toast(tx('No phrase analysis for this track yet (analyze it first)')); return; }
    const cues = createCues(this.deckAnalysis(t, stored).phrases, toBeatgrid(t.beatgrid ?? stored.beatgrid), t.cues ?? []);
    const added = cues.length - (t.cues?.length ?? 0);
    this.library.update(trackId, { cues });
    toast(added ? tx`${added} cue(s) created from phrases` : tx('Cues already present'));
  }

  analyzeTracks(ids) {
    const queued = new Set(this.queue);
    for (const id of ids) if (!queued.has(id)) this.queue.push(id);
    this.analyzeTotal = (this.analyzeTotal ?? 0) + ids.length;
    this.runQueue();
  }

  /**
   * Background work waits its turn: while a deck loads it waits, and while one plays it leaves a
   * pause between tracks, so the processor stays with the sound.
   */
  async quietTurn() {
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    for (let k = 0; k < 600 && this.engine.decks.some((d) => d.loading); k++) await wait(100);
    if (this.engine.decks.some((d) => d.playing)) await wait(1500);
  }

  /** Whose is the grid of each of these tracks (shared/analyse-again.js), a few files at a time. */
  async gridOwners(tracks) {
    const out = [];
    for (let i = 0; i < tracks.length; i += 40) {
      out.push(...await window.rb.gridOwners(tracks.slice(i, i + 40).map(({ id, beatgrid, gridLocked, gridEngine, rbLead, source }) => ({ id, beatgrid, gridLocked, gridEngine, rbLead, source }))));
    }
    return out;
  }

  /**
   * New grids for these tracks; each one keeps its own until the new one is there.
   * @param {{run?: {imported: boolean}|null}} [o] run: the whole collection, taken up again at the next start
   */
  async analyzeAgain(ids, { run = null } = {}) {
    if (!ids.length) { toast(tx('Nothing to analyze again')); return; }
    await window.rb.keepCopy('before-analysis').catch((err) => console.warn('copy', err));
    if (run) this.library.setSetting('analysisAgain', run);
    for (const id of ids) this.again.add(id);
    this.analyzeTracks(ids);
  }

  /** The analysis of the whole collection goes on where Reboxed was closed. */
  async resumeAnalysis() {
    const run = this.library.settings.analysisAgain;
    if (!run || this.analyzing) return;
    const ids = toAnalyse(await this.gridOwners(this.library.all().filter((t) => !t.missing)), run);
    if (ids.length) this.analyzeAgain(ids, { run }); else this.library.setSetting('analysisAgain', null);
  }

  /** Forget the tracks that wait; what is analysed stays. */
  stopAnalysis() {
    for (const id of this.queue) this.again.delete(id); // the ones at work finish
    this.queue.length = 0;
    if (this.library.settings.analysisAgain) this.library.setSetting('analysisAgain', null);
  }

  async runQueue() {
    if (this.analyzing) return;
    this.analyzing = true;
    let done = 0; const since = performance.now(); const running = new Set();
    const busy = (id = null) => this.engine.decks.some((d) => (d.playing || d.loading) && (!id || d.track?.id === id));
    // two at a time on a fast computer, when no deck needs it
    const lanes = () => ((navigator.hardwareConcurrency ?? 4) >= 8 && !this.engine.compactPcm && !busy() ? 2 : 1);
    const one = async (id) => {
      let t = this.library.get(id);
      if (!t) return;
      await this.quietTurn();
      try {
        if (onTheirClock(t)) { await this.alignImported([id]); t = this.library.get(id); }
        const { duration, ...result } = await this.analyzer.analyzePath(t.path, this.analysisOptions(t));
        await this.storeAnalysis(id, result, duration);
      } catch (err) {
        console.warn('analysis failed', t.path, err);
        this.again.delete(id);
        this.library.update(id, { missing: /Cannot read/.test(err.message) });
      }
    };
    while (this.queue.length || running.size) {
      while (this.queue.length && running.size < lanes()) {
        const id = this.queue.shift();
        // a deck plays it: its grid does not move under the sound
        if (this.again.has(id) && busy(id)) { this.queue.push(id); await new Promise((r) => setTimeout(r, 1000)); continue; }
        done++;
        const each = (performance.now() - since) / Math.max(1, done - 1); const left = this.queue.length;
        this.browser.setStatus(tx`Analyzing ${done}/${done + left}: ${this.library.get(id)?.title ?? ''}` + (done > 5 && left > 20 ? ` · ${tx`about ${longTime((left * each) / 1000)} left`}` : ''));
        const p = one(id).finally(() => running.delete(p));
        running.add(p);
      }
      if (running.size) await Promise.race(running);
    }
    this.analyzing = false;
    this.analyzeTotal = 0;
    if (this.library.settings.analysisAgain) this.library.setSetting('analysisAgain', null);
    this.browser.setStatus(done ? tx`Analysis finished (${done} track${done > 1 ? 's' : ''})` : '');
  }

  // ---- import / export -------------------------------------------------------------------------

  /** @returns {Promise<string[]>} ids of the tracks added */
  async importPaths(paths) {
    if (!paths.length) return [];
    const off = window.rb.onScanProgress((d, n) => this.browser.setStatus(tx`Reading tags ${d}/${n}`));
    try {
      const results = await window.rb.scanPaths(paths);
      const added = this.library.addScanned(results);
      this.browser.setStatus(tx`${added.length} track(s) added`);
      // Stems already there (beside the track, or in the stems folder): the track joins the Stems list.
      for (const id of added) {
        const t = this.library.get(id);
        const m = t && await window.rb.stems.meta(id, t.path).catch(() => null);
        if (m && m.format !== 'pcm') this.library.update(id, { stems: m.quality === 'hq' ? 'hq' : 'fast' }, { silent: true });
      }
      toast(tx`${added.length} track(s) added to the collection`);
      if (added.length && this.library.settings.autoAnalyze) this.analyzeTracks(added);
      return added;
    } finally { off(); }
  }

  async importFolder() { this.importPaths(await window.rb.openFolder()); }
  async importFiles() { this.importPaths(await window.rb.openFiles('audio')); }

  /** File > Import from rekordbox: the import tool (preview, playlists, merge rules, moved files). */
  importXml(file = null) { return openRekordboxImport(this, file); }

  async exportXml() {
    const path = await window.rb.saveFileDialog('collection.xml', 'xml');
    if (!path) return;
    // Intelligent playlists are exported as their current contents (rekordbox.xml has no smart nodes).
    const resolve = (nodes) => nodes.map((n) => (n.type === 'folder' ? { ...n, children: resolve(n.children) }
      : n.type === 'smart' ? { type: 'playlist', name: n.name, trackIds: this.library.rowsFor(n.id).map((r) => r.track.id) } : n));
    try {
      const tracks = await this.forOtherSoftware(this.library.all());
      await window.rb.writeFile(path, exportRekordboxXml({ tracks, playlists: resolve(this.library.playlists) }, { productVersion: await window.rb.version() }));
    } catch (err) {
      // never silent: say why the file is not there
      toast(tx`Export failed: ${errText(err)}`, 9000);
      return;
    }
    const t = toast(tx`Collection exported (${this.library.tracks.size} tracks): ${path}`, 9000);
    t.append(' ', h('button.dbtn.small', { onclick: () => window.rb.showItem(path) }, tx('Show')));
  }

  async exportM3u(node) {
    const path = await window.rb.saveFileDialog(`${node.name}.m3u8`, 'm3u8');
    if (!path) return;
    const lines = ['#EXTM3U', ...node.trackIds.map((id) => this.library.get(id)).filter(Boolean)
      .flatMap((t) => [`#EXTINF:${Math.round(t.duration ?? 0)},${t.artist ? `${t.artist} - ` : ''}${t.title}`, t.path])];
    try { await window.rb.writeFile(path, `${lines.join('\n')}\n`); } catch (err) {
      toast(tx`Export failed: ${errText(err)}`, 9000);
      return;
    }
    toast(tx`Playlist exported: ${path}`, 6000);
  }

  /** Rekordbox import: its library read straight on this computer, then the same tool as for an XML. */
  async importDjLibrary() {
    const status = toast(tx('Reading the library of your other DJ software…'), 600000);
    let parsed;
    try { parsed = await window.rb.djlib.read(); } catch (err) { toast(errText(err), 8000); return null; } finally { status.remove(); }
    for (const t of parsed.tracks) { t.beatgrid = Beatgrid.fromMarkers(t.markers, t.duration)?.toJSON() ?? null; delete t.markers; }
    return openRekordboxImport(this, null, parsed);
  }

  /** Marks the tracks whose file is gone (in red). One check at a time; the number of missing files. */
  checkMissing() {
    this.missingCheck ??= (async () => {
      const tracks = this.library.all();
      const ok = await window.rb.existsMany(tracks.map((t) => t.path));
      let n = 0; let changed = false;
      tracks.forEach((t, i) => {
        if (!ok[i]) n++;
        if (!!t.missing !== !ok[i] && this.library.get(t.id)?.path === t.path) { this.library.update(t.id, { missing: !ok[i] }, { silent: true }); changed = true; }
      });
      if (changed) { this.browser.refreshRows(); this.browser.updateAnalyze(); }
      return n;
    })().finally(() => { this.missingCheck = null; });
    return this.missingCheck;
  }

  installFileDrop() {
    // Everything dropped on the window is handled here: files are imported, a YouTube / SoundCloud
    // link opens in the download window, anything else is ignored (never loaded in the window).
    window.addEventListener('dragover', (e) => {
      if (e.defaultPrevented) return; // a drop zone (playlist, deck…) handles it
      e.preventDefault();
      e.dataTransfer.dropEffect = e.dataTransfer.types.includes('Files') || e.dataTransfer.types.includes('text/uri-list') ? 'copy' : 'none';
    });
    window.addEventListener('drop', (e) => {
      if (e.defaultPrevented) return;
      e.preventDefault();
      if (!e.dataTransfer.files.length) {
        const url = (e.dataTransfer.getData('text/uri-list') || e.dataTransfer.getData('text/plain') || '').split(/\r?\n/).find((l) => l && !l.startsWith('#'))?.trim();
        if (url && platformOf(url)) { this.downloads.link = url; this.downloads.open('link'); }
        return;
      }
      const paths = [...e.dataTransfer.files].map((f) => window.rb.pathForFile(f)).filter(Boolean);
      const xml = paths.find((p) => p.toLowerCase().endsWith('.xml'));
      const rbxd = paths.find((p) => p.toLowerCase().endsWith('.rbxd'));
      if (rbxd) {
        openRbxdImport(this, { file: rbxd });
      } else if (xml) {
        this.importXml(xml);
      } else {
        this.importPaths(paths);
      }
    });
  }

  // ---- sampler ---------------------------------------------------------------------------------

  /**
   * PADS (64-pad sampler, instrument, light show, Launchpad X) is an extension, turned on in
   * Preferences > Mods / Plugins. Off by default; on for libraries that already used it.
   */
  get padsEnabled() {
    const s = this.library.settings;
    return s.extensions?.pads ?? !!(s.padKits || s.showPads);
  }

  setPadsEnabled(on) {
    this.library.setSetting('extensions', { ...(this.library.settings.extensions ?? {}), pads: !!on });
    this.padsBtn.hidden = !on;
    if (on) this.midi?.rebind?.();
    else { this.togglePads(false); this.midi?.dropLaunchpads?.(); }
  }

  /** PADS panel shown / hidden (on: force). */
  togglePads(on = this.padView.el.hidden) {
    if (on && !this.padsEnabled) return;
    this.padView.show(on);
    this.padsBtn.classList.toggle('on', on);
    document.body.classList.toggle('pads-open', on);
    if (!!this.library.settings.showPads !== on) {
      this.library.settings = { ...this.library.settings, showPads: on };
      this.library.scheduleSave();
    }
  }

  /** Launchpad CAPTURE / pad menu: the deck loop into a pad. */
  capturePad(i = null) { return this.padView.capture(i); }

  /** A Launchpad X came or went: the panel shows it (PADS is opened from the top bar). */
  onPadControllerChange() {
    this.padView.refresh();
  }

  toggleSampler() {
    this.samplerView.el.hidden = !this.samplerView.el.hidden;
    this.samplerBtn.classList.toggle('on', !this.samplerView.el.hidden);
    this.library.settings = { ...this.library.settings, showSampler: !this.samplerView.el.hidden };
    this.library.scheduleSave();
  }

  async restoreSampler() {
    const cfg = this.library.settings.sampler ?? [];
    await Promise.all(cfg.map(async (s, i) => {
      if (!s?.path) return;
      try {
        const buffer = await this.analyzer.decode(s.path);
        this.sampler.setSlot(i, { ...s, buffer });
      } catch { /* file moved: leave the slot empty */ }
    }));
  }

  async loadSamplerSlot(i, trackId) {
    const t = this.library.get(trackId);
    if (!t) return;
    try {
      const buffer = await this.analyzer.decode(t.path);
      this.sampler.setSlot(i, { name: t.title, path: t.path, bpm: t.beatgrid?.bpm ?? t.bpm ?? 0, buffer, mode: buffer.duration < 20 ? 'oneshot' : 'loop' });
    } catch (err) {
      toast(tx`Cannot load sample: ${errText(err)}`);
    }
  }

  /** A sample as a WAV file in the library's samples folder. */
  async writeSampleFile(name, chans, sr) {
    const { userData } = await window.rb.paths();
    const path = `${userData}\\samples\\${String(name).replace(/[\\/:*?"<>|]/g, '_')}-${Date.now()}.wav`;
    await window.rb.writeFile(path, encodeWav(chans, sr));
    return path;
  }

  /**
   * What a capture takes from a deck: its active loop, else a loop of the chosen size starting on
   * the closest beat (what AUTO BEAT LOOP would set). Null when nothing is loaded.
   */
  captureRange(d) {
    if (!d?.loaded) return null;
    if (d.loop) return { start: d.loop.start, end: d.loop.end, beats: d.loop.beats };
    const bg = d.bg;
    const beats = d.beatLoopSize;
    const pos = d.position();
    const start = bg ? Math.max(0, bg.snap(pos, Math.min(1, beats))) : pos;
    const end = Math.min(d.duration, bg ? bg.timeOf(bg.indexAt(start) + beats) : start + beats * (d.period || 0.5));
    return end - start > 0.01 ? { start, end, beats } : null;
  }

  /**
   * Audio of [start, end) on a deck as it is heard: with stems, only the audible parts (at their
   * level); otherwise the track. Returns {chans, sr, parts} (parts: stem labels or null).
   */
  async deckAudio(d, start, end) {
    const gains = d.stemsReady ? d.stemGains : null;
    const partial = gains && gains.some((g) => g < 0.999);
    if (partial && d.stemMeta) {
      const meta = d.stemMeta;
      const sr = meta.rate;
      const a = Math.max(0, Math.round(start * sr)); const n = Math.max(1, Math.round((end - start) * sr));
      const chans = [new Float32Array(n), new Float32Array(n)];
      for (let k = 0; k < 4; k++) {
        if (gains[k] < 1e-3) continue;
        const pcm = await readStem(meta, meta.stems[k]);
        const g = gains[k] / 32768;
        for (let i = 0; i < n && 2 * (a + i) + 1 < pcm.length; i++) { chans[0][i] += pcm[2 * (a + i)] * g; chans[1][i] += pcm[2 * (a + i) + 1] * g; }
      }
      const parts = ['DRUMS', 'BASS', 'INST', 'VOCAL'].filter((_, k) => gains[k] >= 1e-3);
      return { chans, sr, parts };
    }
    if (partial) toast(tx('Stems are still being separated: the full mix was captured'), 4000);
    const full = await this.analyzer.decode(d.track.path);
    const sr = full.sampleRate;
    const a = Math.round(start * sr); const b = Math.round(end * sr);
    const chans = Array.from({ length: Math.min(2, full.numberOfChannels) }, (_, c) => full.getChannelData(c).slice(a, b));
    return { chans, sr, parts: null };
  }

  /**
   * Save a deck's loop (see captureRange) as a WAV sample, in `slot` or the first free slot.
   * With stems, only the audible stems are captured.
   * @param {number} deckIndex
   * @param {number|null} [slot]
   */
  async captureLoop(deckIndex, slot = null) {
    const d = this.engine.decks[deckIndex];
    const range = this.captureRange(d);
    if (!range) { toast(tx('Load a track first')); return null; }
    if (slot === null) slot = this.sampler.slots.findIndex((s) => !s.buffer);
    if (slot < 0) { toast(tx('Sampler is full')); return null; }
    this.capturing ??= new Set();
    if (this.capturing.has(slot)) return null; // a capture into this slot is already running
    this.capturing.add(slot);
    try {
      const { chans, sr, parts } = await this.deckAudio(d, range.start, range.end);
      const beats = range.beats ? `${Math.round(range.beats * 100) / 100}b` : 'loop';
      const name = `${d.track.title} ${beats}${parts ? ` ${parts.join('+')}` : ''}`;
      const path = await this.writeSampleFile(name, chans, sr);
      const buffer = new AudioBuffer({ numberOfChannels: chans.length, length: chans[0].length, sampleRate: sr });
      chans.forEach((c, i) => buffer.copyToChannel(c, i));
      this.sampler.setSlot(slot, { name, path, bpm: d.originalBpm, buffer, mode: 'loop' });
      toast(tx`${d.loop ? tx('Loop') : `${fmtLoopBeats(range.beats)} beats`} captured to sampler slot ${slot + 1}${parts ? ` (${parts.join(' + ')})` : ''}`);
      return slot;
    } catch (err) {
      toast(tx`Capture failed: ${errText(err)}`, 5000);
      return null;
    } finally {
      this.capturing.delete(slot);
    }
  }

  /**
   * Sampler slot pressed: a loaded slot plays; an empty one captures from `deck`, else the deck
   * with a loop (master first), else the master / a playing deck at the chosen loop size.
   */
  async samplerPress(i, deck = null) {
    if (this.sampler.slots[i].buffer) { this.sampler.trigger(i); return; }
    const decks = [deck, this.engine.masterDeck, ...this.visibleDecks().filter((d) => d.playing), ...this.visibleDecks()].filter((d) => d?.loaded);
    const src = deck?.loaded ? deck : decks.find((d) => d.loop) ?? decks[0];
    if (!src) { toast(tx('Load a track on a deck, then click an empty sampler slot to capture its loop (or drop a track on the slot)'), 5000); return; }
    await this.captureLoop(src.index, i);
  }

  /** A deck's pad page was changed on screen: connected controllers follow (pads, LEDs). */
  onPadModeChange(i, mode) {
    for (const driver of this.midi?.controllers?.values() ?? []) driver.followMode?.(i, mode);
  }

  /** PAD FX (held): slot of PAD_FX on deck i's channel while pressed. */
  padFxPress(i, slot, press) {
    const unit = this.padFx[i];
    if (!press) { if (unit.held === slot) { unit.setOn(false); unit.held = null; this.deckViews[i]?.renderPads(); } return; }
    const [effect, beats, depth] = PAD_FX[slot] ?? PAD_FX[0];
    unit.setEffect(effect);
    unit.setBeats(beats);
    unit.setDepth(depth);
    unit.setOn(true);
    unit.held = slot;
    this.deckViews[i]?.renderPads();
  }

  /** Export a sampler slot as a WAV file chosen by the user. */
  async saveSample(i) {
    const s = this.sampler.slots[i];
    if (!s.buffer) return;
    const file = await window.rb.saveFileDialog(`${s.name || `sample ${i + 1}`}.wav`.replace(/[\\/:*?"<>|]/g, '_'), 'wav');
    if (!file) return;
    const chans = Array.from({ length: s.buffer.numberOfChannels }, (_, c) => s.buffer.getChannelData(c));
    await window.rb.writeFile(file, encodeWav(chans, s.buffer.sampleRate));
    toast(tx`Sample saved: ${file}`);
  }

  async editSample(i) { return editSample(this, i); }

  ejectSample(i) { this.sampler.clear(i); }

  // ---- deck menu: instant doubles, eject, capture -------------------------------------------

  deckMenu(e, i) {
    const d = this.engine.decks[i];
    const others = this.visibleDecks().filter((x) => x !== d && x.loaded);
    const r = e.currentTarget.getBoundingClientRect();
    contextMenu(r.left, r.bottom, [
      ...others.map((o) => ({ label: tx`Instant Double from Deck ${o.index + 1}`, disabled: d.playing, action: () => this.instantDouble(o.index, i) })),
      ...(others.length ? ['-'] : []),
      { label: d.loop ? tx('Capture loop to sampler') : tx`Capture ${fmtLoopBeats(d.beatLoopSize)} beats to sampler`, disabled: !d.loaded, action: () => this.captureLoop(i) },
      { label: tx('Create cues from phrases'), disabled: !d.loaded, action: () => this.createCuesFor(d.track.id) },
      // Every phrase of the track at once (also: right-click the waveform for one phrase).
      { label: 'Phrases', disabled: !d.loaded || !d.analysis?.phrases?.phrases?.length, submenu: [
        { label: tx('Shift all phrases ← 1 bar'), action: () => this.setPhrases(d, shiftPhrases(d.analysis.phrases.phrases, -4 * d.period)) },
        { label: tx('Shift all phrases → 1 bar'), action: () => this.setPhrases(d, shiftPhrases(d.analysis.phrases.phrases, 4 * d.period)) },
        { label: tx('Shift all phrases ← 1 beat'), action: () => this.setPhrases(d, shiftPhrases(d.analysis.phrases.phrases, -d.period)) },
        { label: tx('Shift all phrases → 1 beat'), action: () => this.setPhrases(d, shiftPhrases(d.analysis.phrases.phrases, d.period)) },
        '-',
        { label: tx('Back to the analysed phrases'), disabled: !d.analysis?.phrases?.edited, action: () => this.resetPhrases(d) },
      ] },
      { label: tx('DRUM SWAP slots…'), action: () => this.openDrumSwapEditor(i) },
      ...(!this.library.settings.showMixPoint ? [] : ['-',
      { label: tx('Set MIX IN at play head'), disabled: !d.loaded, action: () => d.setMixPoint('mixin') },
      { label: tx('Set MIX OUT at play head'), disabled: !d.loaded, action: () => d.setMixPoint('mixout') },
      { label: tx('Clear mix points'), disabled: !d.mixPoint('mixin') && !d.mixPoint('mixout'), action: () => d.setCues(d.track.cues.filter((c) => c.kind !== 'mixin' && c.kind !== 'mixout')) }]),
      '-',
      { label: tx('Eject'), disabled: !d.loaded || d.playing, action: () => this.ejectDeck(i) },
      '-',
      { label: tx('Load while playing (all decks)'), checked: !!this.library.settings.loadOnPlaying, action: () => this.toggleLoadOnPlaying() },
    ]);
  }

  /** Load lock on / off: may a track be loaded onto a playing deck (also Preferences ▸ Decks & Mixer). */
  toggleLoadOnPlaying() {
    const on = !this.library.settings.loadOnPlaying;
    this.library.setSetting('loadOnPlaying', on);
    toast(on ? tx('Load while playing: on — a playing deck can take another track') : tx('Load while playing: off — pause a deck to load it (load lock)'), 4000);
  }

  /** Load the same track on `to` at the same position, tempo and play state as `from`. */
  async instantDouble(fromIdx, toIdx) {
    const from = this.engine.decks[fromIdx];
    const to = this.engine.decks[toIdx];
    if (!from.track || (to.playing && !this.library.settings.loadOnPlaying)) return;
    await this.loadTrack(toIdx, from.track.id);
    to.setTempoRange(from.tempoRange);
    to.setTempoPct(from.tempoPct);
    if (to.keyLock !== from.keyLock) to.toggleKeyLock();
    to.seek(from.position());
    if (from.playing) to.play();
  }

  // ---- stems -----------------------------------------------------------------------------------

  installStems() {
    /** trackId -> {quality, state: 'queued'|'running', done, total, started} */
    this.stemJobs = new Map();
    this.stemOrder = []; // waiting track ids, in order
    this.stemBatch = new StemBatch(this); // the whole list, in the background
    this.stemBatch.addEventListener('change', () => { this.browser.refreshStemsBtn(); this.stemQueueView?.renderBatch(); this.refreshStemStatus(); });
    const decksFor = (id) => this.engine.decks.filter((d) => d.track?.id === id);
    window.rb.stems.on('stems:job', (id, quality, phase, done, total) => {
      const job = this.stemJobs.get(id);
      if (job && phase === 'start' && job.quality === quality) { job.state = 'running'; job.started = performance.now(); }
      // every block is there (and playable): the stem files are being written
      if (job && phase === 'saving' && job.quality === quality) Object.assign(job, { state: 'running', saving: true, done, total });
      this.onStemsChange();
    });
    // Progressive results: each finished block goes straight into the decks holding the track.
    window.rb.stems.on('stems:block', (id, quality, start, length, pcm, env, done, total) => {
      const job = this.stemJobs.get(id);
      if (job && job.quality === quality) Object.assign(job, { state: 'running', done, total });
      if (pcm) for (const d of decksFor(id)) { // no sound: no deck had the track
        // An HQ pass over existing stems overwrites them block by block (no re-init, no gap).
        if (!d.stemFrames || (!d.stemsReady && !d.stemsComplete)) {
          if (!d.stemInitFor || d.stemInitFor !== `${id}|${quality}`) { d.initStems(total, 44100, quality); d.stemInitFor = `${id}|${quality}`; }
        }
        d.patchStems(start, pcm.map((a) => a.slice()), env, quality);
      }
      this.onStemsChange();
    });
    window.rb.stems.on('stems:fallback', (id, ep, quality) => {
      toast(tx`Stem separation on the GPU (${ENGINE_NAMES[ep] ?? ep}) failed — retrying on the CPU`, 6000);
      // Auto never picks this engine again for this model on this computer.
      const bench = { ...(this.library.settings.stemsBench ?? {}) };
      if (quality) { bench[quality] = { ...(bench[quality] ?? {}), [ep]: 'crash' }; this.library.setSetting('stemsBench', bench); }
    });
  }

  /** Refresh every stems indicator (decks, global bar, browser column). */
  onStemsChange(now = false) {
    // progress at most ~8 times a second; a job that ends (now) is shown at once
    if (now) { clearTimeout(this.stemTimer); cancelAnimationFrame(this.stemRaf); this.stemTimer = this.stemRaf = null; this.paintStems(); return; }
    if (this.stemTimer || this.stemRaf) return;
    const wait = Math.max(0, 120 - (performance.now() - (this.stemPainted ?? 0)));
    this.stemTimer = setTimeout(() => { this.stemTimer = null; this.stemRaf = requestAnimationFrame(() => { this.stemRaf = null; this.paintStems(); }); }, wait);
  }

  paintStems() {
    this.stemPainted = performance.now();
    // a track that left the queue repaints its decks once more
    const ids = new Set([...this.stemJobs.keys(), ...(this.stemShown ?? [])]);
    this.stemShown = new Set(this.stemJobs.keys());
    this.engine.decks.forEach((d) => { if (d.track && ids.has(d.track.id)) d.emit('stems'); });
    this.refreshStemStatus();
    this.browser.refreshStemCells?.();
    this.stemQueueView?.render();
  }

  /**
   * A track's singing for the AI lyrics sync, as 16 kHz mono: its vocals stem when it has stems (the
   * recogniser hears the words much better without the music), else the whole track.
   */
  async voiceForAi(t) {
    const meta = await window.rb.stems.meta(t.id, t.path).catch(() => null);
    if (meta?.stems?.includes('vocals')) {
      try {
        const pcm = await readStem(meta, 'vocals');
        const n = pcm.length >> 1;
        const buf = new AudioBuffer({ numberOfChannels: 1, length: Math.max(1, n), sampleRate: meta.rate });
        const ch = buf.getChannelData(0);
        for (let i = 0; i < n; i++) ch[i] = (pcm[2 * i] + pcm[2 * i + 1]) / 65536;
        return { samples: await to16k(buf), vocals: true };
      } catch (err) { console.warn('vocals stem', err); }
    }
    return { samples: await to16k(await this.analyzer.decode(t.path)), vocals: false };
  }

  async loadStemsInto(deck, meta) {
    const trackId = deck.track?.id;
    // one stem after the other: four decodes at once took every core while the track already plays
    const pcm = [];
    for (const name of meta.stems) {
      const part = await readStem(meta, name);
      pcm.push(meta.v >= STEMS_VERSION ? part : takeOffsetOut16(part));
      if (deck.track?.id !== trackId) return; // another track was loaded meanwhile
    }
    deck.stemMeta = meta;
    const env = meta.env?.data?.map((b64) => { const s = atob(b64); const u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i); return u; });
    deck.stemEnvPps = meta.env?.pps ?? 150;
    deck.setStems(pcm, meta.rate, meta.vocals ?? [], { quality: meta.quality ?? 'hq', env });
  }

  /** Engine for a stem model: the one chosen in Preferences ▸ Stems, or with Auto the fastest measured here. */
  stemEngine(quality) {
    const s = this.library.settings;
    return pickEngine(s.stemsProvider ?? 'auto', s.stemsBench?.[quality]);
  }

  /**
   * Time every engine on the installed models (Preferences ▸ Stems ▸ Test). Results are kept and
   * used by Auto. onResult(quality, ep, result) after each measurement.
   */
  async benchStemEngines(onResult, { seconds } = {}) {
    const status = await window.rb.stems.status();
    const nvidia = await window.rb.nvidia.status().catch(() => ({ installed: false }));
    const engines = STEM_ENGINES.filter((ep) => ep !== 'cuda' || nvidia.installed);
    const bench = { ...(this.library.settings.stemsBench ?? {}) };
    for (const q of ['fast', 'hq']) {
      if (!status.models[q]) continue;
      bench[q] = {};
      for (const ep of engines) {
        const r = await window.rb.stems.bench(q, ep, seconds);
        bench[q][ep] = r.crashed ? 'crash' : r.speed ?? 'error';
        onResult?.(q, ep, bench[q][ep]);
      }
    }
    bench.date = new Date().toISOString();
    this.library.setSetting('stemsBench', bench);
    return bench;
  }

  /** Make sure a stem model is installed; FAST (79 MB) downloads on demand. */
  async ensureStemModel(quality) {
    const status = await window.rb.stems.status();
    if (status.models[quality]) return true;
    if (quality === 'hq') { toast(tx('The HQ stem model is not installed (Preferences > Stems)'), 6000); return false; }
    const t = toast(tx('Downloading the FAST stem model (79 MB)…'), 600000);
    const off = window.rb.stems.on('stems:download', (_q, got, total) => { t.textContent = tx`Downloading the FAST stem model… ${Math.round((got / total) * 100)}%`; });
    try { await window.rb.stems.download('fast'); return true; } catch (err) { toast(tx`Download failed: ${errText(err)}`, 6000); return false; } finally { off(); t.remove(); }
  }

  /** Stem file format from the settings. */
  stemsFormat() { return stemsFormat(this.library.settings); }

  /**
   * Separate a track into 4 stems (cached). Results stream into the decks from the play head.
   * quality: 'fast' | 'hq'; settings 'auto' = FAST now, HQ upgrade in the background.
   * Jobs wait in Reboxed's own queue (app.stemOrder): a track is decoded only when its turn comes
   * near, and the queue can be sorted, reordered or cut (ui/stem-queue.js). `urgent` (a deck asked)
   * goes first, `background` (the whole list, stem-batch.js) last. Answers the stems' meta, or null
   * (failed / removed from the queue).
   */
  async separateStems(trackId, { quality, urgent = true, background = false, deck: from = null } = {}) {
    const t = this.library.get(trackId);
    const mode = this.library.settings.stemsQuality ?? 'auto';
    const q = quality ?? (mode === 'hq' ? 'hq' : 'fast');
    const existing = this.stemJobs.get(trackId);
    if (!t) return null;
    if (t.noStems) { if (urgent) toast(tx`"${t.title ?? ''}" is marked without stems (Track information)`, 4000); return null; }
    // HQ stems are never replaced by FAST ones
    if (q === 'fast' && t.stems === 'hq' && !existing) return window.rb.stems.meta(trackId, t.path).catch(() => null);
    if (existing && existing.quality === q) {
      // asked again from a deck: it jumps the queue
      if (urgent && existing.state === 'queued') { this.stemOrder = [trackId, ...this.stemOrder.filter((x) => x !== trackId)]; existing.urgent = true; existing.background = false; existing.deck = from ?? existing.deck; this.pumpStems(); this.onStemsChange(); }
      else if (urgent && existing.background) { Object.assign(existing, { urgent: true, background: false }); window.rb.stems.listen(trackId, true); }
      return existing.promise;
    }
    if (!(await this.ensureStemModel(q))) return null;
    if (this.stemJobs.has(trackId)) {
      if (this.stemJobs.get(trackId).quality === q) return this.stemJobs.get(trackId).promise; // asked twice at the same moment
      this.removeStemJob(trackId); // another quality asked: this one wins
    }
    const job = { quality: q, state: 'queued', done: 0, total: 1, urgent, background, deck: from, added: (this.stemSeq = (this.stemSeq ?? 0) + 1) };
    job.promise = new Promise((resolve) => { job.finish = resolve; });
    this.stemJobs.set(trackId, job);
    // a deck first, then what is asked by hand, then the background
    const after = background ? -1 : this.stemOrder.findIndex((id) => this.stemJobs.get(id)?.background);
    this.stemOrder.splice(urgent ? 0 : after < 0 ? this.stemOrder.length : after, 0, trackId);
    this.pumpStems();
    this.onStemsChange();
    return job.promise;
  }

  /** Hand the next jobs to the stem engine: the one running and one ready behind it (an urgent one at once). */
  pumpStems() {
    this.stemSent ??= 0;
    while (this.stemOrder.length && (this.stemSent < 2 || this.stemJobs.get(this.stemOrder[0])?.urgent)) {
      const id = this.stemOrder.shift();
      const job = this.stemJobs.get(id);
      if (!job) continue;
      this.stemSent++;
      job.state = 'preparing';
      this.runStemJob(id, job).finally(() => { this.stemSent--; this.pumpStems(); });
    }
  }

  /** Take a track out of the stem queue (running: it stops). */
  removeStemJob(trackId) {
    const job = this.stemJobs.get(trackId);
    if (!job) return;
    this.stemOrder = this.stemOrder.filter((x) => x !== trackId);
    job.cancelled = true;
    if (job.state === 'queued') { this.stemJobs.delete(trackId); job.finish(null); this.stemBatch.result(trackId, { cancelled: true }); } else window.rb.stems.cancel(trackId);
    this.onStemsChange();
  }

  /** Every waiting track out of the queue, in one go. */
  clearStemQueue() { for (const id of [...this.stemOrder]) this.removeStemJob(id); }

  /** A track to the stem engine, piece by piece: 80 MB in one go held the window (main/stems.js). */
  async feedStems(id, left, right, stop = () => false) {
    const pace = new Pacer({ slice: 4 });
    for (let at = 0; at < left.length && !stop(); at += STEM_SLICE) {
      await window.rb.stems.feed(id, left.length, at, left.slice(at, at + STEM_SLICE), right.slice(at, at + STEM_SLICE));
      await pace.breathe();
    }
  }

  /**
   * Delete the stems of tracks (their files, wherever they are); a separation running or waiting for
   * them stops first. A deck already playing one keeps its stems until the track is loaded again.
   */
  async deleteStems(ids, { ask = true } = {}) {
    const list = ids.map((id) => this.library.get(id)).filter((t) => t && (t.stems || this.stemJobs.has(t.id)));
    if (!list.length) { toast(tx('These tracks have no stems')); return 0; }
    if (ask && !(await confirmDialog(tx('Delete the stems'), list.length === 1
      ? tx`Delete the stems of "${list[0].title ?? ''}"? You can separate them again later.`
      : tx`Delete the stems of ${list.length} tracks? You can separate them again later.`))) return 0;
    let done = 0;
    for (const t of list) {
      const job = this.stemJobs.get(t.id);
      if (job) { this.removeStemJob(t.id); await job.promise?.catch(() => null); }
      try {
        await window.rb.stems.remove(t.id, t.path);
        this.library.update(t.id, { stems: null });
        done++;
      } catch (err) { toast(tx`Could not delete the stems of ${t.title ?? ''}: ${err.message ?? err}`, 5000); }
    }
    this.onStemsChange(true);
    if (done) toast(tx`Stems deleted (${done} track(s))`, 2500);
    return done;
  }

  /** Tracks that need no stems: nothing makes them any more (whole list, loading, downloads). Stems already made stay. */
  setNoStems(ids, on) {
    for (const id of ids) {
      this.library.update(id, { noStems: on || undefined });
      if (on) this.removeStemJob(id);
    }
    this.onStemsChange(true);
  }

  /** Delete tracks for real: out of the collection, their file and their stems off the disk. Answers how many. */
  async deleteTracksAndFiles(ids) {
    const playing = new Set(this.engine.decks.filter((d) => d.playing).map((d) => d.track?.id));
    const list = [...new Set(ids)].map((id) => this.library.get(id)).filter((t) => t && !playing.has(t.id));
    if (list.length < new Set(ids).size) toast(tx('A track that is playing is not deleted'), 4000);
    if (!list.length) return 0;
    const ok = await modal(tx('Delete the track and its file'), h('div.transfer', {},
      h('p', {}, list.length === 1 ? tx('This track leaves the collection and the playlists, and its file and stems are deleted from the disk:') : tx`These ${list.length} tracks leave the collection and the playlists, and their files and stems are deleted from the disk:`),
      h('div.transfer-list', {}, list.map((t) => h('div', { title: t.path }, `${t.artist ? `${t.artist} — ` : ''}${t.title}`, h('span.dim', {}, `  ${t.path}`))))),
    [{ label: tx('Delete'), value: true }, { label: tx('Cancel'), primary: true, value: false }]);
    if (!ok) return 0;
    const gone = new Set(await deleteForReal(list.map((t) => t.path)));
    const done = list.filter((t) => gone.has(t.path));
    for (const t of done) {
      const job = this.stemJobs.get(t.id);
      if (job) { this.removeStemJob(t.id); await job.promise?.catch(() => null); }
      if (t.stems || job) await window.rb.stems.remove(t.id, t.path).catch((err) => console.warn('stems', err));
    }
    if (!done.length) return 0;
    this.library.removeTracks(done.map((t) => t.id));
    this.downloads.forget(done.map((t) => t.path));
    this.onStemsChange(true);
    toast(tx`${done.length} track(s) deleted, with their files`, 3000);
    return done.length;
  }

  /** New order of the waiting jobs (track ids); the ones already handed to the engine keep theirs. */
  reorderStems(ids) {
    const waiting = new Set(this.stemOrder);
    const next = ids.filter((id) => waiting.has(id));
    this.stemOrder = [...next, ...this.stemOrder.filter((id) => !next.includes(id))];
    this.onStemsChange();
  }

  async runStemJob(trackId, job) {
    const q = job.quality;
    const mode = this.library.settings.stemsQuality ?? 'auto';
    const t = this.library.get(trackId);
    let meta = null;
    try {
      if (!t) return null;
      const decoded = await this.analyzer.decode(t.path);
      if (job.cancelled) throw new Error('cancelled');
      const len = Math.ceil(decoded.duration * 44100);
      const off = new OfflineAudioContext({ numberOfChannels: 2, length: len, sampleRate: 44100 });
      const src = off.createBufferSource();
      src.buffer = decoded; src.connect(off.destination); src.start();
      const r44 = await off.startRendering();
      if (job.cancelled) throw new Error('cancelled');
      // Start where the music is: the play head of a deck holding this track.
      const holders = this.engine.decks.filter((d) => d.track?.id === trackId);
      const deck = job.deck?.track?.id === trackId ? job.deck : holders.find((d) => d.playing) ?? holders[0];
      const startSample = deck ? Math.floor(deck.position() * 44100) : 0;
      job.state = 'waiting';
      this.onStemsChange();
      await this.feedStems(trackId, r44.getChannelData(0), r44.getChannelData(1), () => job.cancelled);
      if (job.cancelled) throw new Error('cancelled');
      meta = await window.rb.stems.separate(trackId, {
        quality: q, ep: this.stemEngine(q), startSample, urgent: job.urgent, background: job.background,
        quiet: !this.engine.decks.some((d) => d.track?.id === trackId), trackPath: t.path, ...this.stemsFormat(),
      });
      const stored = (await window.rb.getAnalysis(trackId)) ?? {};
      await window.rb.putAnalysis(trackId, { ...stored, vocals: meta.vocals });
      this.library.update(trackId, { stems: q === 'hq' || t.stems === 'hq' ? 'hq' : 'fast' });
      for (const d of this.engine.decks) {
        if (d.track?.id !== trackId) continue;
        d.stemInitFor = null;
        // A deck that got the track mid-way missed early blocks: take the complete result from the cache.
        if (d.stemCoverage() < 0.999) { await this.loadStemsInto(d, meta); continue; }
        d.stemMeta = meta;
        d.stemsComplete = true;
        d.stemQuality = q;
        d.vocals = meta.vocals ?? d.vocals;
      }
      this.browser.setStatus(tx`Stems ready (${q.toUpperCase()}): ${t.title}`);
      return meta;
    } catch (err) {
      if (/cancelled/.test(String(err?.message ?? err))) job.cancelled = true;
      job.error = err;
      // in the background nobody waits for it: the failures are told together, at the end
      if (!job.cancelled && !this.stemBatch.running.has(trackId)) { toast(tx`Stem separation failed: ${errText(err)}`, 6000); this.notices.add('stem-error', tx`Stem separation failed: ${t.title ?? ''}`, 'stems'); }
      meta = null;
      return null;
    } finally {
      if (this.stemJobs.get(trackId) === job) this.stemJobs.delete(trackId);
      this.stemBatch.result(trackId, { meta, error: job.error, cancelled: !!job.cancelled });
      for (const d of this.engine.decks) if (d.track?.id === trackId && meta === null) d.stemInitFor = null;
      this.onStemsChange(true);
      job.finish(meta);
      // AUTO: FAST first for immediate use, then upgrade to HQ quietly if the model is there.
      if (meta && q === 'fast' && mode === 'auto' && (await window.rb.stems.status()).models.hq) this.separateStems(trackId, { quality: 'hq', urgent: false });
      this.onStemsChange();
    }
  }

  /** DOWNLOAD button badge: running downloads (with progress), else new releases to look at. */
  /** Licence status: beta / trial pill (days left), thank-you note when the beta ends, activation dialog when it is over. */
  applyLicense(st) {
    this.license = st;
    this.trialPill.hidden = st.mode !== 'trial' && st.mode !== 'beta';
    if (!this.trialPill.hidden) this.trialPill.textContent = tx`${st.mode === 'beta' ? 'Beta' : tx('Trial')} · ${st.daysLeft} day${st.daysLeft > 1 ? 's' : ''}`;
    this.trialPill.title = st.mode === 'beta' ? tx('Open beta: free until its end date (Preferences > About)') : tx('Free trial: activate a licence in Preferences > About');
    if (st.mode === 'beta' && [14, 7, 3, 1].includes(st.daysLeft)) this.notices.add('beta', tx`The open beta ends in ${st.daysLeft} day(s): beta testers get a free key.`, 'about');
    if (st.mode === 'expired') openLicenseGate(this, st);
  }

  refreshUpdatePill() {
    const info = this.updateInfo;
    this.updatePill.hidden = !info?.newer;
    if (!info?.newer) { if (info) this.notices.drop('update'); return; }
    this.updatePill.textContent = tx`⬆ Update ${info.latest}`;
    this.notices.add('update', tx`Reboxed ${info.latest} is available`, 'update');
  }

  refreshDownloadStatus() {
    if (!this.dlBadge) return;
    const dl = this.downloads;
    const active = [...dl.jobs.values()].filter((j) => ['queued', 'starting', 'downloading', 'converting'].includes(j.state));
    if (active.length) {
      const pct = Math.round(active.reduce((a, j) => a + (j.pct ?? 0), 0) / active.length);
      this.dlBadge.textContent = `${active.length} · ${pct}%`;
      this.dlBadge.className = 'dl-badge busy';
    } else if (dl.newCount) {
      this.dlBadge.textContent = tx`${dl.newCount} new`;
      this.dlBadge.className = 'dl-badge new';
    }
    this.dlBadge.hidden = !active.length && !dl.newCount;
  }

  /** Global-bar indicator: running job progress and queue length. */
  refreshStemStatus() {
    if (!this.stemStatus) return;
    const jobs = [...this.stemJobs.entries()];
    const running = jobs.find(([, j]) => j.state === 'running');
    this.stemStatus.hidden = jobs.length === 0;
    if (!jobs.length) return;
    const [id, j] = running ?? jobs.find(([, x]) => x.state !== 'queued') ?? jobs[0];
    const pct = j.total > 1 ? Math.round((j.done / j.total) * 100) : 0;
    const held = j.background && this.stemBatch.hushed;
    const eta = j.started && j.done > 0 && !j.saving && !j.background ? ((performance.now() - j.started) / j.done) * (j.total - j.done) / 1000 : null;
    const batch = this.stemBatch.state();
    const others = jobs.filter(([, x]) => !x.background).length - (j.background ? 0 : 1);
    const state = `${j.quality.toUpperCase()} ${held ? tx('Paused') : running ? `${pct}%` : 'queued'}`;
    put(this.stemStatus.querySelector('.ss-text'), state);
    const more = [
      j.saving && !held ? tx('Saving') : '', this.library.get(id)?.title ?? '', eta && eta > 1 ? `${Math.ceil(eta)} s` : '', others > 0 ? `+${others}` : '', batch ? `${batch.made} / ${batch.total}` : '',
    ].filter(Boolean).join(' · ');
    put(this.stemStatus.querySelector('.ss-more'), more);
    // the bar shows what fits: the whole line is in the tooltip
    this.stemStatus.title = `STEMS · ${state}${more ? ` · ${more}` : ''}\n${tx('Stem separation: click for the queue (sort, reorder, remove)')}`;
    this.stemStatus.style.setProperty('--p', `${pct}%`);
  }

  /**
   * Groove Circuit / parts work on stems. When a deck has none yet, start separating them (FAST,
   * from the play head, like rekordbox's real-time separation): usable after a couple of seconds.
   * @returns {boolean} stems ready now
   */
  ensureStems(d) {
    if (d?.stemsReady) return true;
    const job = d?.track && this.stemJobs.get(d.track.id);
    if (d?.track && (!job || job.background)) {
      this.separateStems(d.track.id, { deck: d });
      if (!this.library.get(d.track.id)?.noStems) toast(tx`Deck ${d.index + 1}: separating stems…`, 2500);
    }
    return false;
  }

  /** DRUM CAPTURE loops survive restarts: WAV files in userData/groove, indexed in the settings. */
  installGroovePersistence() {
    this.groove.forEach((g, i) => g.addEventListener('capture', async (e) => {
      const { bank, slot } = e.detail;
      const s = g.slots[bank][slot];
      try {
        const { userData } = await window.rb.paths();
        const file = `${userData}/groove/deck${i + 1}-${'AB'[bank]}${slot + 1}.wav`;
        await window.rb.writeFile(file, encodeWav([s.buffer.getChannelData(0), s.buffer.getChannelData(1)], s.buffer.sampleRate));
        const saved = { ...(this.library.settings.grooveCaptures ?? {}) };
        saved[`${i}:${bank}:${slot}`] = { file, bpm: s.bpm, bars: s.bars, name: s.name, gain: s.gain };
        this.library.setSetting('grooveCaptures', saved);
        // The capture replaces what the editor had put in this slot (built-in loop, file, empty).
        const slots = { ...(this.library.settings.grooveSlots ?? {}) };
        delete slots[`${i}:${bank}:${slot}`];
        this.library.setSetting('grooveSlots', slots);
      } catch (err) { console.warn('drum capture not saved', err); }
    }));
    const loadFile = (i, bank, slot, m) => fetch(mediaUrl(m.file))
      .then((r) => (r.ok ? r.arrayBuffer() : null))
      .then((buf) => buf && this.engine.ctx.decodeAudioData(buf))
      .then((buffer) => { if (buffer) this.groove[i]?.store(bank, slot, { buffer, bpm: m.bpm, bars: m.bars, name: m.name, gain: m.gain, file: m.file }); })
      .catch(() => { /* file moved or deleted: the built-in loop stays */ });
    for (const [k, m] of Object.entries(this.library.settings.grooveCaptures ?? {})) {
      const [i, bank, slot] = k.split(':').map(Number);
      loadFile(i, bank, slot, m);
    }
    // Slots changed in the DRUM SWAP editor: another built-in loop, an audio file, or empty.
    for (const [k, m] of Object.entries(this.library.settings.grooveSlots ?? {})) {
      const [i, bank, slot] = k.split(':').map(Number);
      const g = this.groove[i];
      if (!g) continue;
      if (m.empty) g.eject(bank, slot);
      else if (m.builtin !== undefined) { g.setBuiltin(bank, slot, m.builtin); if (m.gain !== undefined) g.setSlotGain(bank, slot, m.gain); }
      else if (m.file) loadFile(i, bank, slot, m);
    }
  }

  /** DRUM CAPTURE: store bars of the deck's drum stem into a DRUM SWAP slot (default: the next free one). */
  async drumCapture(i, slot) {
    const d = this.engine.decks[i];
    if (!d.stemMeta) { toast(tx('Separate stems first (they are needed to capture the drums)')); this.ensureStems(d); return -1; }
    const got = this.groove[i].capture(await readStem(d.stemMeta, 'drums'), d.stemMeta.rate, slot);
    toast(got >= 0 ? tx`Drums captured to ${'AB'[this.groove[i].bank]}${got + 1} (${this.groove[i].captureBars * 4} beats)` : tx('Nothing to capture here'));
    return got;
  }

  /** DRUM SWAP slot editor of deck i. */
  openDrumSwapEditor(i) { return openDrumSwapEditor(this, i); }

  /** Remember what a DRUM SWAP slot holds (built-in loop, file, capture, empty) across restarts. */
  saveGrooveSlot(i, bank, slot) {
    const key = `${i}:${bank}:${slot}`;
    const s = this.groove[i].slots[bank][slot];
    const slots = { ...(this.library.settings.grooveSlots ?? {}) };
    const captures = { ...(this.library.settings.grooveCaptures ?? {}) };
    if (s === null) { slots[key] = { empty: true }; delete captures[key]; }
    else if (s.builtin !== undefined) { slots[key] = { builtin: s.builtin, gain: s.gain }; delete captures[key]; }
    else if (s.file) { slots[key] = { file: s.file, bpm: s.bpm, bars: s.bars, name: s.name, gain: s.gain }; delete captures[key]; }
    else { delete slots[key]; if (captures[key]) captures[key] = { ...captures[key], gain: s.gain }; } // a capture (its WAV is saved on capture)
    this.library.setSetting('grooveSlots', slots);
    this.library.setSetting('grooveCaptures', captures);
  }

  /** A controller was (dis)connected: select its sound card if its plugin declares one ("audio"). */
  async onControllerChange(driver) {
    const audio = driver?.plugin?.audio;
    if (!audio?.device) return;
    const s = this.library.settings;
    if (s.controllerAudioAuto === false) return;
    const name = driver.plugin.name ?? driver.device;
    const devices = await this.engine.outputDevices().catch(() => []);
    const dev = devices.find((x) => x.label.toLowerCase().includes(audio.device.toLowerCase()));
    if (!dev) { toast(tx`${name}: its sound card was not found — choose the output in Preferences > Audio output`, 6000); return; }
    const layout = audio.layout === 'quad' ? 'quad' : 'stereo';
    try {
      await this.engine.setMasterDevice(dev.deviceId);
      this.engine.setOutputLayout(layout);
      this.library.setSetting('masterDevice', dev.deviceId);
      this.library.setSetting('outputLayout', layout);
      toast(`${layout === 'quad' ? tx`${name} audio: master on outputs 1/2, headphones on 3/4` : tx`${name} audio: master output`}${s.masterCopyDevice ? '' : tx(' · to hear it on the computer too: Preferences > Audio')}`, 6000);
    } catch (err) {
      toast(tx`${name} audio: ${errText(err)}`, 6000);
    }
  }

  // ---- Mix Point Link --------------------------------------------------------------------------

  /** Mix Point Link is an option (Preferences > Decks & Mixer): its button shows only when it is on. */
  refreshMixPoint() {
    const s = this.library.settings;
    this.mplBtn.hidden = !s.showMixPoint;
    this.mplBtn.classList.toggle('on', !!(s.showMixPoint && s.mixPointLink));
  }

  /** When a playing deck crosses its MIX OUT, start a paused deck from its MIX IN, synced. */
  mixPointTick() {
    const decks = this.visibleDecks();
    decks.forEach((d, i) => {
      const pos = d.position();
      const prev = this.lastPos[i] ?? pos;
      this.lastPos[i] = pos;
      if (!this.library.settings.showMixPoint || !this.library.settings.mixPointLink || this.automix.active || !d.playing) return;
      const out = d.mixPoint('mixout');
      if (!out || !(prev < out.start && pos >= out.start)) return;
      // Prefer the partner deck (1<->2, 3<->4), then any other ready deck.
      const ready = (o) => o && o !== d && o.loaded && !o.playing && o.mixPoint('mixin');
      const partner = decks[i ^ 1];
      const target = ready(partner) ? partner : decks.find(ready);
      if (!target) return;
      this.engine.setMasterDeck(d.index);
      target.seek(target.mixPoint('mixin').start);
      if (!target.sync) target.toggleSync();
      target.play();
      toast(tx`Mix Point Link: Deck ${target.index + 1} started from MIX IN`);
    });
  }

  // ---- automix ---------------------------------------------------------------------------------

  automixMenu(e) {
    const r = e.currentTarget.getBoundingClientRect();
    const a = this.automix;
    const save = (patch) => {
      a.settings = { ...a.settings, ...patch };
      this.library.setSetting('automix', a.settings);
    };
    contextMenu(r.left, r.bottom + 2, [
      a.active
        ? { label: tx('Stop Automix'), action: () => a.stop() }
        : { label: tx('Start Automix with the current list'), action: () => {
          const rows = this.browser.rows;
          if (!rows.length) { toast(tx('The current list is empty')); return; }
          const from = Math.max(0, this.browser.anchor ?? 0);
          // a playlist saved from an AI set replays Gemini's transitions
          const node = this.library.findNode(this.browser.source)?.node;
          if (node?.type === 'playlist' && mixFromJson(node.mix)) { this.playSavedSet(node, from); return; }
          a.start(rows.map((x) => x.track.id), from);
        } },
      a.active ? null : { label: tx('Start AI Automix'), action: () => this.startAiAutomix() },
      a.active ? null : { label: tx('AI Automix: keep the list order'), checked: !!a.settings.aiKeepOrder, action: () => save({ aiKeepOrder: !a.settings.aiKeepOrder }) },
      this.lastAiSet ? { label: tx('Save the AI set as a playlist…'), action: () => this.saveAiSet() } : null,
      '-',
      { label: tx('Transitions'), submenu: [
        { label: tx('Automatic: on the 32-beat blocks'), hint: tx('Leaves where a part ends, comes in on a drop, swaps the basses on the beat'), checked: a.settings.blocks !== false, action: () => save({ blocks: true }) },
        ...[4, 8, 16, 32].map((b) => ({ label: tx`Crossfade of ${b} beats`, checked: a.settings.blocks === false && a.settings.mixBeats === b, action: () => save({ mixBeats: b, blocks: false }) }))] },
      a.settings.blocks === false ? null : { label: tx('Each track plays'), submenu: [['whole', tx('Up to its last drop')], [180, tx('About 3 minutes')], [120, tx('About 2 minutes')], [90, tx('About 1 min 30')]]
        .map(([v, label]) => ({ label, checked: (a.settings.play ?? 'whole') === v, action: () => save({ play: v }) })) },
      { label: tx('Repeat'), checked: a.settings.repeat, action: () => save({ repeat: !a.settings.repeat }) },
      { label: tx('Shuffle'), checked: a.settings.shuffle, action: () => save({ shuffle: !a.settings.shuffle }) },
    ]);
  }

  /**
   * AI Automix: Gemini plans the set from the list shown (order, exit and entry points, length and
   * technique of each transition), then the Automix plays it. Only names, BPM, keys and cue times are sent.
   */
  /** Who answers AI requests: Gemini (key) or the user's own agent through the MCP server. */
  aiName() { return this.library.settings.aiProvider === 'agent' ? tx('Your AI agent') : 'Gemini'; }

  askAi(prompt, { kind = 'ask', title = 'AI request' } = {}) {
    return this.library.settings.aiProvider === 'agent' ? this.agent.ask(prompt, { kind, title }) : window.rb.ai.ask(prompt);
  }

  async startAiAutomix() {
    const rows = this.browser.rows;
    if (!rows.length) { toast(tx('The current list is empty')); return; }
    const from = Math.max(0, this.browser.anchor ?? 0);
    const tracks = rows.slice(from, from + 40).map((x) => x.track);
    const keepOrder = !!this.automix.settings.aiKeepOrder;
    const wait = toast(tx`${this.aiName()} is planning the mix of ${tracks.length} track(s)…`, 600000);
    let plan;
    try {
      // the phrases of each track (intro, verse, chorus, outro… with their bars), from its analysis;
      // tracks never analysed for their structure are analysed now (once, kept for next time)
      const analyses = [];
      for (const [k, t] of tracks.entries()) {
        let phrases = this.deckAnalysis(t, await window.rb.getAnalysis(t.id).catch(() => null))?.phrases?.phrases ?? [];
        if (!phrases.length) {
          wait.textContent = tx`Reading the structure of the tracks (intro, chorus, outro…) ${k + 1}/${tracks.length}…`;
          phrases = await this.structureOf(t.id).catch((err) => { console.warn('phrases', err); return []; });
        }
        analyses.push({ phrases });
      }
      wait.textContent = tx`${this.aiName()} is planning the mix of ${tracks.length} track(s)…`;
      const answer = await this.askAi(automixPrompt(tracks, { keepOrder, analyses }), { kind: 'automix', title: tx`AI Automix of ${tracks.length} track(s)` });
      plan = parseAutomixPlan(answer, tracks, { keepOrder, beats: 32, analyses });
    } catch (err) {
      wait.remove();
      toast(tx`AI Automix: ${errText(err)}`, 8000);
      return;
    }
    wait.remove();
    if (!plan.understood) toast(tx`The answer of ${this.aiName()} was not understood: the list is mixed with the usual Automix.`, 6000);
    const ids = plan.order.map((i) => tracks[i].id);
    const byIds = new Map([...plan.transitions].map(([k, v]) => { const [i, j] = k.split('>').map(Number); return [`${tracks[i].id}>${tracks[j].id}`, v]; }));
    await this.automix.start(ids, 0, byIds);
    if (plan.understood) this.lastAiSet = { ids, plan: byIds };
    const first = plan.transitions.get(`${plan.order[0]}>${plan.order[1]}`);
    const note = toast(tx`AI Automix: ${ids.length} track(s) in the order ${this.aiName()} chose${first?.why ? ` · first transition: ${first.why}` : ''}`, 12000);
    if (plan.understood) note.append(' ', h('button.dbtn.small', { onclick: () => { note.remove(); this.saveAiSet(); } }, tx('Save this set')));
  }

  /**
   * Keep the last AI set as a playlist of the collection: its tracks in Gemini's order, and each
   * transition (exit, entry, length, technique) so that the Automix replays it the same way later.
   */
  async saveAiSet(name = null) {
    const set = this.lastAiSet;
    if (!set) { toast(tx('Start an AI Automix first')); return null; }
    const d = new Date();
    const def = tx`AI set ${d.toLocaleDateString()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    const title = name ?? await promptText(tx('Name of the playlist'), def);
    if (!title) return null;
    const node = this.library.createNode('playlist', title);
    this.library.addToPlaylist(node.id, set.ids);
    node.mix = { v: 1, created: Date.now(), transitions: mixToJson(set.plan) };
    this.library.emit('playlists');
    toast(tx`Playlist "${title}" saved with its ${set.ids.length - 1} transition(s): Automix on it replays them`, 5000);
    return node;
  }

  /** Play a playlist saved from an AI set: Automix with Gemini's transitions (pairs moved since then mix as usual). */
  async playSavedSet(node, from = 0) {
    const ids = node.trackIds.filter((id) => this.library.get(id));
    if (!ids.length) { toast(tx('The current list is empty')); return; }
    const plan = mixFromJson(node.mix);
    await this.automix.start(ids, Math.min(from, ids.length - 1), plan);
    const { kept, pairs } = mixCoverage(ids, plan);
    if (node.mix?.by === 'remashed') {
      toast(kept === pairs ? tx`Remashed set "${node.name}": ${pairs} transition(s) as prepared` : tx`Remashed set "${node.name}": ${kept} of ${pairs} transition(s) as prepared (the others were moved: usual Automix)`, 6000);
      return;
    }
    toast(kept === pairs
      ? tx`AI set "${node.name}": ${pairs} transition(s) as Gemini planned them`
      : tx`AI set "${node.name}": ${kept} of ${pairs} transition(s) as Gemini planned them (the others were moved: usual Automix)`, 6000);
  }

  refreshAutomix() {
    const a = this.automix;
    this.automixBtn.classList.toggle('on', a.active); this.automixBtn.classList.toggle('ai', !!(a.active && a.plan));
    const how = { drop: tx('drop'), swap: tx('drops exchanged'), blend: tx('long blend'), break: tx('into the break'), echo: tx('echo out') };
    const next = a.active && !a.mixing && a.auto?.plan ? ` · ${how[a.auto.plan.kind]} ${fmtTime(a.auto.plan.line.a)}` : '';
    this.automixStatus.textContent = a.active ? `${a.plan ? 'AI · ' : ''}${a.mixing ? tx('mixing → ') : ''}${a.index + 1}/${a.queue.length}${next}` : '';
    this.automixStatus.title = next ? tx('The next transition: how, and where in the track') : '';
  }

  // ---- beatgrid editing ------------------------------------------------------------------------

  /**
   * Beatgrid actions of a deck: the beatgrid menu, and the icon buttons the DJ pins on the deck bar
   * (between KEY SYNC and the beatgrid button, Settings: gridQuick).
   */
  gridActions(d) {
    const ready = d.loaded && d.grid;
    const g = d.grid;
    const locked = !!d.track?.gridLocked;
    const set = (make) => () => {
      if (!d.loaded || !d.grid) { toast(tx('Load an analyzed track first')); return; }
      if (d.track.gridLocked) { toast(tx('Beatgrid is locked')); return; }
      this.setTrackGrid(d, make(d.grid));
    };
    const off = !ready || locked;
    return [
      { id: 'downbeat', icon: 'grid-downbeat', label: tx('Set downbeat (bar start) at play head'), disabled: off, run: set((x) => setDownbeatAt(x, d.position())) },
      { id: 'bar1', icon: 'grid-downbeat', label: tx('Set bar 1.1 at play head'), disabled: !ready, run: () => this.setBar1(d) },
      { id: 'nudgeLeft', icon: 'grid-nudge-left', label: tx('Shift grid ← 10 ms'), disabled: off, run: set((x) => shiftGrid(x, -0.01)) },
      { id: 'nudgeRight', icon: 'grid-nudge-right', label: tx('Shift grid → 10 ms'), disabled: off, run: set((x) => shiftGrid(x, 0.01)) },
      { id: 'beatLeft', icon: 'grid-beat-left', label: tx('Shift grid ← 1 beat'), disabled: off, run: set((x) => shiftGrid(x, -d.period)) },
      { id: 'beatRight', icon: 'grid-beat-right', label: tx('Shift grid → 1 beat'), disabled: off, run: set((x) => shiftGrid(x, d.period)) },
      { id: 'double', icon: 'grid-double', label: 'BPM × 2', disabled: off, run: set((x) => doubleGrid(x)) },
      { id: 'half', icon: 'grid-half', label: 'BPM ÷ 2', disabled: off, run: set((x) => halveGrid(x)) },
      { id: 'bpmDown', icon: 'grid-bpm-down', label: 'BPM − 0.01', disabled: off || !!g?.beats, run: set((x) => ({ ...x, bpm: Math.round((x.bpm - 0.01) * 100) / 100 })) },
      { id: 'bpmUp', icon: 'grid-bpm-up', label: 'BPM + 0.01', disabled: off || !!g?.beats, run: set((x) => ({ ...x, bpm: Math.round((x.bpm + 0.01) * 100) / 100 })) },
      { id: 'tap', icon: 'grid-tap', label: tx('Tap tempo…'), disabled: off, run: () => { if (d.loaded && d.grid && !d.track.gridLocked) this.tapTempo(d); } },
      { id: 'constant', icon: 'grid-constant', label: tx('Convert to constant grid'), disabled: off || !g?.beats,
        run: set((x) => { this.library.update(d.track.id, { dynamicGrid: false }, { silent: true }); return constantFromBeats(x).grid; }) },
      { id: 'lock', icon: locked ? 'grid-unlock' : 'grid-lock', label: locked ? tx('Unlock beatgrid') : tx('Lock beatgrid'), disabled: !d.loaded,
        run: () => { if (!d.track) return; const l = !!d.track.gridLocked; this.library.update(d.track.id, { gridLocked: !l }); toast(l ? tx('Beatgrid unlocked') : tx('Beatgrid locked')); this.renderGridQuick(); } },
    ];
  }

  gridMenu(e, deckIndex) {
    const d = this.engine.decks[deckIndex];
    if (!d.loaded || !d.grid) { toast(tx('Load an analyzed track first')); return; }
    const g = d.grid;
    const locked = !!d.track.gridLocked;
    const reanalyze = async (mode) => {
      const t = this.library.update(d.track.id, { beatgrid: locked ? d.track.beatgrid : null, dynamicGrid: mode === 'dynamic' });
      this.modeOverride.set(t.id, mode);
      await window.rb.putAnalysis(t.id, null);
      this.analyzeTracks([t.id]);
      toast(tx`Re-analyzing (${mode === 'dynamic' ? 'dynamic' : 'normal'} grid)…`);
    };
    const pinned = this.library.settings.gridQuick ?? [];
    const actions = this.gridActions(d);
    // Every action can be dragged onto the deck bar (or ticked in "Buttons on the deck bar").
    const item = (a) => ({ label: a.label, icon: a.icon, disabled: a.disabled, action: a.run, drag: { type: GRID_BTN_TYPE, value: a.id } });
    const r = e.currentTarget.getBoundingClientRect();
    contextMenu(r.left, r.bottom, [
      { label: tx`${toBeatgrid(g).dynamic ? tx('Dynamic') : tx('Constant')} grid · ${g.bpm.toFixed(2)} BPM${locked ? tx(' · locked') : ''}`, disabled: true },
      '-',
      ...actions.filter((a) => a.id !== 'lock').map(item),
      '-',
      item(actions.find((a) => a.id === 'lock')),
      { label: tx('Re-analyze (normal grid)'), action: () => reanalyze('normal') },
      { label: tx('Re-analyze (dynamic grid)'), action: () => reanalyze('dynamic') },
      '-',
      { label: tx('Buttons on the deck bar'), submenu: [
        { label: tx('Drag onto the deck bar, or tick'), disabled: true },
        ...actions.map((a) => ({ label: a.label, icon: a.icon, checked: pinned.includes(a.id),
          action: () => this.setGridQuick(pinned.includes(a.id) ? pinned.filter((x) => x !== a.id) : [...pinned, a.id]) })),
      ] },
    ]);
  }

  setGridQuick(ids) {
    this.library.setSetting('gridQuick', [...new Set(ids)]);
    this.renderGridQuick();
  }

  /** The pinned beatgrid buttons on every deck bar (icons; drag to reorder, drag away or right-click to remove). */
  renderGridQuick() {
    const ids = this.library.settings.gridQuick ?? [];
    this.gridQuickBars?.forEach((bar, i) => {
      const d = this.engine.decks[i];
      const byId = new Map(this.gridActions(d).map((a) => [a.id, a]));
      bar.replaceChildren(...ids.filter((id) => byId.has(id)).map((id) => {
        const a = byId.get(id);
        const b = h('button.dbtn.small.icon-btn.gq-btn', { title: tx`${a.label} — drag to move, drag off the bar to remove`, draggable: true, dataset: { id }, disabled: a.disabled && id !== 'lock' && !d.loaded },
          icon(a.icon));
        b.onclick = () => this.gridActions(d).find((x) => x.id === id)?.run();
        b.addEventListener('dragstart', (e) => { e.dataTransfer.setData(GRID_BTN_TYPE, id); e.dataTransfer.effectAllowed = 'move'; document.body.classList.add('gq-dragging'); });
        b.addEventListener('dragend', (e) => {
          document.body.classList.remove('gq-dragging');
          if (e.dataTransfer.dropEffect === 'none') this.setGridQuick((this.library.settings.gridQuick ?? []).filter((x) => x !== id)); // dropped off the bar
        });
        b.addEventListener('contextmenu', (e) => { e.preventDefault(); contextMenu(e.clientX, e.clientY, [{ label: tx('Remove from the deck bar'), action: () => this.setGridQuick(ids.filter((x) => x !== id)) }]); });
        return b;
      }));
      bar.classList.toggle('empty', !bar.children.length);
    });
  }

  /** Drop zone of the pinned beatgrid buttons on a deck bar: a dropped action goes where it falls. */
  gridQuickBar() {
    const bar = h('div.grid-quick', { title: tx('Beatgrid buttons: drag them here from the beatgrid menu') });
    const at = (e) => [...bar.children].findIndex((c) => e.clientX < c.getBoundingClientRect().left + c.offsetWidth / 2);
    bar.addEventListener('dragover', (e) => { if (e.dataTransfer.types.includes(GRID_BTN_TYPE)) { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; bar.classList.add('drop'); } });
    bar.addEventListener('dragleave', () => bar.classList.remove('drop'));
    bar.addEventListener('drop', (e) => {
      bar.classList.remove('drop');
      const id = e.dataTransfer.getData(GRID_BTN_TYPE);
      if (!id) return;
      e.preventDefault();
      const ids = (this.library.settings.gridQuick ?? []).filter((x) => x !== id);
      const before = [...bar.children].map((c) => c.dataset.id).filter((x) => x !== id);
      const i = at(e);
      const anchor = i < 0 ? null : bar.children[i]?.dataset.id;
      const pos = anchor && anchor !== id ? before.indexOf(anchor) : before.length;
      ids.splice(pos < 0 ? ids.length : pos, 0, id);
      this.setGridQuick(ids);
      closeMenu();
    });
    return bar;
  }

  setTrackGrid(deck, grid) {
    const before = deck.grid;
    const t = this.library.update(deck.track.id, { beatgrid: grid, bpm: Math.round(grid.bpm * 100) / 100 });
    deck.updateTrack(t, this.deckAnalysis(t, deck.analysis));
    deck.emit('tempo');
    this.followPhrases(deck, before, grid);
  }

  /**
   * The phrases after a grid edit: moved with their beats when the change is small (nudge, new
   * downbeat, a few tenths of BPM), analysed again on the new grid when it is not (×2, ÷2, new tempo).
   * Phrases corrected by hand are only moved.
   */
  async followPhrases(deck, before, grid) {
    const id = deck.track?.id;
    const info = deck.analysis?.phrases;
    if (!id || !before || !info?.phrases?.length) return;
    const moved = remapPhrases(info.phrases, before, grid);
    const apply = async (phrases) => {
      const stored = await window.rb.getAnalysis(id).catch(() => null);
      if (stored) await window.rb.putAnalysis(id, { ...stored, phrases });
      const t = this.library.get(id);
      for (const d of this.engine.decks) if (d.track?.id === id) d.updateTrack(t, this.deckAnalysis(t, { ...d.analysis, phrases }));
    };
    if (moved) { await apply({ ...info, phrases: moved }); return; }
    if (info.edited) { toast(tx('Phrases corrected by hand are kept: the tempo changed too much to move them')); return; }
    clearTimeout(this.phraseTimer); // re-analysed once the edits stop (×2 then ÷2…)
    this.phraseTimer = setTimeout(async () => {
      try {
        const t = this.library.get(id);
        const buffer = await this.analyzer.decode(t.path);
        await this.refreshPhrases(id, buffer, t.beatgrid);
      } catch (err) { console.warn('phrases', err); }
    }, 800);
  }

  /** The track's BPM beside the beatgrid buttons: type a value + Enter to set the grid's tempo. */
  gridBpmField(i) {
    const d = this.engine.decks[i];
    const input = h('input.grid-bpm', { type: 'text', inputMode: 'decimal', spellcheck: false, title: tx('Track BPM (its beatgrid): type a value and press Enter. The beat at the play head stays in place.') });
    const show = () => {
      if (document.activeElement === input) return;
      input.value = d.loaded && d.grid ? d.grid.bpm.toFixed(2) : '';
      input.disabled = !d.loaded || !d.grid;
    };
    input.addEventListener('keydown', (e) => {
      e.stopPropagation(); // typing digits must not trigger the keyboard shortcuts
      if (e.key === 'Enter') { const v = parseFloat(input.value.replace(',', '.')); input.blur(); if (!this.setTrackBpm(d, v)) show(); }
      if (e.key === 'Escape') { input.blur(); show(); }
    });
    input.addEventListener('focus', () => input.select());
    input.addEventListener('blur', () => setTimeout(show));
    d.addEventListener('change', (e) => { if (['load', 'tempo', 'cues'].includes(e.detail)) show(); });
    show();
    return input;
  }

  /** Bar 1.1 on the beat nearest the play head: it becomes a downbeat (red line), bars count from it. */
  setBar1(d) {
    if (!d.loaded || !d.grid) { toast(tx('Load an analyzed track first')); return; }
    const t = d.bg.snap(d.position());
    if (!d.track.gridLocked && !d.bg.isDownbeat(Math.round(d.bg.indexAt(t)))) this.setTrackGrid(d, setDownbeatAt(d.grid, t));
    const fresh = this.library.update(d.track.id, { bar1: Math.round(t * 1000) / 1000 });
    d.updateTrack(fresh, d.analysis);
    d.emit('tempo');
    toast(tx`Bar 1.1 set at ${t.toFixed(2)} s`);
  }

  /** BPM typed on the deck bar: a constant grid at that tempo, the beat at the play head kept in place. */
  setTrackBpm(d, bpm) {
    if (!d.loaded || !d.grid) { toast(tx('Load an analyzed track first')); return false; }
    if (d.track.gridLocked) { toast(tx('Beatgrid is locked')); return false; }
    if (!(bpm >= 40 && bpm <= 300)) { toast(tx('BPM between 40 and 300')); return false; }
    const anchor = d.bg.snap(d.position());
    const barBeat = d.bg.barPos(Math.round(d.bg.indexAt(anchor))) + 1;
    if (d.grid.beats) this.library.update(d.track.id, { dynamicGrid: false }, { silent: true });
    this.setTrackGrid(d, constantGridAt(bpm, anchor, barBeat));
    return true;
  }

  async tapTempo(deck) {
    const taps = [];
    const readout = h('div.tap-readout', {}, '---.-- BPM');
    const tapBtn = h('button.tap-btn', {}, 'TAP');
    const tap = () => {
      const now = performance.now();
      if (taps.length && now - taps.at(-1) > 2000) taps.length = 0; // pause = restart
      taps.push(now);
      const bpm = tapBpm(taps);
      readout.textContent = bpm ? tx`${bpm.toFixed(2)} BPM (${taps.length} taps)` : tx('keep tapping…');
    };
    tapBtn.addEventListener('pointerdown', tap);
    const body = h('div.tap', {}, h('p.dim', {}, tx('Tap on the beat (button or T key). The beat nearest the play head stays where it is.')), tapBtn, readout);
    body.tabIndex = 0;
    body.addEventListener('keydown', (e) => { if (e.code === 'KeyT') tap(); });
    setTimeout(() => body.focus());
    const ok = await modal(tx('Tap tempo'), body, [{ label: tx('Apply'), primary: true, value: true }, { label: tx('Cancel'), value: null }]);
    const bpm = tapBpm(taps);
    if (!ok || !bpm) return;
    const anchor = deck.bg ? deck.bg.snap(deck.position()) : deck.position();
    const barBeat = deck.bg ? deck.bg.barPos(Math.round(deck.bg.indexAt(anchor))) + 1 : 1;
    this.setTrackGrid(deck, constantGridAt(bpm, anchor, barBeat));
  }

  attachScrub(canvas, deck) {
    canvas.addEventListener('pointerdown', (e) => {
      if (!deck.loaded || e.button !== 0) return; // right button: the phrase menu
      canvas.setPointerCapture(e.pointerId);
      const wasPlaying = deck.playing;
      if (wasPlaying) deck.pause();
      const start = deck.position();
      const x0 = e.clientX;
      const move = (ev) => deck.seek(start - ((ev.clientX - x0) / canvas.clientWidth) * this.zoom);
      const up = () => {
        canvas.removeEventListener('pointermove', move);
        canvas.removeEventListener('pointerup', up);
        if (wasPlaying) deck.play();
      };
      canvas.addEventListener('pointermove', move);
      canvas.addEventListener('pointerup', up);
    });
    canvas.addEventListener('wheel', (e) => {
      e.preventDefault();
      this.zoom = Math.max(1, Math.min(32, this.zoom * (e.deltaY > 0 ? 1.15 : 1 / 1.15)));
      this.ui.set('waveZoom', Math.round(this.zoom * 100) / 100);
    }, { passive: false });
    // Right-click: edit the phrase under the mouse (its type, cut it, join it with the next).
    canvas.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      const phrases = deck.analysis?.phrases?.phrases;
      if (!deck.loaded || !phrases?.length) { toast(tx('No phrases on this track yet (analyse it first)')); return; }
      const r = canvas.getBoundingClientRect();
      const t = deck.position() + ((e.clientX - r.left) / r.width - 0.5) * this.zoom * (deck.rate || 1);
      const i = phraseAt(phrases, t);
      if (i < 0) return;
      const p = phrases[i];
      const save = (next) => this.setPhrases(deck, next);
      contextMenu(e.clientX, e.clientY, [
        { label: tx`${p.label}${p.num > 1 ? ` ${p.num}` : ''} · ${p.bars} bars`, disabled: true },
        { label: tx('Change to'), submenu: PHRASE_LABELS.map((l) => ({ label: l, checked: l === p.label, action: () => save(relabelPhrase(phrases, i, l)) })) },
        { label: tx('Cut the phrase here'), disabled: !(p.bars > 1), action: () => save(splitPhrase(phrases, i, t)) },
        { label: tx('Join with the next phrase'), disabled: i >= phrases.length - 1, action: () => save(mergePhrase(phrases, i)) },
        '-',
        // Move a boundary to the beat under the mouse, or slide the whole structure.
        { label: tx`Start ${p.label}${p.num > 1 ? ` ${p.num}` : ''} here (at the beat)`, disabled: i === 0,
          action: () => { const next = moveBoundary(phrases, i, deck.bg ? deck.bg.snap(t) : t); if (next === phrases) toast(tx('Too close to another phrase')); else save(next); } },
        { label: tx('Shift all phrases'), submenu: [
          { label: tx('← 1 bar'), action: () => save(shiftPhrases(phrases, -4 * deck.period)) },
          { label: tx('← 1 beat'), action: () => save(shiftPhrases(phrases, -deck.period)) },
          { label: tx('→ 1 beat'), action: () => save(shiftPhrases(phrases, deck.period)) },
          { label: tx('→ 1 bar'), action: () => save(shiftPhrases(phrases, 4 * deck.period)) },
        ] },
        '-',
        { label: tx('Back to the analysed phrases'), disabled: !deck.analysis.phrases.edited, action: () => this.resetPhrases(deck) },
      ]);
    });
  }

  /** Save phrases corrected by hand (kept in the track's analysis; analysis again keeps them). */
  async setPhrases(deck, phrases) {
    const id = deck.track.id;
    const stored = (await window.rb.getAnalysis(id)) ?? {};
    const original = stored.phrases?.original ?? stored.phrases?.phrases ?? deck.analysis?.phrases?.phrases ?? [];
    const next = { ...(stored.phrases ?? deck.analysis?.phrases ?? {}), phrases, edited: true, original };
    await window.rb.putAnalysis(id, { ...stored, phrases: next });
    deck.analysis = { ...deck.analysis, phrases: next };
    deck.emit('analysis');
  }

  async resetPhrases(deck) {
    const id = deck.track.id;
    const stored = (await window.rb.getAnalysis(id)) ?? {};
    const original = stored.phrases?.original;
    if (!original) return;
    const next = { ...stored.phrases, phrases: original };
    delete next.edited; delete next.original;
    await window.rb.putAnalysis(id, { ...stored, phrases: next });
    deck.analysis = { ...deck.analysis, phrases: next };
    deck.emit('analysis');
  }

  // ---- recording -------------------------------------------------------------------------------

  async toggleRecording() {
    if (!this.engine.recording) {
      this.engine.resume();
      const stamp = new Date().toISOString().slice(0, 19).replace(/[T:]/g, '-');
      await this.engine.startRecording(`Reboxed-mix-${stamp}`);
      this.recBtn.classList.add('on');
      return null;
    }
    const r = await this.engine.stopRecording();
    this.recBtn.classList.remove('on');
    put(this.recTime, '');
    if (!r) return null;
    await this.keepRecording(r);
    return r;
  }

  /** Like Rekordbox, recordings land in the collection (and a "Recordings" playlist). */
  async keepRecording(r) {
    const [id] = this.library.addScanned([await window.rb.readTags(r.path)]);
    if (id) {
      let node = walkNodes(this.library.playlists).find((n) => n.src === 'recordings') ?? this.library.playlistList().find((p) => p.label === 'Recordings');
      if (!node) { node = this.library.createNode('playlist', 'Recordings'); node.src = 'recordings'; }
      this.library.addToPlaylist(node.id, [id]);
    }
    toast(tx`Recording saved: ${r.path}`, 6000);
  }

  // ---- render loop -----------------------------------------------------------------------------

  /** @param {number} [now] the time of the frame, as the browser gives it: even steps, unlike the clock read later */
  frame(now = performance.now()) {
    requestAnimationFrame((t) => this.frame(t)); // asked for first: a part that fails costs this picture, not all the next ones
    this.frames = (this.frames ?? 0) + 1;
    const { guard } = this; guard.drawn(now);
    // Optional timing of each part of a frame (smoke test / diagnostics): this.perf = {}.
    const perf = this.perf;
    let mark = perf ? performance.now() : 0;
    const lap = (name) => { if (!perf) return; const t = performance.now(); perf[name] = (perf[name] ?? 0) + t - mark; mark = t; };
    if (perf) perf.frames = (perf.frames ?? 0) + 1;
    this.beat(now);
    guard.run('clock', () => this.topBarFrame());
    lap('ticks');
    // Controller LEDs at 30 Hz: plenty for lights, and they cost as much as a waveform otherwise.
    const ledNow = performance.now();
    if (this.midi?.controllers && !(ledNow - (this.lastLeds ?? 0) < 33)) { this.lastLeds = ledNow; for (const c of this.midi.controllers.values()) guard.run('controller lights', () => c.updateLeds()); }
    lap('leds');
    guard.run('sampler', () => { if (!this.samplerView.el.hidden) this.samplerView.frame(); this.pads.followTempo(); this.padView.frame(); });
    for (const lp of this.midi?.launchpads?.values() ?? []) guard.run('launchpad', () => lp.frame(ledNow));
    lap('pads');
    const style = this.library.settings.waveformColor;
    if (!document.body.classList.contains('browse-full') && !document.body.classList.contains('planner-on')) {
      const stemMode = this.library.settings.stemWaveform;
      // The zoom is real (listening) time, like rekordbox: a faster deck shows more of its track,
      // so decks at the same BPM show beat grids of the same size, lined up when synced.
      const shown = this.visibleDecks();
      for (const d of shown) guard.run('waveform', () => {
        const i = d.index;
        drawDetail(this.waveCanvases[i], d, { style, spanSec: this.zoom * (d.rate || 1), color: DECK_COLORS[i], stemMode });
        if (this.waveRows[i].looping !== !!d.loop) { this.waveRows[i].looping = !!d.loop; this.waveRows[i].classList.toggle('looping', !!d.loop); }
      });
      lap('waveforms');
      for (const d of shown) guard.run('deck', () => this.deckViews[d.index].frame(style));
      lap('decks');
      guard.run('mixer', () => this.mixer.frame());
      lap('mixer');
    }
    if (this.engine.recording) put(this.recTime, fmtTime((performance.now() - this.engine.recordStarted) / 1000));
  }

  /** What goes on even when nothing is drawn (screen off): the smooth clock, the Automix, the mix points, the drum loops. */
  beat(now) {
    const { guard } = this;
    guard.run('time', () => this.engine.tick(now));
    guard.run('automix', () => this.automix.tick());
    guard.run('mix point', () => this.mixPointTick());
    guard.run('drum loops', () => this.groove.forEach((g) => g.tick()));
  }

  /** The clock and the controllers' names, once a second. */
  topBarFrame() {
    if (this.lastClock && performance.now() - this.lastClock <= 1000) return;
    this.lastClock = performance.now();
    const now = new Date();
    put(this.clock, `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`);
    const names = [...(this.midi?.controllers?.values() ?? [])].map((c) => c.device);
    put(this.midiStatus.lastChild, names.length ? names.join(', ') : tx('No controller'));
    this.midiStatus.classList.toggle('on', names.length > 0);
  }

  /** Theme, size and lights as chosen (fewer lights while the computer is too busy: Guard). */
  applyLook() { applyTheme(this.library.settings); }
}

// ---- smoke test (npm run smoke): exercises analysis, decks and the mixer without UI input ----

function syntheticTrack(ctx, bpm = 124, seconds = 20) {
  const buf = ctx.createBuffer(2, Math.round(seconds * ctx.sampleRate), ctx.sampleRate);
  const sr = ctx.sampleRate;
  const period = 60 / bpm;
  for (let c = 0; c < 2; c++) {
    const d = buf.getChannelData(c);
    for (let t = 0.25; t < seconds; t += period) {
      const s = Math.round(t * sr);
      for (let j = 0; j < sr * 0.15 && s + j < d.length; j++) d[s + j] += 0.8 * Math.exp(-j / (sr * 0.03)) * Math.sin(2 * Math.PI * (50 + 80 * Math.exp(-j / (sr * 0.01))) * (j / sr));
    }
    for (let i = 0; i < d.length; i++) d[i] += 0.1 * Math.sin((2 * Math.PI * 220 * i) / sr) + 0.06 * Math.sin((2 * Math.PI * 261.63 * i) / sr) + 0.06 * Math.sin((2 * Math.PI * 329.63 * i) / sr);
  }
  return buf;
}

/** Frames per second over 2 s, and the average ms of each part of a frame: [ok, info] for step(). */
async function measureFrames(app) {
  app.perf = {};
  const [t0, f0] = [performance.now(), app.frames];
  await new Promise((r) => setTimeout(r, 2000));
  const fps = (app.frames - f0) / ((performance.now() - t0) / 1000);
  const { frames = 1, ...parts } = app.perf;
  app.perf = null;
  const ms = Object.entries(parts).map(([k, v]) => `${k} ${(v / frames).toFixed(2)}`).join(', ');
  return [fps > 40, `${fps.toFixed(1)} fps · ms per frame: ${ms}`];
}

async function smoke(app) {
  const report = { ok: false, steps: [] };
  // REBOXED_SMOKE_TIMING=soft (a busy machine): the steps that measure real time (frame rate, play
  // speed) are reported (ok: false, soft: true) but do not stop the run; the report stays not ok.
  // REBOXED_QUIET=1 (main.js): no window, no graphics card; timings are soft and the GPU engines left out.
  const quiet = (await window.rb.smokeEnv?.('REBOXED_QUIET')) === '1';
  const softTiming = quiet || (await window.rb.smokeEnv?.('REBOXED_SMOKE_TIMING')) === 'soft';
  const TIMING = /^every Beat FX: LEVEL|^frame rate|^tempo fader changes the speed|^beat loop holds|^synced deck fader|^loading beside a playing deck never holds/;
  const step = (name, ok, info = '') => {
    const soft = !ok && softTiming && TIMING.test(name);
    report.steps.push({ name, ok, info, ...(soft ? { soft: true } : {}) });
    if (soft) { report.softFailed = true; return; }
    if (!ok) throw new Error(`${name}: ${info}`);
  };
  try {
    const ctx = app.engine.ctx;
    await ctx.resume();
    step('audio context', ctx.state === 'running', ctx.state);

    // Real file path: write WAVs, import (tags via main), analyze through media://, load on a deck.
    const dir = await window.rb.smokeDir();
    const files = [[128, 'Kick 128'], [140, 'Kick 140'], [100, 'Kick 100']];
    for (const [bpm, name] of files) {
      const b = syntheticTrack(ctx, bpm, 24);
      await window.rb.writeFile(`${dir}\\${name}.wav`, encodeWav([0, 1].map((c) => b.getChannelData(c).map((x) => x * 0.7)), b.sampleRate));
    }
    await app.importPaths([dir]);
    step('import', app.library.tracks.size === 3, `${app.library.tracks.size} tracks`);
    while (app.analyzing || app.queue.length) await new Promise((r) => setTimeout(r, 100));
    const bpms = app.library.all().map((t) => `${t.title}=${t.bpm}`).sort();
    step('library analysis', app.library.all().every((t) => t.analyzed && files.some(([b, n]) => n === t.title && Math.abs(t.bpm - b) < 0.1)), bpms.join(' '));
    const pl = app.library.createNode('playlist', 'Smoke set');
    app.library.addToPlaylist(pl.id, app.library.all().map((t) => t.id));
    app.browser.select(pl.id);
    app.browser.controller.textChanged('140'); app.browser.controller.submit();
    step('search', app.browser.rows.length === 1 && app.browser.rows[0].track.title === 'Kick 140', `${app.browser.rows.length} rows`);
    app.browser.controller.clear();
    // The list: the rows on screen stay while it scrolls; a track that changes has its row made again, alone.
    {
      const b = app.browser; const lib = app.library;
      const added = lib.addScanned(Array.from({ length: 300 }, (_, i) => ({ path: `${dir}\\list ${i}.wav`, title: `List ${i}`, duration: 200 })));
      b.select('collection');
      const rows = () => [...b.body.querySelectorAll('.tr')];
      const to = async (y) => { b.scroller.scrollTop = y; for (let i = 0; i < 40 && Number(rows()[0]?.dataset.i) !== Math.max(0, Math.floor(y / 24) - 5); i++) await new Promise((r) => setTimeout(r, 25)); return rows(); };
      const first = await to(0);
      const second = await to(240);
      const rowH = parseFloat(second[1].style.top) - parseFloat(second[0].style.top);
      const kept = second.filter((el) => first.includes(el)).length;
      const inOrder = second.every((el, i) => !i || Number(el.dataset.i) === Number(second[i - 1].dataset.i) + 1);
      const { track } = b.rows[Number(second[4].dataset.i)];
      lib.update(track.id, { title: 'Changed' });
      const third = rows();
      const redone = third.filter((el) => !second.includes(el));
      const far = await to(rowH * 200);
      step('list: rows kept while scrolling, one row remade for one track',
        kept >= first.length - 12 && kept > 5 && inOrder && redone.length === 1 && third.indexOf(redone[0]) === 4 && /Changed/.test(redone[0].textContent) && far.every((el) => !second.includes(el)) && far.length < 80,
        `${first.length} rows, ${kept} kept, ${redone.length} remade, ${far.length} far down, row ${rowH} px`);
      lib.removeTracks(added);
      b.select(pl.id);
    }
    const id128 = app.library.all().find((t) => t.title === 'Kick 128').id;
    await app.loadTrack(0, id128);
    step('load from file', app.engine.decks[0].track?.id === id128 && app.engine.decks[0].duration > 23, String(app.engine.decks[0].duration));
    app.engine.decks[0].unload();
    const buf = syntheticTrack(ctx);
    const analysis = await app.analyzer.analyzeBuffer(buf);
    step('analysis bpm', Math.abs(analysis.beatgrid.bpm - 124) < 0.05, String(analysis.beatgrid.bpm));
    // A-C-E drone: A minor (8A) or its relative C major (8B) are both musically correct.
    step('analysis key', ['8A', '8B'].includes(analysis.key), analysis.key);
    step('analysis waveform', analysis.waveform.low.length > 100, `${analysis.waveform.low.length} b64 chars`);
    const [d1, d2] = app.engine.decks;
    const track = { id: 'smoke', title: 'Smoke', artist: 'Test', cues: [], bpm: 124 };
    d1.setLoaded(track, buf, analysis);
    d2.setLoaded({ ...track, id: 'smoke2' }, syntheticTrack(ctx, 120), await app.analyzer.analyzeBuffer(syntheticTrack(ctx, 120)));
    d1.play();
    await new Promise((r) => setTimeout(r, 600));
    const p = d1.position();
    step('deck plays', p > 0.3 && d1.playing, p.toFixed(3));
    d2.toggleSync();
    step('sync tempo', Math.abs(d2.currentBpm - 124) < 0.01, d2.currentBpm.toFixed(2));
    d2.play();
    await new Promise((r) => setTimeout(r, 1500));
    let ph = d1.phase() - d2.phase(); if (ph > 0.5) ph -= 1; if (ph < -0.5) ph += 1;
    step('sync phase', Math.abs(ph * d2.period) < 0.02, `${(ph * d2.period * 1000).toFixed(1)} ms`);
    // The tempo fader really changes the speed: +8 % on the master = the play head runs 1.08x.
    {
      d1.userTempo(8);
      await new Promise((r) => setTimeout(r, 200));
      const [p0, t0] = [d1.position(), ctx.currentTime];
      await new Promise((r) => setTimeout(r, 1200));
      const speed = (d1.position() - p0) / (ctx.currentTime - t0);
      step('tempo fader changes the speed', Math.abs(speed - 1.08) < 0.01 && Math.abs(d1.currentBpm - 124 * 1.08) < 0.05, `speed x${speed.toFixed(4)}, ${d1.currentBpm.toFixed(2)} BPM`);
      // On a synced deck the fader moves the shared tempo (master and synced decks follow).
      d2.userTempo((130 / 120 - 1) * 100);
      step('synced deck fader moves the shared tempo', d2.sync && Math.abs(d1.currentBpm - 130) < 0.05 && Math.abs(d2.currentBpm - 130) < 0.05,
        `master ${d1.currentBpm.toFixed(2)} BPM, deck 2 ${d2.currentBpm.toFixed(2)} BPM, sync ${d2.sync}`);
      d1.setTempoPct(0);
    }
    // Quantize: AUTO BEAT LOOP starts on the closest beat line, ahead of the play head too.
    {
      const bg = d1.bg;
      const k = Math.ceil(bg.indexAt(d1.position())) + 2;
      d1.pause();
      d1.seek(bg.timeOf(k + 0.8)); d1.beatLoop(4);
      const ahead = d1.loop.start - bg.timeOf(k + 1);
      d1.exitLoop();
      d1.seek(bg.timeOf(k + 0.2)); d1.beatLoop(4);
      const behind = d1.loop.start - bg.timeOf(k);
      const len = (d1.loop.end - d1.loop.start) / d1.period;
      d1.exitLoop();
      d1.play();
      step('quantized loop on the closest beat', Math.abs(ahead) < 1e-6 && Math.abs(behind) < 1e-6 && Math.abs(len - 4) < 1e-6,
        `0.8 beat past → starts ${ahead.toExponential(1)} s from the next beat, 0.2 past → ${behind.toExponential(1)} s from the last one, ${len.toFixed(3)} beats`);
    }
    // KEY SYNC: deck 2 (made 10A here) shifts to deck 1's key (or its relative); a manual shift turns it off.
    {
      const realKey = d2.analysis.key;
      d2.analysis = { ...d2.analysis, key: '10A' };
      d2.toggleKeySync();
      const synced = transposeKey('10A', d2.keyShift);
      const ok = d2.keySync && synced.slice(0, -1) === d1.key.slice(0, -1) && Math.abs(d2.keyShift) <= 6;
      d2.setKeyShift(d2.keyShift + 1);
      step('key sync', ok && !d2.keySync, `deck 1 ${d1.key}, deck 2 10A shifted ${d2.keyShift - 1} → ${synced}; manual shift turns KEY SYNC off: ${!d2.keySync}`);
      d2.setKeyShift(0);
      d2.analysis = { ...d2.analysis, key: realKey };
    }
    step('frame rate (2 decks playing)', ...(await measureFrames(app)));
    d1.beatLoop(1);
    await new Promise((r) => setTimeout(r, 1200));
    const lp = d1.position();
    step('beat loop holds', d1.loop && lp >= d1.loop.start - 0.02 && lp <= d1.loop.end + 0.02, `${lp.toFixed(3)} in [${d1.loop.start.toFixed(3)}, ${d1.loop.end.toFixed(3)}]`);
    // The size arrows resize the loop that is playing (and the next one), from the loop start.
    {
      const view = app.deckViews[0].el;
      const startBefore = d1.loop.start;
      view.querySelector('.row.loops button[title^="Bigger"]').click();
      view.querySelector('.row.loops button[title^="Bigger"]').click();
      const big = { ...d1.loop };
      view.querySelector('.row.loops button[title^="Smaller"]').click();
      const len = (d1.loop.end - d1.loop.start) / d1.period;
      step('loop size arrows resize the current loop', big.beats === 4 && d1.loop.beats === 2 && Math.abs(len - 2) < 0.01 && d1.loop.start === startBefore && d1.beatLoopSize === 2
        && view.querySelector('.loop-size .val').textContent.trim() !== '', `1 → ${big.beats} → ${d1.loop.beats} beats (${len.toFixed(2)}), next size ${d1.beatLoopSize}`);
    }
    d1.exitLoop();
    // MASTER TEMPO button beside the tempo fader (controllers like the DDJ-FLX4 have none).
    {
      const mt = app.deckViews[0].el.querySelector('.deck-tempo-col .dbtn.mt');
      const was = d1.keyLock;
      mt?.click();
      const lit = mt?.classList.contains('on');
      step('MASTER TEMPO button beside the tempo fader', !!mt && d1.keyLock === !was && lit === d1.keyLock && mt.offsetWidth > 30 && !app.deckViews[0].el.querySelector('.row.modes .dbtn.mt'),
        `found ${!!mt} · keyLock ${was} → ${d1.keyLock} · lit ${lit} · ${mt?.offsetWidth}px`);
      if (!d1.keyLock) d1.toggleKeyLock();
    }
    d1.setTempoPct(6);
    await new Promise((r) => setTimeout(r, 300));
    step('master tempo running', d1.playing, '');
    d1.hotCuePress(0);
    step('hot cue set', !!d1.hotCue(0), '');
    const lv = app.engine.levels();
    step('master level', lv.master > 0.01, lv.master.toFixed(3));
    app.engine.fx.setEffect('ECHO'); app.engine.fx.setOn(true);
    await new Promise((r) => setTimeout(r, 300));
    app.engine.fx.setOn(false);
    step('beat fx', true, '');
    // Leave something on screen for the --shot screenshot: deck 1 playing, loop on deck 2.
    d2.pause();
    d2.beatLoop(4);
    await new Promise((r) => setTimeout(r, 400));
    d1.pause();
    // ---- phase 2 ----
    const lib = app.library;
    const smartNode = lib.createNode('smart', 'Fast', null, { match: 'all', conditions: [{ field: 'bpm', op: 'gte', value: 130 }] });
    app.browser.select(smartNode.id);
    step('intelligent playlist', app.browser.rows.length === 1 && app.browser.rows[0].track.title === 'Kick 140', `${app.browser.rows.length} rows`);
    lib.addToTagList(lib.all().map((t) => t.id).slice(0, 2));
    app.browser.select('tag-list');
    step('tag list', app.browser.rows.length === 2, `${app.browser.rows.length} rows`);
    app.browser.relatedSelected = lib.all().find((t) => t.title === 'Kick 128');
    lib.settings = { ...lib.settings, relatedSeed: 'selected', related: { ...lib.settings.related, key: { on: false, mode: 'same' }, bpm: { on: true, pct: 12, doubleHalf: false } } };
    app.browser.select('related');
    step('related tracks', app.browser.rows.map((r) => r.track.title).join(',') === 'Kick 140', app.browser.rows.map((r) => r.track.title).join(','));
    lib.setSetting('deckCount', 4); app.applyLayout();
    {
      const deckOrderShown = [...app.decksEl.querySelectorAll('.deck')].map((el) => Number(el.dataset.deck) + 1).join('');
      const waveOrder = [...app.wavesEl.querySelectorAll('.wave-badge')].map((el) => el.textContent).join('');
      step('4-deck layout (order 3-1-2-4)', app.decksEl.querySelectorAll('.deck').length === 4 && app.mixer.stripsEl.querySelectorAll('.strip').length === 5 && deckOrderShown === '3124' && waveOrder === '3124',
        `decks ${deckOrderShown}, waveforms ${waveOrder}`);
    }
    step('frame rate (4 decks)', ...(await measureFrames(app)));
    // Hot cue bank I–P
    const dv = app.deckViews[0];
    dv.bankBtn.click();
    dv.padDown(0, {});
    step('hot cue bank I-P', !!d1.hotCue(8) && dv.pads[0].querySelector('.pad-letter').textContent === 'I', '');
    dv.bankBtn.click(); // back to A–H
    d1.play();
    for (const cfx of ['SPACE', 'DUB ECHO', 'NOISE', 'CRUSH', 'FILTER']) {
      app.engine.setColorFx(cfx);
      app.engine.channels[0].setFilter(0.6);
      await new Promise((r) => setTimeout(r, 150));
    }
    app.engine.channels[0].setFilter(0);
    step('color fx', app.engine.levels().master > 0.01, app.engine.levels().master.toFixed(3));
    for (const id of ['ROLL', 'REV ROLL', 'VINYL BRAKE', 'PITCH', 'UP ECHO', 'DOWN ECHO', 'PAN', 'ROBOT']) {
      app.engine.fx.setEffect(id); app.engine.fx.setOn(true);
      await new Promise((r) => setTimeout(r, 250));
      const lvl = app.engine.levels().master;
      app.engine.fx.setOn(false);
      step(`beat fx ${id}`, id === 'VINYL BRAKE' || lvl > 0.005, lvl.toFixed(3));
    }
    // MIDI learn + dispatch without hardware: feed raw messages to the controller.
    app.midi.learnTarget = 'deck1.play';
    app.midi.onMessage([0x90, 36, 127]);
    step('midi learn', lib.settings.midiMappings.some((m) => m.key === 'note:1:36' && m.target === 'deck1.play'), '');
    const wasPlaying = d1.playing;
    app.midi.onMessage([0x90, 36, 127]);
    step('midi dispatch', d1.playing !== wasPlaying, `playing ${wasPlaying} -> ${d1.playing}`);
    if (!d1.playing) d1.play();
    app.browser.select('collection');

    // ---- phase 3 ----
    dv.padMode = 'BEAT LOOP'; dv.padDown(4, {});
    step('pad mode beat loop', d1.loop?.beats === 4, String(d1.loop?.beats));
    d1.exitLoop();
    dv.padMode = 'SLICER'; dv.padDown(2, {});
    const sliceOk = d1.loop?.slice === 2 && d1.slip;
    await new Promise((r) => setTimeout(r, 300));
    dv.padUp(2);
    step('slicer', sliceOk && !d1.loop && !d1.slip, `slice=${sliceOk} after: loop=${!!d1.loop} slip=${d1.slip}`);
    d1.censorDown(); await new Promise((r) => setTimeout(r, 200)); d1.censorUp();
    step('censor', !d1.reverse && !d1.slip, '');
    // rekordbox KEY SHIFT pads: +4 +5 +6 +7 / 0 +1 +2 +3 (page 2: -4 -3 -2 -1 / -8 -7 -6 -5).
    dv.setPadMode('KEY SHIFT'); dv.padDown(5, {});
    const k1 = d1.keyShift;
    dv.setPadPage(1); dv.padDown(4, {});
    const k2 = d1.keyShift;
    const label = dv.pads[4].querySelector('.pad-letter').textContent;
    dv.setPadPage(0);
    step('pad key shift (rekordbox table, 2 pages)', k1 === 1 && k2 === -8 && label === '-8', `pad 6 → ${k1}, page 2 pad 5 → ${k2} (label ${label})`);
    // BEAT JUMP pads: -1/4 +1/4 -1/2 +1/2 -1 +1 -2 +2, exactly on the grid.
    dv.setPadMode('BEAT JUMP');
    d1.pause(); d1.seek(d1.beatTime(8) + 0.1);
    const j0 = d1.position(); const b0 = d1.beatIndexAt(j0);
    dv.padDown(7, {}); // +2
    const jumped = d1.beatIndexAt(d1.position()) - b0;
    const b1 = d1.beatIndexAt(d1.position());
    dv.padDown(1, {}); // +1/4
    const quarter = d1.beatIndexAt(d1.position()) - b1;
    const labels = dv.pads.map((p) => p.querySelector('.pad-letter').textContent).join(' ');
    step('pad beat jump (rekordbox table, on the grid)', Math.abs(jumped - 2) < 1e-6 && Math.abs(quarter - 0.25) < 1e-6 && labels === '-1/4 +1/4 -1/2 +1/2 -1 +1 -2 +2',
      `pad 8 → ${jumped.toFixed(4)} beats, pad 2 → ${quarter.toFixed(4)} · pads ${labels}`);
    // Each pad mode reopens on the page it was left on (BEAT JUMP page 2, another mode, back).
    dv.setPadPage(1);
    const jumpPage2 = dv.pads.map((p) => p.querySelector('.pad-letter').textContent).join(' ');
    dv.setPadMode('HOT CUE');
    const hotPage = dv.padPage;
    dv.setPadMode('BEAT JUMP');
    const back = dv.padPage; const kept = app.ui?.get?.('deck0.pads')?.pages?.['BEAT JUMP'];
    step('a pad mode reopens on the page it was left on', hotPage === 0 && back === 1 && dv.pads[0].querySelector('.pad-letter').textContent === jumpPage2.split(' ')[0] && (app.ui ? kept === 1 : true),
      `BEAT JUMP page 2 (${jumpPage2}) → HOT CUE page ${hotPage + 1} → BEAT JUMP page ${back + 1} · remembered ${kept}`);
    dv.setPadPage(0);
    // MASTER TEMPO is kept for the next launch.
    {
      const was = d1.keyLock;
      d1.toggleKeyLock();
      const saved = lib.settings.keyLocks?.[0];
      d1.toggleKeyLock();
      step('MASTER TEMPO kept for the next launch', saved === !was && lib.settings.keyLocks?.[0] === was, `on → saved ${saved} · off → saved ${lib.settings.keyLocks?.[0]}`);
    }
    // ---- 1.50: played marks, before the start, bar 1.1, spin, phrases, BPM on the deck bar ----
    {
      const w = (ms) => new Promise((r) => setTimeout(r, ms));
      const id = d1.track.id;
      lib.addToHistory(id);
      const marked = lib.playedToday().has(id);
      lib.resetPlayed([id]);
      const cleared = !lib.playedToday().has(id);
      lib.addToHistory(id);
      const again = lib.playedToday().has(id);
      lib.resetPlayed();
      step('played marks can be taken off (one track or all), playing it again marks it again', marked && cleared && again && !lib.playedToday().size, `marked ${marked} · cleared ${cleared} · again ${again} · all cleared ${!lib.playedToday().size}`);

      // before the start: silence, the counter below bar 1
      d1.pause(); d1.seek(-4); await w(120);
      const before = d1.position();
      const bbBefore = d1.barBeat();
      d1.play(); await w(400);
      const moving = d1.position() > before + 0.2 && d1.position() < 0;
      const quiet = app.engine.levels().channels[0] < 0.01;
      d1.pause(); d1.seek(d1.duration + 5); await w(120);
      const past = d1.position() > d1.duration + 4;
      step('the play head goes before the start and past the end (silence there), bars counted below 1.1', Math.abs(before + 4) < 0.05 && moving && quiet && past && bbBefore.bar < 0,
        `seek -4 → ${before.toFixed(2)} (${bbBefore.bar}.${bbBefore.beat}) · plays into the track ${moving}, silent ${quiet} · past the end ${past}`);

      // spin: a jog let go while it turns keeps turning, then stops (paused deck); SPIN 0: stops at once
      const flick = async () => {
        d1.pause(); d1.seek(5); await w(80);
        d1.scratchStart();
        for (let k = 0; k < 20; k++) { d1.scratchMove(30); await w(10); }
        d1.scratchEnd();
        await w(40); // the last report dates from the scratch
        const p0 = d1.position(); await w(250); const p1 = d1.position(); await w(1600); const p2 = d1.position(); await w(200); const p3 = d1.position();
        return { coast: p1 - p0, stopped: Math.abs(p3 - p2) < 0.01 };
      };
      d1.setSpin(0.4); const spun = await flick();
      d1.setSpin(0); const dead = await flick();
      d1.setSpin(0.4);
      step('jog inertia: a flick keeps the record turning after the hand leaves, SPIN sets how long (0 = stops with the hand)', spun.coast > 0.25 && spun.stopped && dead.coast < 0.05 && dead.stopped && !!dv.spinEl,
        `SPIN 0.4: ${spun.coast.toFixed(2)} s more in 250 ms, then stopped ${spun.stopped} · SPIN 0: ${dead.coast.toFixed(3)} s`);

      // bar 1.1: where a track waits; set at the play head (deck 4, a track of the collection)
      const dk = app.engine.decks[3]; const dvk = app.deckViews[3];
      await app.loadTrack(3, lib.all().find((t) => t.title === 'Kick 128').id);
      const kid = dk.track.id;
      const bb0 = dk.barBeat(dk.cuePoint);
      dk.seek(dk.beatTime(dk.beatIndexAt(0) + 9)); await w(80);
      app.setBar1(dk);
      const bbSet = dk.barBeat(dk.position() + 0.01);
      const kept = typeof lib.get(kid).bar1 === 'number';
      lib.update(kid, { bar1: undefined }); dk.updateTrack(lib.get(kid), dk.analysis);
      await w(80);
      dvk.frame?.('rgb');
      step('a track waits on bar 1.1; bar 1.1 can be set at the play head; the deck counts bars', bb0?.bar === 1 && bb0?.beat === 1 && bbSet.bar === 1 && bbSet.beat === 1 && kept && /^-?\d+\.\d$/.test(dvk.barsEl.textContent),
        `waits on ${bb0?.bar}.${bb0?.beat} · set → ${bbSet.bar}.${bbSet.beat} · deck shows "${dvk.barsEl.textContent}"`);

      // phrases follow a grid nudge
      const g0 = dk.grid;
      let bi = Math.round(dk.bg.indexAt(4)); while (!dk.bg.isDownbeat(bi)) bi++;
      const t0 = dk.bg.timeOf(bi);
      dk.analysis = { ...dk.analysis, phrases: { v: 9, phrases: [{ start: t0, end: t0 + 16 * 60 / g0.bpm, bars: 4, label: 'INTRO', num: 1 }] } };
      app.setTrackGrid(dk, shiftGrid(g0, 0.02));
      for (let k = 0; k < 20 && Math.abs(dk.analysis.phrases.phrases[0].start - (t0 + 0.02)) > 0.002; k++) await w(50);
      const phraseMoved = Math.abs(dk.analysis.phrases.phrases[0].start - (t0 + 0.02)) < 0.002;
      // BPM typed on the deck bar
      const field = dvk.el.querySelector('.grid-bpm');
      let ret = 'not called'; const origBpm = app.setTrackBpm;
      app.setTrackBpm = (...a) => (ret = origBpm.apply(app, a));
      field.focus(); field.value = '125'; field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      app.setTrackBpm = origBpm;
      await w(50);
      const typed = dk.grid.bpm === 125 && field.value === '125.00';
      const why = `${ret} disabled ${field.disabled} locked ${!!dk.track.gridLocked}`;
      app.setTrackGrid(dk, g0);
      step('phrases follow a grid edit; the BPM is typed on the deck bar beside the beatgrid buttons', phraseMoved && typed,
        `phrase ${t0.toFixed(3)} → ${dk.analysis.phrases.phrases[0].start.toFixed(3)} after +20 ms · typed 125 → grid ${dk.grid.bpm} field ${field.value} (${why})`);
      d1.seek(0);
    }
    d1.play();
    dv.setPadMode('HOT CUE');
    d1.setKeyShift(0);
    dv.padMode = 'HOT CUE'; dv.renderPads();

    const id100 = lib.all().find((t) => t.title === 'Kick 100').id;
    const d3 = app.engine.decks[2]; const d4 = app.engine.decks[3];
    // ---- a load beside a playing deck: its progress on its deck, the main thread never held,
    // the replaced audio handed back to be freed off the audio thread ----
    {
      const dv3 = app.deckViews[2];
      if (!d1.playing) d1.play();
      const loadOnce = async () => {
        const pcts = []; let shown = false; let text = '';
        const onL = () => { if (d3.loadInfo) pcts.push(d3.loadInfo.pct); };
        d3.addEventListener('change', onL);
        let last = performance.now(); let maxGap = 0;
        const probe = setInterval(() => { const n = performance.now(); maxGap = Math.max(maxGap, n - last); last = n; }, 4);
        const p = app.loadTrack(2, id128);
        for (let k = 0; k < 60 && !shown; k++) {
          await new Promise((r) => requestAnimationFrame(r));
          shown = !dv3.loadEl.hidden && /\d+%/.test(dv3.loadText.textContent);
          if (shown) text = dv3.loadText.textContent;
        }
        await p;
        clearInterval(probe); d3.removeEventListener('change', onL);
        await new Promise((r) => requestAnimationFrame(r)); await new Promise((r) => requestAnimationFrame(r));
        const rising = pcts.length > 2 && pcts.every((x, i) => i === 0 || x >= pcts[i - 1] - 1e-9) && pcts.at(-1) > 0.9;
        return { shown, text, rising, n: pcts.length, hidden: dv3.loadEl.hidden && !d3.loadInfo, maxGap };
      };
      const first = await loadOnce();
      const freedBefore = d3.freed ?? 0;
      const second = await loadOnce(); // replaces the first: its audio comes back to this thread
      for (let k = 0; k < 20 && (d3.freed ?? 0) === freedBefore; k++) await new Promise((r) => setTimeout(r, 50));
      const freed = (d3.freed ?? 0) - freedBefore;
      step('loading a track shows its progress on its deck and gives the replaced audio back to be freed off the audio thread',
        d1.playing && first.shown && first.rising && first.hidden && second.shown && d3.loaded && freed >= 1,
        `bar "${first.text}" · ${first.n} updates rising ${first.rising} · hidden after ${first.hidden} · buffers given back ${freed}`);
      step('loading beside a playing deck never holds the main thread', Math.max(first.maxGap, second.maxGap) < 120,
        `longest pause ${Math.round(first.maxGap)} / ${Math.round(second.maxGap)} ms`);
      // the genres under the artist, then the eject button: nothing of the track is left on the deck
      {
        const was = lib.get(id128).genre;
        lib.update(id128, { genre: 'House, Techno' });
        await new Promise((r) => setTimeout(r, 60));
        const chips = [...dv3.genres.querySelectorAll('.gtag')].map((x) => x.textContent).join('+');
        d3.pause();
        const before = d3.freed ?? 0; const ready = !dv3.ejectBtn.disabled;
        d1.playing || d1.play(); const lock = lib.settings.loadOnPlaying;
        lib.setSetting('loadOnPlaying', false); const refused = app.ejectDeck(0) === false && d1.loaded; lib.setSetting('loadOnPlaying', lock);
        dv3.ejectBtn.click();
        for (let k = 0; k < 40 && (d3.freed ?? 0) === before; k++) await new Promise((r) => setTimeout(r, 50));
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        const empty = !d3.loaded && !d3.track && !d3.analysis && !d3.fine && !d3.stemMeta && (d3.freed ?? 0) > before;
        step('genres under the artist; eject empties the deck and its memory, never a deck that plays',
          chips === 'House+Techno' && ready && refused && empty && dv3.ejectBtn.disabled && !dv3.genres.childElementCount, `${chips} · refused while playing ${refused} · empty ${empty}`);
        lib.update(id128, { genre: was });
        await app.loadTrack(2, id128);
      }
      // the look of a longer load, held for the screenshot on the empty deck 4
      const dv4 = app.deckViews[3];
      d4.loadInfo = { track: lib.get(id128), phase: 'decode', pct: 0.46 }; d4.emit('loading');
      await new Promise((r) => requestAnimationFrame(r)); await new Promise((r) => requestAnimationFrame(r));
      const look = !dv4.loadEl.hidden && dv4.loadText.textContent === 'Decoding 46%' && getComputedStyle(dv4.loadFill).transform !== 'none';
      await window.rb.smokeShot('deck-load');
      d4.loadInfo = null; d4.emit('loading');
      step('the load bar names its phase and fills to its percentage', look, dv4.loadText.textContent || 'empty');
    }
    d3.play(); d3.beatLoop(4);
    const slot = await app.captureLoop(2);
    const cap = app.sampler.slots[slot];
    step('capture loop to sampler', slot === 0 && Math.abs(cap.buffer.duration - 4 * 60 / 128) < 0.01, `${cap?.buffer?.duration.toFixed(3)} s`);
    app.sampler.trigger(0);
    await app.loadSamplerSlot(1, id100);
    app.sampler.trigger(1);
    await new Promise((r) => setTimeout(r, 200));
    step('sampler plays', app.sampler.isPlaying(0) && app.sampler.isPlaying(1), '');
    dv.padMode = 'SAMPLER'; dv.renderPads();
    step('sampler pads', dv.pads[0].classList.contains('active'), dv.pads[0].className);
    app.sampler.stopAll(); dv.padMode = 'HOT CUE'; dv.renderPads();
    d3.exitLoop();
    await app.instantDouble(2, 3);
    step('instant double', d4.track?.id === id128 && d4.playing && Math.abs(d4.position() - d3.position()) < 0.1, `${d3.position().toFixed(2)} vs ${d4.position().toFixed(2)}`);
    // Load lock: a playing deck refuses a new track unless "Load a track onto a playing deck" is on.
    {
      const id100b = lib.all().find((t) => t.title === 'Kick 100').id;
      await app.loadTrack(3, id100b);
      const refused = d4.track?.id === id128;
      lib.setSetting('loadOnPlaying', true);
      await app.loadTrack(3, id100b);
      const allowed = d4.track?.id === id100b;
      lib.setSetting('loadOnPlaying', false);
      step('load lock setting', refused && allowed, `playing deck: refused by default ${refused}, loaded when allowed ${allowed}`);
    }
    d3.pause(); d4.pause();

    await app.toggleRecording();
    await new Promise((r) => setTimeout(r, 1200));
    const rec = await app.toggleRecording();
    const recPl = lib.playlistList().find((p) => p.label === 'Recordings');
    step('wav recording', rec?.bytes > 44100 * 4 * 0.8 && recPl && lib.findNode(recPl.id).node.trackIds.length === 1, `${rec?.bytes} bytes`);

    d1.pause(); d2.pause();
    if (d2.sync) d2.toggleSync();
    app.automix.settings = { mixBeats: 4, blocks: false, repeat: false, shuffle: false };
    await app.automix.start([id100, id128]);
    const first = app.engine.decks[0];
    step('automix start', app.automix.active && first.track?.id === id100 && first.playing, '');
    first.seek(first.duration - 5);
    const t0 = performance.now();
    while (app.automix.index === 0 && performance.now() - t0 < 12000) await new Promise((r) => setTimeout(r, 100));
    const second = app.engine.decks[1];
    step('automix transition', app.automix.index === 1 && second.track?.id === id128 && second.playing && !first.playing && app.engine.crossfader > 0.9,
      `index=${app.automix.index} xf=${app.engine.crossfader.toFixed(2)}`);
    app.automix.stop(); second.pause();
    // what carries on when something gives way (guard.js)
    {
      const { guard } = app; const wait = (ms) => new Promise((r) => setTimeout(r, ms)); const say = console.error; const E = app.engine;
      const real = app.mixer.frame; const f0 = app.frames; console.error = () => {};
      app.mixer.frame = () => { throw new Error('smoke: a mixer that fails'); };
      await wait(400);
      app.mixer.frame = real; console.error = say;
      const f1 = app.frames; const known = [...guard.faults.keys()].some((k) => k.includes('a mixer that fails'));
      step('a part of the picture that fails stops neither the others nor the next picture', f1 - f0 > 5 && known, `${f1 - f0} pictures meanwhile · written down ${known}`);
      let beats = 0; const beat = app.beat; app.beat = function (now) { beats++; beat.call(this, now); };
      app.frame = () => {}; await wait(900); const alone = beats; delete app.frame; delete app.beat;
      requestAnimationFrame((t) => app.frame(t)); await wait(300);
      step('no picture any more (screen off): the Automix and the loops go on', alone >= 5 && app.frames > f1, `${alone} beats without a picture · ${app.frames - f1} pictures after`);
      const was = lib.settings; const said = []; const real2 = { list: E.outputDevices, set: E.setMasterDevice }; let there = ['card'];
      E.outputDevices = async () => there.map((deviceId) => ({ deviceId })); E.setMasterDevice = async (id) => { said.push(id); };
      lib.settings = { ...was, masterDevice: 'card', phonesDevice: '', masterCopyDevice: '', outputLayout: 'stereo' };
      await guard.outputs(); there = []; await guard.outputs(); await guard.outputs(); const away = guard.away.has('master'); there = ['card']; await guard.outputs();
      E.outputDevices = real2.list; E.setMasterDevice = real2.set; lib.settings = was;
      step('sound card unplugged: the computer takes over, and gives it back', away && !guard.away.size && said.join() === ',card', JSON.stringify(said));
      const d = E.decks[0]; await app.loadTrack(0, id128); d.seek(2); d.play(); await wait(300); const [p0, t0] = [d.position(), performance.now()]; await guard.reopen(); await wait(700);
      const ran = d.position() - p0; const real3 = ((performance.now() - t0) / 1000) * d.rate; d.pause();
      step('sound output closed and opened again: the deck goes on', E.ctx.state === 'running' && ran > 0.4 && real3 - ran < 0.6, `${ran.toFixed(2)} s played in ${real3.toFixed(2)} s`);
    }
    // two tracks asked at once on a deck: the last one is on it, whichever loads first
    {
      const deck = app.engine.decks[0];
      await Promise.all([app.loadTrack(0, id100), new Promise((r) => setTimeout(r, 5)).then(() => app.loadTrack(0, id128)), new Promise((r) => setTimeout(r, 10)).then(() => app.loadTrack(0, id100))]);
      const last = deck.track?.id;
      await new Promise((r) => setTimeout(r, 100));
      step('three loads at once on a deck: the last asked is the one on it', last === id100 && deck.track?.id === id100 && !deck.loading && !deck.loadInfo, `${lib.get(last)?.title} · loading ${deck.loading}`);
    }
    // AI plan: entry point, length and technique of the transition (bass swap) come from the plan
    {
      const plan = new Map([[`${id128}>${id100}`, { outAt: null, inAt: 2, beats: 4, style: 'bass_swap', why: 'smoke' }]]);
      await app.automix.start([id128, id100], 0, plan);
      const a = app.engine.decks[app.automix.cur];
      a.seek(a.duration - 5);
      const t1 = performance.now();
      let swapSeen = false;
      while (app.automix.index === 0 && performance.now() - t1 < 12000) {
        if (app.automix.mixing) swapSeen ||= app.engine.channels[1 - app.automix.cur].state.eq.low < -20;
        await new Promise((r) => setTimeout(r, 50));
      }
      const b = app.engine.decks[app.automix.cur];
      step('ai automix plan', app.automix.index === 1 && b.track?.id === id100 && b.playing && swapSeen && app.engine.channels.every((c) => Math.abs(c.state.eq.low) < 0.5),
        `index=${app.automix.index} swap=${swapSeen} eq=${app.engine.channels.map((c) => c.state.eq.low.toFixed(1)).join(',')}`);
      app.automix.stop(); b.pause();
      // the AI set saved as a playlist, then replayed from it with the same transitions
      app.lastAiSet = { ids: [id128, id100], plan };
      const node = await app.saveAiSet('Smoke AI set');
      const saved = app.library.findNode(node.id)?.node;
      const mixOk = saved?.trackIds.join() === `${id128},${id100}` && saved.mix?.transitions?.[`${id128}>${id100}`]?.style === 'bass_swap';
      await app.playSavedSet(saved);
      const replay = app.automix.active && app.automix.plan?.get(`${id128}>${id100}`)?.inAt === 2 && app.automix.queue.join() === `${id128},${id100}`;
      const mark = !!app.browser.el.querySelector(`.tree-item[data-id="${node.id}"] .aimix-mark`);
      app.automix.stop(); app.engine.decks.forEach((dk) => dk.pause());
      app.library.deleteNode(node.id); app.lastAiSet = null;
      step('ai set saved as a playlist and replayed', mixOk && replay && mark, `saved ${mixOk} · replayed with its plan ${replay} · ✦ in the tree ${mark}`);
    }
    // REMASHED: a set prepared in Remashed comes in as a playlist of the folder Remashed (updated when the
    // set changes); Automix on it plays its mashup, as a plain blend when a deck has no stems
    {
      const wasOn = app.remashedEnabled;
      app.library.setSetting('extensions', { ...(app.library.settings.extensions ?? {}), remashed: true });
      app.refreshRemashed();
      const set = { id: 'smoke-set', name: 'Smoke Remashed', updated: 1, trackIds: [id128, id100, 'gone'], transitions: { [`${id128}>${id100}`]: { outAt: null, inAt: 2, beats: 4, style: 'mashup' } } };
      const n1 = await app.syncRemashedSets([set]);
      const n2 = await app.syncRemashedSets([set]); // unchanged: nothing to do
      const n3 = await app.syncRemashedSets([{ ...set, updated: 2, name: 'Smoke Remashed 2' }]);
      const folder = app.library.playlists.find((x) => x.type === 'folder' && x.src === 'remashed');
      const pl = folder?.children.find((x) => x.remashed === 'smoke-set');
      const imported = n1 === 1 && n2 === 0 && n3 === 1 && folder.children.length === 1 && pl?.name === 'Smoke Remashed 2' && pl.trackIds.join() === `${id128},${id100}` && pl.mix?.transitions?.[`${id128}>${id100}`]?.style === 'mashup';
      const btn = !app.remashedBtn.hidden;
      await app.playSavedSet(pl);
      const a = app.engine.decks[app.automix.cur];
      a.seek(a.duration - 5);
      const t2 = performance.now();
      while (app.automix.index === 0 && performance.now() - t2 < 12000) await new Promise((r) => setTimeout(r, 50));
      const b = app.engine.decks[app.automix.cur];
      const played = app.automix.index === 1 && b.track?.id === id100 && b.playing && b.stemGains.every((g) => g === 1);
      app.automix.stop(); app.engine.decks.forEach((dk) => dk.pause());
      app.library.deleteNode(folder.id);
      app.library.setSetting('extensions', { ...(app.library.settings.extensions ?? {}), remashed: wasOn });
      app.refreshRemashed();
      step('remashed set comes in as a playlist and plays', imported && btn && played, `imported ${imported} (${n1}/${n2}/${n3}) · button ${btn} · mashup played (plain blend without stems) ${played}`);
    }
    // a mashup exported by Remashed: a track of the collection on its exact grid, in the playlist Remashed; taken out, it stays out until it is exported again
    {
      const path = `${dir}\\Smoke mashup.wav`; const b = syntheticTrack(ctx, 128, 20);
      await window.rb.writeFile(path, encodeWav([0, 1].map((c) => b.getChannelData(c).map((x) => x * 0.7)), b.sampleRate));
      const m = { id: 'smoke-mashup', path, updated: 1, title: 'Smoke mashup', artist: 'A x B', genre: 'House', key: '8A', beatgrid: { bpm: 128, firstBeat: 0.25, beat: 1 }, cues: [{ name: 'Start', start: 0.25 }], project: '' };
      const find = () => lib.all().filter((t) => t.mashup === 'smoke-mashup'); const list = () => lib.playlists.find((n) => n.src === 'mashups');
      const [id] = await app.syncMashups([m]); while (app.analyzing || app.queue.length) await new Promise((r) => setTimeout(r, 50));
      const t = lib.get(id); const came = t?.title === 'Smoke mashup' && t.bpm === 128 && t.beatgrid.firstBeat === 0.25 && t.key === '8A' && t.analyzed && t.cues.length === 1 && list()?.name === 'Remashed' && list().trackIds.join() === id;
      const same = await app.syncMashups([m]);
      lib.removeFromPlaylist(list().id, [0]); await app.syncMashups([m]); const stays = !list().trackIds.length;
      await app.syncMashups([{ ...m, updated: 2, title: 'Smoke mashup 2' }]); while (app.analyzing || app.queue.length) await new Promise((r) => setTimeout(r, 50));
      const again = find().length === 1 && find()[0].id === id && find()[0].title === 'Smoke mashup 2' && list().trackIds.join() === id;
      lib.removeTracks([id]); lib.deleteNode(list().id); lib.setSetting('mashups', null);
      step('a mashup from Remashed comes into the collection and its playlist', came && !same.length && stays && again, `came ${came} (${t?.bpm} ${t?.beatgrid?.firstBeat} ${t?.key} ${t?.analyzed}) · again ${same.length} · taken out stays out ${stays} · exported again ${again}`);
    }
    // On-screen jog dragged with the mouse: two quick turns move the play head by exactly two turns (3.6 s)
    {
      const j = app.engine.decks[0];
      j.pause(); j.seek(20);
      await new Promise((r) => setTimeout(r, 150));
      const p0 = j.position();
      j.scratchStart();
      for (let k = 0; k < 8; k++) { j.scratchFollow(180); await new Promise((r) => setTimeout(r, 15)); } // 2 turns in ~120 ms
      await new Promise((r) => setTimeout(r, 400));
      const moved = j.position() - p0;
      j.scratchEnd();
      step('jog follows the mouse', Math.abs(moved - 3.6) < 0.08, `moved ${moved.toFixed(3)} s for 2 turns (3.6 s)`);
    }
    app.engine.setCrossfader(0);
    d1.play();

    // ---- phase 4 ----
    // Dynamic grid on a tempo ramp (120 -> 132 BPM over 40 s).
    {
      const sr = ctx.sampleRate; const secs = 40;
      const ramp = ctx.createBuffer(2, secs * sr, sr);
      const L = ramp.getChannelData(0);
      let phase = 0;
      for (let i = 0; i < L.length; i++) {
        const t = i / sr;
        phase += (120 + 12 * t / secs) / 60 / sr;
        const beatT = (phase % 1) / ((120 + 12 * t / secs) / 60);
        if (beatT < 0.15) L[i] = 0.8 * Math.exp(-beatT / 0.03) * Math.sin(2 * Math.PI * (50 + 80 * Math.exp(-beatT / 0.01)) * beatT);
      }
      ramp.copyToChannel(L, 1);
      const dyn = await app.analyzer.analyzeBuffer(ramp, { mode: 'dynamic', bpmRange: [88, 175] });
      const bgd = toBeatgrid(dyn.beatgrid);
      step('dynamic beatgrid', bgd?.dynamic && Math.abs(bgd.bpmAt(3) - 121) < 2 && Math.abs(bgd.bpmAt(37) - 131) < 2, `${bgd?.dynamic} ${bgd?.bpmAt(3).toFixed(1)} -> ${bgd?.bpmAt(37).toFixed(1)}`);
      const norm = await app.analyzer.analyzeBuffer(ramp, { mode: 'normal', bpmRange: [88, 175] });
      step('normal mode keeps a constant grid', !norm.beatgrid.beats, '');
    }
    // Phrases + intelligent cues on a structured track imported from a file.
    {
      const sr = ctx.sampleRate; const P = 60 / 128; const bars = 48;
      const buf = ctx.createBuffer(2, Math.ceil(bars * 4 * P * sr) + sr, sr);
      const L = buf.getChannelData(0);
      let seed = 5; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
      const kick = (t, gain) => { const s = Math.round(t * sr); for (let j = 0; j < sr * 0.15 && s + j < L.length; j++) L[s + j] += gain * Math.exp(-j / (sr * 0.03)) * Math.sin(2 * Math.PI * (50 + 80 * Math.exp(-j / (sr * 0.01))) * (j / sr)); };
      const hat = (t, gain) => { const s = Math.round(t * sr); for (let j = 0; j < sr * 0.03 && s + j < L.length; j++) L[s + j] += gain * rnd() * Math.exp(-j / (sr * 0.006)); };
      const pad = (t0, t1, gain) => { for (let i = Math.round(t0 * sr); i < Math.min(L.length, Math.round(t1 * sr)); i++) { const x = i / sr; L[i] += gain * (Math.sin(2 * Math.PI * 440 * x) + Math.sin(2 * Math.PI * 554.37 * x) + Math.sin(2 * Math.PI * 659.25 * x)) / 3; } };
      for (let b = 0; b < bars; b++) {
        const t0 = b * 4 * P; const sec = b < 16 ? 'intro' : b < 24 ? 'down' : b < 40 ? 'chorus' : 'outro';
        for (let k = 0; k < 4; k++) { if (sec !== 'down') kick(t0 + k * P, sec === 'chorus' ? 0.9 : 0.6); if (sec === 'intro' || sec === 'chorus') hat(t0 + k * P + P / 2, sec === 'chorus' ? 0.35 : 0.15); }
        if (sec === 'down' || sec === 'chorus') pad(t0, t0 + 4 * P, sec === 'down' ? 0.25 : 0.3);
      }
      buf.copyToChannel(L, 1);
      await window.rb.writeFile(`${dir}\\Structure.wav`, encodeWav([L.map((x) => x * 0.6), L.map((x) => x * 0.6)], sr));
      await app.importPaths([`${dir}\\Structure.wav`]);
      while (app.analyzing || app.queue.length) await new Promise((r) => setTimeout(r, 100));
      const st = lib.all().find((t) => t.title === 'Structure');
      const stored = await window.rb.getAnalysis(st.id);
      const labels = (stored.phrases?.phrases ?? []).map((p) => `${p.label}@${p.startBar}`).join(' ');
      step('phrase analysis', labels === 'INTRO@0 UP@16 CHORUS@24 OUTRO@40', `${stored.phrases?.mood}: ${labels}`);
      // The breakdown starts at bar 16 (30 s): that beat must be a bar start.
      const sg = toBeatgrid(stored.beatgrid);
      const idx16 = Math.round(sg.indexAt(16 * 4 * P));
      step('downbeat', sg.isDownbeat(idx16) && Math.abs(sg.timeOf(idx16) - 16 * 4 * P) < 0.02, `first=${stored.beatgrid.firstBeat} beat=${stored.beatgrid.beat}`);
      await app.createCuesFor(st.id);
      const cues = lib.get(st.id).cues;
      const hotB = cues.find((c) => c.kind === 'hot' && c.slot === 1);
      step('intelligent cues', hotB?.name === 'CHORUS' && Math.abs(hotB.start - 24 * 4 * P) < 0.05 && cues.filter((c) => c.kind === 'memory').length === 4, `${cues.length} cues, B=${hotB?.name}@${hotB?.start}`);
      // 1.23.2: phrases from an older analysis (no version) are redone when the track is loaded.
      const old = await window.rb.getAnalysis(st.id);
      await window.rb.putAnalysis(st.id, { ...old, phrases: { ...old.phrases, v: undefined, phrases: old.phrases.phrases.map((p) => ({ ...p, label: 'VERSE' })) } });
      await app.loadTrack(2, st.id);
      let redone = null;
      for (let k = 0; k < 50 && !(redone?.phrases?.v === PHRASES_VERSION); k++) { await new Promise((r) => setTimeout(r, 100)); redone = await window.rb.getAnalysis(st.id); }
      const redoneLabels = (redone?.phrases?.phrases ?? []).map((p) => `${p.label}@${p.startBar}`).join(' ');
      step('old phrases redone on load', redone?.phrases?.v === PHRASES_VERSION && redoneLabels === labels && d3.analysis?.phrases?.phrases?.[1]?.label === 'UP', `v${redone?.phrases?.v}: ${redoneLabels}`);
      // Grid editing on the loaded track.
      const before = d3.grid;
      app.setTrackGrid(d3, setDownbeatAt(before, before.firstBeat + 60 / 128));
      step('grid edit (downbeat)', d3.bg.isDownbeat(Math.round(d3.bg.indexAt(before.firstBeat + 60 / 128))), `beat=${d3.grid.beat}`);
      app.setTrackGrid(d3, before);
      // Suggestions (sound-alike) need features from analysis.
      app.browser.relatedSelected = lib.get(st.id);
      lib.settings = { ...lib.settings, relatedSeed: 'selected' };
      app.browser.select('suggest');
      step('track suggestion', app.browser.rows.length >= 3 && app.browser.rows.every((r) => r.track.id !== st.id), `${app.browser.rows.length} rows: ${app.browser.rows.map((r) => r.track.title).join(', ')}`);
      app.browser.select('collection');
      // on the blocks of 32 beats: the way is found by itself, the other track comes in on its line, in time
      {
        const am = app.automix; const was = am.settings; am.settings = { ...was, blocks: true }; const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        await am.start([st.id, st.id]); const a = app.engine.decks[am.cur]; const b = app.engine.decks[1 - am.cur];
        for (let n = 0; n < 100 && !am.auto?.plan; n++) await wait(50);
        const p = am.auto?.plan; const beatA = p && a.bg.indexAt(p.line.a); const onLine = p && Math.abs(beatA - Math.round(beatA)) < 0.08 && a.bg.isDownbeat(Math.round(beatA));
        const said = app.automixStatus.textContent;
        for (let n = 0; n < 200 && b.track?.id !== st.id; n++) await wait(50);
        if (p) a.seek(Math.max(0, am.auto.start - 1.2));
        const t1 = performance.now(); let apart = 0; let both = 0;
        while (p && am.index === 0 && performance.now() - t1 < 30000) {
          if (am.mixing && b.playing && b.sync && performance.now() - 1000 > am.mixing.start) { const now = app.engine.ctx.currentTime; const d = a.bg.indexAt(a.positionAt(now)) - b.bg.indexAt(b.positionAt(now)); apart = Math.max(apart, Math.abs(d - Math.round(d))); both++; }
          await wait(40);
        }
        const flat = app.engine.channels.slice(0, 2).every((c) => Math.abs(c.state.eq.low) < 0.5 && Math.abs(c.state.eq.mid) < 0.5 && Math.abs(c.state.eq.high) < 0.5 && Math.abs(c.state.filter) < 0.02);
        const there = p && b.playing && !a.playing && Math.abs(b.position() - (p.line.b + (p.post * 60) / 128)) < 1.5;
        am.stop(); app.engine.decks.forEach((dk) => dk.pause()); am.settings = was;
        step('automix on the 32-beat blocks', !!p && onLine && there && flat && (p.free || both > 20) && apart < 0.06, `${p?.kind} out ${p?.outAt} line ${p?.line.a}/${p?.line.b} · on a bar ${onLine} · there ${there} (${b.position().toFixed(2)}) · mixer flat ${flat} · apart ${apart.toFixed(3)} beat over ${both} · says "${said}"`);
      }
    }
    // Mix Point Link: deck 3 reaches MIX OUT -> deck 4 starts from MIX IN.
    {
      await app.loadTrack(3, id128);
      d4.seek(4); d4.setMixPoint('mixin');
      d3.seek(10); d3.play();
      await new Promise((r) => setTimeout(r, 100));
      d3.seek(d3.position()); d3.setMixPoint('mixout');
      const out = d3.mixPoint('mixout').start;
      d3.seek(Math.max(0, out - 0.6));
      // an option, off by default: no button in the top bar, no entry in the deck menu
      const hiddenFirst = app.mplBtn.hidden && getComputedStyle(app.mplBtn).display === 'none';
      app.applySetting('showMixPoint', true);
      const shownThen = !app.mplBtn.hidden && getComputedStyle(app.mplBtn).display !== 'none';
      lib.setSetting('mixPointLink', true);
      await new Promise((r) => setTimeout(r, 1500));
      step('mix point link', hiddenFirst && shownThen && d4.playing && d4.position() > 4 && d4.position() < 6,
        `hidden first ${hiddenFirst}, then shown ${shownThen}; deck4 playing=${d4.playing} pos=${d4.position().toFixed(2)} in=${JSON.stringify(d4.mixPoint('mixin'))} | deck3 playing=${d3.playing} pos=${d3.position().toFixed(2)} out=${out.toFixed(2)} link=${lib.settings.mixPointLink} automix=${app.automix.active}`);
      lib.setSetting('mixPointLink', false);
      app.applySetting('showMixPoint', false);
      d3.pause(); d4.pause();
    }
    // Play head centred: every waveform canvas fills its box exactly (the marker is drawn at width / 2).
    {
      const boxes = [...app.waveRows.slice(0, app.deckCount), ...app.deckViews.slice(0, app.deckCount).map((v) => v.el.querySelector('.ov-box'))]
        .map((row) => { const box = row.classList.contains('canvas-box') ? row : row.querySelector('.canvas-box'); const c = box.querySelector('canvas').getBoundingClientRect(); const b = box.getBoundingClientRect(); return [c.left - b.left, c.right - b.right, b.width]; });
      step('play head centred', boxes.every(([l, r, w]) => Math.abs(l) < 1 && Math.abs(r) < 1 && w > 50), JSON.stringify(boxes.map((x) => x.map((v) => Math.round(v)))));
    }
    // Zoomed in, the detail waveform is the real wave: its top edge changes from column to column
    // (band points alone would give flat steps ~10 px wide at this zoom).
    {
      const zoomBefore = app.zoom;
      const edges = async (zoom) => {
        app.zoom = zoom;
        await new Promise((r) => setTimeout(r, 300));
        const c = app.waveCanvases[2]; const W = c.width; const H = c.height;
        const img = c.getContext('2d').getImageData(0, 0, W, H).data;
        const tops = [];
        for (let x = Math.floor(W * 0.02); x < W * 0.98; x++) {
          if (Math.abs(x - W / 2) < 4 * devicePixelRatio) continue; // play head
          let y = Math.round(14 * devicePixelRatio);
          for (; y < H / 2; y++) { const i = (y * W + x) * 4; if (img[i] + img[i + 1] + img[i + 2] > 200) break; }
          tops.push(y);
        }
        // Only where there is sound (the test tracks are silent between their hits).
        const loud = H / 2 - 3 * devicePixelRatio;
        let changes = 0; let pairs = 0;
        for (let i = 1; i < tops.length; i++) {
          if (tops[i] > loud || tops[i - 1] > loud) continue;
          pairs++;
          if (tops[i] !== tops[i - 1]) changes++;
        }
        edges.info = `${W}x${H} pairs ${pairs} topmin ${Math.min(...tops)} pos ${d3.position().toFixed(2)}`;
        return pairs > 20 ? changes / pairs : 0;
      };
      d3.seek(8);
      const zoomed = await edges(1);
      await window.rb.smokeShot('wave-zoom');
      const wide = await edges(32);
      app.zoom = zoomBefore;
      // a screen at 150 % draws the same wave over more columns: as many edges, less often
      step('zoomed waveform is a real wave', d3.fine?.bands.length === 3 && zoomed * devicePixelRatio > 0.3, `top edge changes on ${(zoomed * 100).toFixed(0)}% of columns at 1 s, ${(wide * 100).toFixed(0)}% at 32 s; ${edges.info}`);
    }
    // Stems (only when models are provided: REBOXED_SPLEETER_DIR / REBOXED_STEM_MODEL for this test).
    const stemModels = (await window.rb.stems.status()).models;
    if (stemModels.fast || stemModels.hq) {
      const q = stemModels.fast ? 'fast' : 'hq';
      lib.setSetting('stemsQuality', q);
      await app.loadTrack(2, id128);
      for (let i = 0; i < 50 && !d3.loaded; i++) await new Promise((r) => setTimeout(r, 100));
      d3.seek(12);
      const t0 = performance.now();
      const saved = [];
      const offSaving = window.rb.stems.on('stems:job', (_id, _q, phase, done, total) => { if (phase === 'saving') saved.push(done / total); });
      const job = app.separateStems(id128, { deck: d3 });
      // Progressive: the first block lands at the play head well before the whole track is done.
      let firstAt = null;
      for (let i = 0; i < 600 && firstAt === null; i++) {
        if (d3.stemCoverage() > 0) firstAt = performance.now() - t0;
        else await new Promise((r) => setTimeout(r, 20));
      }
      const atHead = d3.stemsAt(12);
      const firstRanges = JSON.stringify(d3.stemRanges.map(([a, b]) => [+(a / 44100).toFixed(1), +(b / 44100).toFixed(1)])) + ` pos=${d3.position().toFixed(2)} dur=${d3.duration?.toFixed(1)}`;
      const partial = d3.stemCoverage();
      const meta = await job;
      offSaving();
      step('stem files: saving has its own progress', saved.length > 2 && saved.at(-1) > 0.999 && saved.every((v, i) => !i || v >= saved[i - 1]), saved.map((v) => v.toFixed(2)).join(' '));
      step('stem separation (progressive)', firstAt !== null && atHead && meta?.stems?.length === 4 && meta.frames > 44100 * 23,
        `${q}: first block after ${firstAt?.toFixed(0)} ms (coverage ${(partial * 100).toFixed(0)}%), playhead covered=${atHead}, total ${(performance.now() - t0).toFixed(0)} ms on ${meta?.ep} ${firstRanges}`);
      for (let i = 0; i < 50 && !d3.stemsComplete; i++) await new Promise((r) => setTimeout(r, 100));
      step('stems loaded on deck', d3.stemsReady && d3.stemsComplete && d3.stemCoverage() > 0.999 && d3.stemQuality === q && !!d3.stemEnv,
        `quality=${d3.stemQuality} coverage=${d3.stemCoverage().toFixed(3)} env=${!!d3.stemEnv} column=${lib.get(id128)?.stems}`);
      step('stem status hidden when idle', app.stemStatus.hidden && app.deckViews[2].stemSepBtn.textContent === q.toUpperCase(), app.deckViews[2].stemSepBtn.textContent);
      app.engine.setCrossfader(-1);
      d3.play();
      await new Promise((r) => setTimeout(r, 600));
      const full = app.engine.levels().channels[2];
      d3.soloStem(3); // vocals only: the synthetic track has no voice, so near silence
      await new Promise((r) => setTimeout(r, 600));
      const vocalsOnly = app.engine.levels().channels[2];
      d3.soloStem(3); // back to all stems
      d3.setStemOn(0, false); // drums off: the kick disappears but the drone stays
      await new Promise((r) => setTimeout(r, 600));
      const noDrums = app.engine.levels().channels[2];
      d3.setStemOn(0, true);
      step('stem solo / mute', vocalsOnly < full * 0.2 && noDrums > vocalsOnly, `full ${full.toFixed(3)}, vocals solo ${vocalsOnly.toFixed(3)}, no drums ${noDrums.toFixed(3)}`);
      d3.pause();
      app.engine.setCrossfader(0);
      if (q === 'fast' && stemModels.hq) {
        const t1 = performance.now();
        const hqJob = app.separateStems(id128, { quality: 'hq', deck: d3 });
        // while it runs: the stems row and the track rows are not rewritten for every block
        const seen = []; const mo = new MutationObserver((ms) => { for (const m of ms) seen.push(`${m.type}|${m.target.className ?? ''}`); });
        mo.observe(app.deckViews[2].stemRow, { attributes: true, childList: true, subtree: true });
        mo.observe(app.browser.body, { childList: true });
        const flick = () => { mo.disconnect(); return { rows: seen.filter((x) => x.startsWith('childList|tbody')).length, buttons: seen.filter((x) => /dbtn small stem /.test(x)).length, sep: seen.filter((x) => /stem-sep/.test(x)).length }; };
        // Screenshot while HQ runs: progress pill + button, coloured stem waveform with drums muted.
        d3.seek(6); d3.setStemOn(0, false);
        for (let i = 0; i < 300 && !((app.stemJobs.get(id128)?.done ?? 0) > 0); i++) await new Promise((r) => setTimeout(r, 100));
        await new Promise((r) => setTimeout(r, 400));
        await window.rb.smokeShot('stems');
        d3.setStemOn(0, true);
        const hq = await hqJob;
        const fl = flick();
        step('stems running: no flicker (track rows kept, stem buttons untouched)', fl.rows <= 3 && fl.buttons <= 4 && fl.sep < 60, JSON.stringify(fl));
        for (let i = 0; i < 50 && d3.stemQuality !== 'hq'; i++) await new Promise((r) => setTimeout(r, 100));
        step('stems upgrade to HQ', hq?.quality === 'hq' && d3.stemQuality === 'hq' && d3.stemsComplete && lib.get(id128)?.stems === 'hq',
          `${(performance.now() - t1).toFixed(0)} ms, deck quality=${d3.stemQuality}, column=${lib.get(id128)?.stems}`);
      }
      // Stems are kept as MP3 files in the library stems folder: <library>/stems/<track>/.
      const kept = await window.rb.stems.meta(id128, lib.get(id128).path);
      const mp3Ok = await window.rb.exists(`${kept?.dir}/vocals.mp3`);
      step('stems kept in the library stems folder (MP3)', kept?.format === 'mp3' && /stems.Kick 128$/.test(kept.dir) && mp3Ok, `${kept?.dir} quality=${kept?.quality} mp3=${mp3Ok}`);
      // MP3 stems line up with the track: first kick at the same sample (encoder delay removed).
      {
        const drums = await readStem(kept, 'drums');
        const orig = await app.analyzer.decode(lib.get(id128).path);
        const onset = (get, n) => { let max = 0; for (let i = 0; i < n; i++) max = Math.max(max, Math.abs(get(i))); for (let i = 0; i < n; i++) if (Math.abs(get(i)) > max * 0.5) return i; return -1; };
        const n = Math.min(44100 * 2, drums.length / 2);
        const a = onset((i) => drums[2 * i] / 32768, n);
        const ch = orig.getChannelData(0);
        const b = onset((i) => ch[Math.round(i * orig.sampleRate / 44100)], n);
        step('MP3 stems aligned with the track', drums.length / 2 === kept.frames && Math.abs(a - b) < 64, `frames ${drums.length / 2}/${kept.frames}, drums onset ${a}, track onset ${b}`);
        // Sampler capture takes what is heard: drums only -> exactly the drum stem; all parts -> the track.
        d3.stemMeta ??= kept;
        [1, 2, 3].forEach((k) => d3.setStemOn(k, false));
        const only = await app.deckAudio(d3, 8, 10);
        [1, 2, 3].forEach((k) => d3.setStemOn(k, true));
        const all = await app.deckAudio(d3, 8, 10);
        let diff = 0;
        for (let i = 0; i < only.chans[0].length; i++) diff = Math.max(diff, Math.abs(only.chans[0][i] - drums[2 * (8 * 44100 + i)] / 32768));
        step('capture: only the audible stems', only.parts?.join() === 'DRUMS' && diff < 1e-4 && all.parts === null && Math.abs(only.chans[0].length - 2 * 44100) < 2,
          `parts ${only.parts?.join('+')}, max diff vs drum stem ${diff.toExponential(1)}, all parts -> ${all.parts ?? 'track'}`);
      }
      // The stems of the whole collection, in the background: asked with the button, paused, a deck goes
      // first, done to the end. The queue never holds more than two of its tracks.
      {
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        const until = async (fn, ms = 60000) => { const t0 = performance.now(); while (!fn() && performance.now() - t0 < ms) await wait(30); return !!fn(); };
        const batch = app.stemBatch;
        lib.setSetting('stemsQuality', 'fast'); lib.setSetting('stemsProvider', 'cpu');
        app.browser.select('collection');
        const bare = lib.all().filter((t) => !t.stems).map((t) => t.id);
        app.browser.stemsBtn.click();
        await until(() => document.querySelector('.stem-ask'));
        const asked = document.querySelector('.stem-ask').innerText;
        await window.rb.smokeShot('stems-ask');
        document.querySelector('.dialog-buttons .primary').click();
        let most = 0; const look = setInterval(() => { most = Math.max(most, [...app.stemJobs.values()].filter((j) => j.background).length); }, 10);
        await until(() => [...app.stemJobs.values()].some((j) => j.background && j.done > 0));
        const kept = lib.settings.stemsBatch; const label = app.browser.stemsBtnText.textContent;
        batch.pause();
        // the block at work ends (a few seconds on a slow processor), then nothing moves any more
        const at = () => [...app.stemJobs.values()].map((j) => j.done).join();
        let last = at(); let since = performance.now(); let moves = 0;
        await until(() => { const now = at(); if (now !== last) { last = now; since = performance.now(); moves++; } return performance.now() - since > (quiet ? 8000 : 3000); }, 60000);
        const still = moves <= 1;
        app.browser.stemsBtn.click();
        const shown = document.querySelector('.sb-text')?.textContent ?? '';
        const deck = await app.separateStems(id128, { quality: lib.get(id128).stems, urgent: true, deck: d3 });
        const waited = batch.active && batch.job.made === 0;
        document.querySelector('.sb .dbtn').click(); // Go on
        document.querySelector('.dialog-buttons .primary').click();
        await until(() => !batch.active, 180000);
        clearInterval(look);
        const all = bare.every((id) => lib.get(id).stems === 'fast');
        step('stems of the whole collection in the background: asked, paused, a deck goes first, done to the end',
          bare.length > 1 && asked.includes(`${bare.length} track(s) to do`) && most <= 2 && !!kept && kept.ids === null && /^Stems 0/.test(label) && still && /Paused/.test(shown)
            && deck?.quality === lib.get(id128).stems && waited && all && !batch.active && !lib.settings.stemsBatch && !app.stemJobs.size && app.browser.stemsBtnText.textContent === 'Analyze stems',
          JSON.stringify({ bare: bare.length, asked: asked.slice(0, 60), most, kept, label, still, moves, shown, deck: deck?.quality, waited, all, left: app.stemJobs.size }));
        lib.setSetting('stemsProvider', 'auto');
      }
      // GPU engines: each one timed on FAST (a crash is recorded, not fatal), then a real track
      // separated on the GPU, stems compared with the CPU's.
      if (!quiet) {
        const speeds = {};
        for (const ep of STEM_ENGINES) { const r = await window.rb.stems.bench('fast', ep, 4); speeds[ep] = r.crashed ? 'crash' : r.speed ?? r.error; }
        const gpuOk = typeof speeds.webgpu === 'number' && speeds.webgpu > 0.2;
        const cpuMeta = await window.rb.stems.meta(id128, lib.get(id128).path);
        const cpuDrums = await readStem(cpuMeta, 'drums');
        const buf = await app.analyzer.decode(lib.get(id128).path);
        const off = new OfflineAudioContext({ numberOfChannels: 2, length: Math.ceil(buf.duration * 44100), sampleRate: 44100 });
        const src = off.createBufferSource(); src.buffer = buf; src.connect(off.destination); src.start();
        const r44 = await off.startRendering();
        const t0 = performance.now();
        await app.feedStems('smoke-gpu', r44.getChannelData(0), r44.getChannelData(1));
        const gpuMeta = await window.rb.stems.separate('smoke-gpu', { quality: 'fast', ep: 'webgpu', format: 'wav' });
        const gpuSec = (performance.now() - t0) / 1000;
        const gpuDrums = await readStem(gpuMeta, 'drums');
        let e = 0; let p = 0;
        // Compare with the FAST CPU result only if the kept stems are FAST (HQ differs by design).
        const comparable = cpuMeta.quality === 'fast';
        for (let i = 0; comparable && i < Math.min(cpuDrums.length, gpuDrums.length); i++) { e += (gpuDrums[i] - cpuDrums[i]) ** 2; p += cpuDrums[i] ** 2; }
        const snr = comparable ? 10 * Math.log10(p / Math.max(1, e)) : null;
        step('stems on the GPU (WebGPU)', gpuOk && gpuMeta?.ep === 'webgpu' && gpuMeta.frames === cpuMeta.frames && (snr === null || snr > 8),
          `speeds FAST: ${Object.entries(speeds).map(([k, v]) => `${k} ${typeof v === 'number' ? `${v.toFixed(1)}x` : v}`).join(', ')} · track on WebGPU in ${gpuSec.toFixed(1)} s, ${gpuMeta?.frames} frames${snr === null ? '' : `, drums vs CPU ${snr.toFixed(1)} dB`}`);
        lib.setSetting('stemsBench', { fast: speeds });
        step('stems engine Auto', app.stemEngine('fast') === pickEngine('auto', speeds) && app.stemEngine('hq') === 'cpu', `fast → ${app.stemEngine('fast')}, hq (not tested) → ${app.stemEngine('hq')}`);
        lib.setSetting('stemsBench', null);
      }
      lib.setSetting('stemsQuality', 'auto');
    } else {
      report.steps.push({ name: 'stems (skipped: no model)', ok: true, info: '' });
    }

    // ---- every Beat FX measured offline: how much the sound changes along the LEVEL/DEPTH travel ----
    {
      const { buildFx, BEAT_FX: ALL } = await import('./audio/fx.js');
      const rate = 48000; const secs = 2.5;
      const noise = (() => { let x = 7; const a = new Float32Array(rate * secs); let lp = 0; for (let i = 0; i < a.length; i++) { x = (x * 16807) % 2147483647; lp += ((x / 2147483647) * 2 - 1 - lp) * 0.3; a[i] = lp * 0.8; } return a; })();
      const measure = async (id, depth) => {
        const ctx = new OfflineAudioContext(2, rate * secs, rate);
        await ctx.audioWorklet.addModule(new URL('./audio/fx-processor.js', import.meta.url));
        const buf = ctx.createBuffer(2, noise.length, rate); buf.copyToChannel(noise, 0); buf.copyToChannel(noise, 1);
        const src = ctx.createBufferSource(); src.buffer = buf;
        const fx = buildFx(ctx, id); fx.setBeat(0.5); fx.setDepth(depth);
        const dry = ctx.createGain(); dry.gain.value = fx.dryLevel(depth);
        src.connect(dry); dry.connect(ctx.destination); src.connect(fx.input); fx.output.connect(ctx.destination);
        src.start();
        const out = (await ctx.startRendering()).getChannelData(0);
        fx.stop?.();
        let e = 0; let ref = 0;
        for (let i = rate * 0.5; i < rate * secs; i++) { const d = out[i] - noise[i]; e += d * d; ref += noise[i] * noise[i]; }
        return Math.sqrt(e / ref);
      };
      const rows = []; const bad = [];
      // ROLL, VINYL BRAKE, PITCH, HELIX get their settings by message, which an offline render does not wait for
      for (const { id } of ALL.filter((x) => !['ROLL', 'REV ROLL', 'VINYL BRAKE', 'PITCH', 'HELIX'].includes(x.id))) {
        const v = [];
        for (const d of [0.1, 0.25, 0.5, 0.75, 1]) v.push(await measure(id, d));
        rows.push(`${id} ${v.map((x) => x.toFixed(2)).join('/')}`);
        const rising = v.every((x, i) => i === 0 || x >= v[i - 1] - 0.05);
        if (!rising || v[1] < 0.2 * v[4] || v[4] < 0.45) bad.push(id);
      }
      app.fxTable = rows;
      step('every Beat FX: LEVEL/DEPTH changes the sound along its whole travel (none silent early, none weak at the end)', !bad.length,
        `${bad.length ? `off: ${bad.join(', ')} · ` : ''}${rows.join(' | ')}`);
    }

    // ---- DDJ-GRV6 (virtual port: exact messages from its rekordbox mapping) ----
    {
      await app.plugins.refresh();
      const grvPlugin = app.plugins.forPort('DDJ-GRV6');
      step('plugins: built-in controllers listed', ['pioneer-ddj-grv6', 'pioneer-ddj-flx4', 'pioneer-ddj-flx2', 'pioneer-ddj-flx6', 'pioneer-ddj-flx10'].every((id) => app.plugins.all.some((p) => p.id === id && !app.plugins.problem(p))) && grvPlugin?.id === 'pioneer-ddj-grv6' && app.plugins.forPort('DDJ-FLX4 MIDI 1')?.id === 'pioneer-ddj-flx4',
        app.plugins.all.map((p) => p.id).join(', '));
      const profile = await app.plugins.mapping(grvPlugin);
      const sent = [];
      const grv = app.midi.attachDriver('virtual-grv6', profile, (b) => sent.push(b), 'DDJ-GRV6 (virtual)', grvPlugin);
      const tx = (...msgs) => msgs.forEach((m) => grv.receive(m));
      const press = (st, d1v) => tx([st, d1v, 0x7f], [st & 0x0f | 0x80, d1v, 0]);
      const hires = (st, cc, v14) => tx([st, cc, v14 >> 7], [st, cc + 0x20, v14 & 0x7f]);
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      // On connection: the lights first, then the request for every fader and knob position.
      {
        await wait(300);
        const isAsk = (b) => b[0] === 0xf0 && b[1] === 0 && b[2] === 0x40 && b[3] === 5 && b.at(-3) === 3 && b.at(-2) === 1 && b.at(-1) === 0xf7;
        const asks = sent.filter(isAsk).length;
        const firstAsk = sent.findIndex(isAsk);
        const { statusRequests } = await import('./ui/midi.js');
        const others = statusRequests('Mixtrack Platinum FX').length;
        step('controller asked for its fader and knob positions on connection (Pioneer only, after the lights)', asks >= 30 && firstAsk > 0 && others === 0,
          `${asks} requests, first after ${firstAsk} light messages · other brand: ${others}`);
      }
      d1.pause(); d2.pause(); d3.pause(); d4.pause();
      // Load via browser encoder + LOAD (deck 2), then play/pause deck 2 from the controller.
      app.browser.select('collection');
      app.browser.setFocus('list');
      app.browser.anchor = 0;
      tx([0xb6, 0x40, 0x01]);
      const want = app.browser.currentTrackId();
      press(0x96, 0x47);
      // Deck 2 may already hold this track (automix): wait for the new load to finish, not just the id.
      for (let k = 0; k < 50 && (d2.loading || d2.track?.id !== want); k++) await wait(100);
      step('grv6 browse + load', d2.track?.id === want, app.library.get(want)?.title);
      const pre = `before: playing=${d2.playing} seq=${d2.seq} rep=${JSON.stringify(d2.lastReport)}`;
      press(0x91, 0x0b);
      await wait(200);
      step('grv6 play', d2.playing, `${pre} | after: seq=${d2.seq} rep=${JSON.stringify(d2.lastReport)} loaded=${d2.loaded} dur=${d2.duration} stems=${d2.stemsReady}`);
      press(0x91, 0x0b);
      // Mixer: 14-bit channel fader, EQ low kill, crossfader.
      hires(0xb1, 0x13, 0);
      hires(0xb0, 0x0f, 0);
      hires(0xb6, 0x1f, 0);
      step('grv6 mixer', app.engine.channels[1].state.fader < 0.01 && app.engine.channels[0].state.eq.low <= -39 && app.engine.crossfader < -0.99,
        `fader2=${app.engine.channels[1].state.fader.toFixed(3)} low1=${app.engine.channels[0].state.eq.low.toFixed(1)} xf=${app.engine.crossfader.toFixed(2)}`);
      hires(0xb1, 0x13, 16383); hires(0xb0, 0x0f, 8192); hires(0xb6, 0x1f, 8192);
      // EQ centre detent = flat (0 dB), like the on-screen knob.
      const eqMid = app.engine.channels[0].state.eq.low;
      hires(0xb0, 0x0f, 16383);
      const eqTop = app.engine.channels[0].state.eq.low;
      hires(0xb0, 0x0f, 8192);
      step('grv6 EQ centre = 0 dB', Math.abs(eqMid) < 0.1 && Math.abs(eqTop - 6) < 0.1, `centre ${eqMid.toFixed(2)} dB, right ${eqTop.toFixed(2)} dB`);
      // Pads: hot cue B (deck 1, pad 2), beat loop pad 5 (= 4 beats).
      d1.play();
      d1.deleteHotCue(1);
      press(0x97, 0x01);
      press(0x97, 0x64);
      step('grv6 pads', !!d1.hotCue(1) && d1.loop?.beats === 4, `hotcueB=${!!d1.hotCue(1)} loop=${d1.loop?.beats}`);
      d1.exitLoop();
      // Pad mode buttons open the matching pad page on screen; a page picked on screen moves the controller.
      {
        const v = app.deckViews[0];
        const pages = [];
        press(0x90, 107); pages.push(v.padMode); // PAD FX
        press(0x90, 30); pages.push(v.padMode); // STEMS
        press(0x90, 34); pages.push(v.padMode); // SAMPLER
        press(0x90, 27); pages.push(v.padMode); // HOT CUE
        v.setPadMode('BEAT JUMP');
        const ctrlMode = grv.decks[0].mode;
        v.setPadMode('HOT CUE');
        const ks0 = d1.keySync;
        press(0x90, 101); // KEY SYNC
        const ks1 = d1.keySync;
        press(0x90, 101);
        step('grv6 pad mode buttons -> pad pages', pages.join() === 'PAD FX,STEMS,SAMPLER,HOT CUE' && ctrlMode === 'BEAT JUMP' && !ks0 && ks1 && !d1.keySync,
          `pages ${pages.join(' → ')} · screen BEAT JUMP → controller ${ctrlMode} · KEY SYNC ${ks0}→${ks1}→${d1.keySync}`);
      }
      // Real-GRV6 feedback (1.13.1): SHIFT + jog, LOOP IN held, CALL < > on a loop, MEMORY, hot cue in a loop.
      {
        d1.exitLoop(); d1.seek(2); d1.play(); // back from the end of the 24 s test track
        await wait(100);
        // SHIFT held + platter touched + turned: no scratch, the play head moves forward fast. With
        // SHIFT the GRV6 sends the platter on CC 0x29 (JogSearch, commented out in rekordbox's mapping).
        tx([0x90, 0x3f, 0x7f]);              // SHIFT
        tx([0x90, 0x67, 0x7f]);              // JogTouch (with SHIFT)
        const p0 = d1.position();
        for (let k = 0; k < 20; k++) tx([0xb0, 0x29, 0x45]); // JogSearch +5 x 20
        await wait(300);
        const searched = d1.position() - p0;
        const noScratch = !d1.scratching;
        tx([0x80, 0x67, 0]); tx([0x80, 0x3f, 0]);
        step('grv6 SHIFT + jog = fast search, no scratch', noScratch && searched > 2, `moved ${searched.toFixed(2)} s, scratching ${!noScratch}`);
        // LOOP IN held: the loop starts on the beat where it was pressed, not where the long press registers.
        d1.exitLoop(); d1.setBeatLoopSize(1);
        tx([0x90, 0x10, 0x7f]);              // LOOP IN pressed
        const pressedAt = d1.pendingLoopIn;
        await wait(600);                     // the controller sends the long press later
        tx([0x90, 0x14, 0x7f]); tx([0x80, 0x14, 0]); tx([0x80, 0x10, 0]);
        const longLoop = d1.loop ? { ...d1.loop } : null;
        step('grv6 LOOP IN held: loop from the press', longLoop && Math.abs(longLoop.start - pressedAt) < 1e-6 && longLoop.beats === 1 && d1.pendingLoopIn === undefined,
          `pressed at ${pressedAt?.toFixed(3)} s, loop ${longLoop?.start.toFixed(3)}–${longLoop?.end.toFixed(3)} (${longLoop?.beats} beat)`);
        // CALL < > like the hardware: it sends LOOP 1/2X / 2X (0x12 / 0x13) only while Reboxed's
        // GetLoopActive LED (0x9F 0x04) says a loop plays, else MEMORY CALL (0x51 / 0x53).
        const loopLed = () => { const m = [...sent].reverse().find(([st, n]) => st === 0x9f && n === 0x04); return !!m && m[2] > 0; };
        const call = (dir) => press(0x90, loopLed() ? (dir < 0 ? 0x12 : 0x13) : (dir < 0 ? 0x51 : 0x53));
        d1.beatLoop(4);
        await wait(120);                     // LEDs are refreshed at 30 Hz
        const ledOn = loopLed();
        call(-1); const half = d1.currentLoopBeats();
        await wait(120);
        call(1); await wait(60); call(1); const dbl = d1.currentLoopBeats();
        // Even if the LED were late (memory call message during a loop), the loop is resized.
        press(0x90, 0x51); const lateLed = d1.currentLoopBeats();
        step('grv6 CALL < > halve / double the loop', ledOn && Math.abs(half - 2) < 1e-6 && Math.abs(dbl - 8) < 1e-6 && Math.abs(lateLed - 4) < 1e-6,
          `loop LED ${ledOn} · 4 → ${half} → ${dbl} beats · memory-call message during the loop → ${lateLed}`);
        // MEMORY adds a memory cue; a point hot cue leaves the loop.
        const memBefore = d1.memoryCues().length;
        press(0x90, 0x3d);
        const memAfter = d1.memoryCues().length;
        d1.setCues((d1.track.cues ?? []).filter((c) => !(c.kind === 'hot' && c.slot === 2)));
        d1.exitLoop(); d1.seek(2); d1.hotCuePress(2);   // hot cue C at 2 s
        d1.seek(8); d1.beatLoop(2);
        d1.hotCuePress(2);
        const leftLoop = !d1.loop;
        step('grv6 MEMORY; hot cue leaves the loop', memAfter === memBefore + 1 && leftLoop, `memory cues ${memBefore} → ${memAfter} · loop after hot cue: ${!leftLoop}`);
        // BEAT JUMP pads as rekordbox: -1/4 +1/4 -1/2 +1/2 -1 +1 -2 +2.
        app.deckViews[0].setPadMode('BEAT JUMP');
        const jumpLabels = app.deckViews[0].pads.map((p) => p.querySelector('.pad-letter').textContent).join(' ');
        app.deckViews[0].setPadMode('HOT CUE');
        step('beat jump pads start with 1/4 and 1/2', jumpLabels === '-1/4 +1/4 -1/2 +1/2 -1 +1 -2 +2', jumpLabels);
        d1.setBeatLoopSize(4);
        // CUE held + PLAY: the preview goes on once CUE is let go; without PLAY it goes back to the cue.
        d1.exitLoop(); d1.pause(); d1.cuePoint = 3; d1.seek(3); await wait(60);
        d1.cueDown(); await wait(150); d1.cueUp(); await wait(60);
        const back = !d1.playing && Math.abs(d1.position() - 3) < 0.02;
        d1.cueDown(); await wait(150); press(0x90, 0x0b); d1.cueUp(); await wait(200);
        const goesOn = d1.playing && d1.position() > 3.2;
        press(0x90, 0x0b); const stops = !d1.playing;
        step('CUE held + PLAY keeps playing', back && goesOn && stops, `back ${back} · goes on ${goesOn} at ${d1.position().toFixed(2)} s · PLAY pauses ${stops}`);
        // Round controls are round; the list of effects a controller's button goes through.
        const oval = [...document.querySelectorAll('.app .knob-dial, .app .transport')].filter((e) => e.offsetWidth && Math.abs(e.offsetWidth - e.offsetHeight) > 1).length;
        const { showFxList } = await import('./ui/fx-list.js');
        showFxList('BEAT FX', ['A', 'B', 'C'], 'A'); showFxList('BEAT FX', ['A', 'B', 'C'], 'B');
        const fxl = document.querySelectorAll('.fx-list');
        const at = fxl[0]?.querySelector('.on')?.textContent; const pos = fxl[0]?.querySelector('.fx-list-pos')?.textContent;
        step('round controls; list of effects', !oval && fxl.length === 1 && at === 'B' && pos === '2 / 3', `${oval} not round · ${fxl.length} list, ${at} ${pos}`);
        d1.play(); // as it was: the tempo check below needs a deck that plays
      }
      // Tempo slider with soft takeover: far away -> ignored, centre -> caught, then moves.
      d1.setTempoPct(0);
      hires(0xb0, 0x00, 16383);
      const ignored = Math.abs(d1.tempoPct) < 0.01;
      hires(0xb0, 0x00, 8192);
      hires(0xb0, 0x00, 12288);
      step('grv6 tempo (soft takeover)', ignored && Math.abs(d1.tempoPct - d1.tempoRange * 0.5) < 0.1, `pct=${d1.tempoPct.toFixed(2)}`);
      d1.setTempoPct(0);
      // Jog scratch: touch, spin forward, release.
      d1.pause();
      d1.seek(5); // automix left deck 1 at the very end of its track
      await wait(50);
      const before = d1.position();
      tx([0x90, 0x36, 0x7f]);
      const touched = d1.scratching;
      for (let k = 0; k < 20; k++) { tx([0xb0, 0x22, 0x40 + 20]); await wait(10); }
      await wait(150);
      const mid = JSON.stringify(d1.lastReport);
      tx([0x90, 0x36, 0x00]);
      const moved = d1.position() - before;
      step('grv6 jog scratch', moved > 0.3, `moved ${moved.toFixed(2)} s touched=${touched} vinyl=${d1.vinyl} loaded=${d1.loaded} report=${mid}`);
      // Beat FX: select ECHO, assign CH2, on.
      press(0x94, 0x21); press(0x94, 0x11); press(0x94, 0x47);
      step('grv6 beat fx', app.engine.fx.effectId === 'ECHO' && app.engine.fx.target === 'ch2' && app.engine.fx.on, `${app.engine.fx.effectId} ${app.engine.fx.target} ${app.engine.fx.on}`);
      press(0x94, 0x47);
      // Groove Circuit + PART ISOLATOR on a deck that has stems.
      if (d3.stemsReady) {
        d3.play();
        hires(0xb2, 0x08, 0);   // PART ISOLATOR VOCAL knob fully left
        const labels = [...app.mixer.stripsEl.querySelectorAll('.strip.ch3 .knob .knob-label')].map((l) => l.textContent).join(',');
        step('grv6 part isolator (HI vocal, MID inst+bass, LOW drums)', d3.stemGains[3] === 0 && d3.partIso && labels.includes('VOCAL,INST,DRUMS'),
          `${JSON.stringify(d3.stemGains)} · ch3 knobs ${labels}`);
        hires(0xb2, 0x08, 16383);
        d3.setPartIso(false);
        const g3 = app.groove[2];
        // Built-in loops: bank A slot 2 (Techno) plays at once, at the deck's tempo.
        press(0x92, 0x01);      // DRUM SWAP 2
        await wait(150);
        const builtin = g3.isPlaying(1) && g3.slot(1).builtin === 1;
        const loopRate = [...g3.playing.values()][0]?.src.playbackRate.value;
        press(0x92, 0x01);
        step('grv6 drum swap built-in loop', builtin && Math.abs(loopRate - 1) < 0.01, `${g3.slot(1).name} rate=${loopRate}`);
        // DRUM CAPTURE (rekordbox): CAPTURE arms it, the slot pressed next receives the drums.
        press(0x92, 0x08);      // DRUM CAPTURE on
        const armed = g3.captureArmed;
        press(0x92, 0x00);      // DRUM SWAP 1 receives the capture (does not play)
        for (let k = 0; k < 30 && !g3.slot(0).captured; k++) await wait(100);
        const capturedNotPlaying = !!g3.slot(0).captured && !g3.isPlaying(0) && !g3.captureArmed;
        press(0x92, 0x00);      // DRUM SWAP 1 plays it
        await wait(200);
        step('grv6 drum capture + swap', armed && capturedNotPlaying && g3.isPlaying(0), `armed ${armed}, captured into A1 ${capturedNotPlaying} (${g3.slot(0).name}), then plays ${g3.isPlaying(0)}`);
        press(0x92, 0x00);
        // DRUM SWAP editor: 8 slots; built-in loop, eject and gain are kept in the settings.
        {
          const editing = app.openDrumSwapEditor(2);
          await wait(300);
          const cards = document.querySelectorAll('.dse-card').length;
          const sel = document.querySelectorAll('.dse-source')[5]; // B2
          sel.value = 'builtin:0'; sel.dispatchEvent(new Event('change'));
          [...document.querySelectorAll('.dse-card')][7].querySelector('button[title="Empty this slot"]').click(); // B4
          const gainIn = document.querySelectorAll('.dse-gain')[5];
          gainIn.value = '1.5'; gainIn.dispatchEvent(new Event('input')); gainIn.dispatchEvent(new Event('change'));
          await window.rb.smokeShot('drum-swap');
          document.querySelector('.dialog:has(.dse) .dialog-buttons button').click();
          await editing;
          const kept = app.library.settings.grooveSlots ?? {};
          step('drum swap editor', cards === 8 && g3.slots[1][1].builtin === 0 && g3.slots[1][1].gain === 1.5 && g3.slots[1][3] === null
            && kept['2:1:1']?.builtin === 0 && kept['2:1:1']?.gain === 1.5 && kept['2:1:3']?.empty,
          `${cards} slots · B2 ${g3.slots[1][1].name} ${g3.slots[1][1].gain} · B4 ${g3.slots[1][3]} · saved ${JSON.stringify(kept)}`);
          g3.reset(1, 1); g3.reset(1, 3); app.saveGrooveSlot(2, 1, 1); app.saveGrooveSlot(2, 1, 3);
        }
        // DRUM ROLL: 1/8 held, then 1/4 too, then 1/8 released: the same captured drum keeps rolling.
        tx([0x92, 0x04, 0x7f]); await wait(300);
        const roll0 = d3.rollStart;
        tx([0x92, 0x05, 0x7f]); await wait(300);
        const roll1 = d3.rollStart;
        tx([0x82, 0x04, 0]); await wait(100);
        const roll2 = d3.rollStart;
        tx([0x82, 0x05, 0]);
        step('grv6 drum roll keeps the captured drum', roll0 != null && roll1 === roll0 && roll2 === roll0 && d3.rollStart == null,
          `captured at ${roll0?.toFixed(3)} s · with 1/4 too ${roll1?.toFixed(3)} · after releasing 1/8 ${roll2?.toFixed(3)} · released ${d3.rollStart}`);
        // DRUM RELEASE FX: SHIFT cycles the type; held BRAKE takes the kick out of the mix.
        app.engine.setCrossfader(-1);
        // Mean level over a window (an instant reading depends on where the kick falls).
        const meanOver = async (ms) => { let a = 0; let n = 0; for (let t = 0; t < ms; t += 20) { a += app.engine.levels().channels[2]; n++; await wait(20); } return a / n; };
        // Every type takes the drums out while held. Only the drum part plays during this test (the
        // other parts muted), so the level is the drums' own: from the same place of the track, at
        // least 60 % of it is gone while the release FX is held.
        const from = 4;
        [1, 2, 3].forEach((k) => d3.setStemOn(k, false));
        d3.seek(from); await wait(300);
        const withDrums = await meanOver(800);
        const kills = [];
        let allKill = true;
        for (const type of RELEASE_FX) {
          d3.releaseFx = type;
          d3.seek(from); await wait(100);
          tx([0x92, 0x24, 0x7f]); await wait(1200);
          const released = await meanOver(800);
          tx([0x82, 0x24, 0]);
          const kill = 1 - released / Math.max(1e-6, withDrums);
          kills.push(`${type} ${(kill * 100).toFixed(0)}%`);
          if (!(kill > 0.6)) allKill = false;
        }
        [1, 2, 3].forEach((k) => d3.setStemOn(k, true));
        kills.unshift(`drums alone ${withDrums.toFixed(3)} ·`);
        d3.releaseFx = RELEASE_FX[0];
        press(0x92, 0x26);      // SHIFT + DRUM RELEASE FX: next type
        const next = d3.releaseFx;
        step('grv6 drum release fx (every type kills the drums)', allKill && next === RELEASE_FX[1], `${kills.join(' · ')} · SHIFT → ${next}`);
        d3.releaseFx = RELEASE_FX[0];
        // FX PART SELECT (STEMS pad mode, bottom row): drums only through the Beat FX. With the FX off
        // the channel must sound the same (parts + rest = whole).
        press(0x92, 0x1e);      // STEMS pad mode
        await wait(200);
        const whole = await meanOver(1500);
        press(0x9b, 0x17);      // FX PART SELECT DRUMS (deck 3)
        await wait(200);
        const split = await meanOver(1500);
        const partLed = sent.some(([st, d1v, v]) => st === 0x9b && d1v === 0x17 && v === 0x7f);
        step('grv6 fx part select', d3.fxParts[0] && app.engine.channels[2].partMode && partLed && app.deckViews[2].padMode === 'STEMS'
          && split > whole * 0.8 && split < whole * 1.25, `mean level whole ${whole.toFixed(3)} / drums via FX ${split.toFixed(3)}, led=${partLed}`);
        // What the Beat FX receives (its input bus): the whole channel, or only the selected part.
        const fxTap = app.engine.ctx.createAnalyser(); fxTap.fftSize = 2048;
        app.engine.channels[2].insert.in.connect(fxTap);
        const tapBuf = new Float32Array(2048);
        const fxIn = async (ms) => {
          let a = 0; let n = 0;
          for (let t = 0; t < ms; t += 20) { fxTap.getFloatTimeDomainData(tapBuf); let e = 0; for (const v of tapBuf) e += v * v; a += Math.sqrt(e / tapBuf.length); n++; await wait(20); }
          return a / n;
        };
        const inDrums = await fxIn(1200);       // DRUMS selected (from above)
        press(0x9b, 0x17); press(0x9b, 0x14);   // DRUMS off, VOCAL on
        await wait(200);
        const inVocal = await fxIn(1200);
        press(0x9b, 0x14);                      // none: the whole channel goes to the FX again
        await wait(200);
        const inWhole = await fxIn(1200);
        app.engine.channels[2].insert.in.disconnect(fxTap);
        step('grv6 fx part select: FX gets only the part', inVocal < inDrums * 0.5 && inDrums < inWhole * 0.8 && !d3.fxParts.some(Boolean) && !app.engine.channels[2].partMode,
          `FX input rms: drums ${inDrums.toFixed(4)}, vocal ${inVocal.toFixed(4)}, whole ${inWhole.toFixed(4)}`);
        // On-screen GROOVE pads.
        app.deckViews[2].setPadMode('GROOVE');
        const pads = app.deckViews[2].pads.map((x) => x.textContent);
        await wait(200);
        await window.rb.smokeShot('groove');
        step('ui groove pads', pads[0].startsWith('A1') && pads[5] === 'CAP4 beats' && pads[7] === `REL${RELEASE_FX[0]}`, JSON.stringify(pads));
        app.deckViews[2].setPadMode('HOT CUE');
        app.engine.setCrossfader(0);
        d3.pause();
      } else {
        report.steps.push({ name: 'grv6 groove circuit (skipped: no stems)', ok: true, info: '' });
      }
      // LEDs: deck 1 hot cue B lit, VU meters and jog ring sent.
      sent.length = 0;
      grv.updateLeds(true);
      const has = (a, b) => sent.some((m) => m[0] === a && m[1] === b);
      step('grv6 leds', sent.some((m) => m[0] === 0x97 && m[1] === 0x01 && m[2] === 0x7f) && has(0xb0, 0x02) && has(0xbf, 0x00) && has(0x90, 0x0b),
        `${sent.length} messages`);
      // 4-channel output: works only on a 4-channel device; on stereo it must refuse cleanly.
      let quadInfo;
      try { app.engine.setOutputLayout('quad'); quadInfo = 'quad active'; app.engine.setOutputLayout('stereo'); } catch (err) { quadInfo = err.message; }
      step('grv6 audio layout', /quad active|channels/.test(quadInfo), quadInfo);
      app.midi.controllers.delete('virtual-grv6');
    }

    // ---- DDJ-FLX10 (virtual port): where its mapping differs from the GRV6 ----
    {
      const flxPlugin = app.plugins.forPort('DDJ-FLX10');
      const flx = app.midi.attachDriver('virtual-flx10', await app.plugins.mapping(flxPlugin), () => {}, 'DDJ-FLX10 (virtual)', flxPlugin);
      const tx = (...msgs) => msgs.forEach((m) => flx.receive(m));
      const press = (st, d1v) => tx([st, d1v, 0x7f], [st & 0x0f | 0x80, d1v, 0]);
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      d1.pause();
      d1.exitLoop?.();
      d1.seek(2);
      // SHIFT rows carry no deck column on the FLX10 (one per MIDI channel); SHIFT + jog = search.
      tx([0x90, 0x3f, 0x7f]);
      const from = d1.position();
      for (let k = 0; k < 20; k++) tx([0xb0, 0x22, 0x50]);
      await wait(50);
      const searched = d1.position() - from;
      tx([0x80, 0x3f, 0]);
      step('flx10 SHIFT + jog = search', flx.decks[0].shift === false && searched > 1 && !d1.scratching, `moved ${searched.toFixed(2)} s`);
      // MEMORY CUE CALL < has its own button: it calls the memory cue and leaves a playing loop's size alone.
      if (!d1.memoryCues().length) { d1.seek(1); d1.addMemoryCue(); }
      d1.seek(8);
      d1.beatLoop(4);
      const loopBefore = d1.currentLoopBeats();
      press(0x90, 0x51);
      await wait(50);
      const loopAfter = d1.loop ? d1.currentLoopBeats() : null;
      step('flx10 MEMORY CUE CALL does not resize the loop', loopAfter === null || Math.abs(loopAfter - loopBefore) < 1e-6, `loop ${loopBefore} → ${loopAfter ?? 'left'} beats, play head ${d1.position().toFixed(2)} s`);
      d1.exitLoop?.();
      // BEAT GRID SLIDE held + jog moves the grid; released, the jog is a jog again.
      const gridBefore = d1.grid;
      press(0x90, 0x0a); // SLIDE alone: nothing moves
      tx([0x90, 0x0a, 0x7f], [0xb0, 0x22, 0x44]);
      const slid = JSON.stringify(d1.grid) !== JSON.stringify(gridBefore);
      tx([0x80, 0x0a, 0]);
      const afterSlide = JSON.stringify(d1.grid);
      tx([0xb0, 0x23, 0x44]);
      step('flx10 BEAT GRID SLIDE + jog', slid && JSON.stringify(d1.grid) === afterSlide, `grid ${gridBefore?.firstBeat?.toFixed?.(4)} → ${d1.grid?.firstBeat?.toFixed?.(4)}`);
      if (gridBefore && !d1.track.gridLocked) app.setTrackGrid(d1, gridBefore);
      // SAMPLER CUE / VOLUME (global rows on channel 7).
      press(0x96, 0x69);
      const cueOn = app.sampler.cue === true;
      press(0x96, 0x69);
      tx([0xb6, 0x03, 0x40], [0xb6, 0x23, 0x00]);
      step('flx10 SAMPLER CUE / VOLUME', cueOn && app.sampler.cue === false && Math.abs(app.samplerView.volume.getValue() - 0.6) < 0.02, `volume knob ${app.samplerView.volume.getValue().toFixed(3)}`);
      app.samplerView.setVolume(0.8);
      // FX PART SELECT is global on the FLX10: it applies to the Beat FX's channel.
      if (d3.stemsReady) {
        app.engine.fx.setTarget('ch3');
        press(0x96, 0x1b);
        const on = d3.fxParts[3];
        press(0x96, 0x1b);
        step('flx10 FX PART SELECT (global, Beat FX channel)', on && !d3.fxParts[3], `vocal part on deck 3: ${on}`);
      }
      step('flx10: every message handled', flx.unknown.size === 0, [...flx.unknown].join(', '));
      app.midi.controllers.delete('virtual-flx10');
    }

    // ---- rekordbox import tool: a rekordbox.xml with edited info, cues, a playlist and a missing file ----
    {
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      const k140 = lib.all().find((t) => t.title === 'Kick 140');
      const struct = lib.all().find((t) => t.title === 'Structure');
      const lost = { id: 'lost', path: `${dir}/gone/Lost.mp3`, title: 'Lost', artist: 'Nobody', cues: [{ kind: 'hot', slot: 0, start: 3 }] };
      const xml = exportRekordboxXml({
        tracks: [{ ...k140, title: 'Kick 140 (rb)', comments: 'from rekordbox', rating: 5, genre: 'Techno',
          cues: [{ kind: 'hot', slot: 3, start: 2, name: 'Drop', color: '#28e214' }, { kind: 'memory', start: 1, name: 'Mem', color: '#ff0000' }] }, struct, lost],
        playlists: [{ type: 'folder', name: 'Sets', children: [{ type: 'playlist', name: 'Imported set', trackIds: [k140.id, struct.id, 'lost'] }] }],
      });
      const file = `${dir}/rekordbox.xml`;
      await window.rb.writeFile(file, xml);
      const done = app.importXml(file);
      let stats = null;
      for (let k = 0; k < 50 && !(stats = document.querySelector('.rbi-stats')); k++) await wait(100);
      for (let k = 0; k < 50 && !document.querySelector('.rbi-warn, .rbi-ok'); k++) await wait(100);
      const warn = document.querySelector('.rbi-warn')?.textContent ?? '';
      await wait(200);
      await window.rb.smokeShot('rbimport');
      [...document.querySelectorAll('.rbi-dialog .dialog-buttons button')].find((b) => b.classList.contains('primary'))?.click();
      for (let k = 0; k < 50 && !document.querySelector('.rbi-report'); k++) await wait(100);
      document.querySelector('.rbi-dialog .dialog-buttons button.primary')?.click();
      const r = await done;
      const t = lib.get(k140.id);
      const folder = lib.playlists.find((n) => n.importSource === 'rekordbox');
      const set = folder?.children[0]?.children[0];
      step('rekordbox import tool', !!stats && /1 music file not found/.test(warn) && r?.added === 1 && r?.updated === 2
        && t.title === 'Kick 140 (rb)' && t.comments === 'from rekordbox' && t.rating === 5 && t.genre === 'Techno'
        && t.cues.some((c) => c.kind === 'hot' && c.slot === 3 && c.name === 'Drop') && t.cues.some((c) => c.kind === 'memory' && c.name === 'Mem')
        && set?.name === 'Imported set' && set.trackIds.length === 3 && lib.all().find((x) => x.title === 'Lost')?.missing === true,
        `report=${JSON.stringify(r)} warn="${warn.slice(0, 60)}" set=${set?.name}:${set?.trackIds.length} title=${t.title} cues=${t.cues.length}`);
      // Re-import: same "rekordbox" folder, no duplicates.
      const again = lib.importRekordbox(importRekordboxXml(xml), {});
      step('rekordbox re-import (no duplicates)', again.added === 0 && lib.playlists.filter((n) => n.importSource === 'rekordbox').length === 1
        && lib.all().filter((x) => x.title === 'Lost').length === 1, JSON.stringify(again));
      // 1.58.2: an imported MP3 is put on the clock of its sound (the encoder's note in its first frame says by how much)
      const head = new Uint8Array(4096);
      const put = (at, text) => [...text].forEach((c, i) => { head[at + i] = c.charCodeAt(0); });
      head.set([0xff, 0xfb, 0x90, 0]); put(36, 'Info'); head[43] = 15; put(156, 'Lavc61.3'); head[177] = 36;
      await window.rb.writeFile(`${dir}/late.mp3`, head);
      lib.tracks.set('late', { id: 'late', path: `${dir}/late.mp3`, title: 'Late', source: 'rekordbox', beatgrid: { bpm: 120, firstBeat: 0.525, beat: 1 }, cues: [{ kind: 'hot', slot: 0, start: 10.025 }] });
      const moved = await app.alignImported(['late']);
      const late = lib.get('late');
      const [out] = await app.forOtherSoftware([late]);
      step('imported MP3: grid and cues on the beat heard here, given back to the other software as they were', moved === 1 && late.beatgrid.firstBeat === 0.5 && late.cues[0].start === 10
        && out.beatgrid.firstBeat === 0.525 && out.cues[0].start === 10.025 && await app.alignImported(['late']) === 0, JSON.stringify({ moved, late, out }));
      lib.removeTracks(['late']);
    }

    // ---- 1.61.6: a fake 320 replaced by a better file; the bitrate read in the files; Reboxed's own lists ----
    {
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      const make = async (name, late) => {
        const sr = 44100; const x = new Float32Array((30 + late) * sr); let s = 5; const rnd = () => { s = (s * 16807) % 2147483647; return s / 2147483647; };
        const notes = Array.from({ length: 130 }, () => 110 * 2 ** (Math.floor(rnd() * 24) / 12));
        for (let i = 0; i < 30 * sr; i++) { const t = i / sr; const b = t % 0.5; x[i + Math.round(late * sr)] = 0.5 * Math.exp(-b * 18) * Math.sin(345 * b) + 0.2 * Math.exp(-(t % 0.25) * 6) * Math.sin(6.2832 * notes[Math.floor(t * 4)] * t) + 0.12 * Math.exp(-((t + 0.25) % 0.5) * 20) * (rnd() - 0.5); }
        await window.rb.writeFile(`${dir}/${name}.wav`, encodeWav([x, x], sr));
        return `${dir}/${name}.wav`;
      };
      const [was, now] = [await make('fake', 0), await make('better', 0.5)];
      const [id] = lib.addScanned([{ path: was, title: 'Fake', source: 'rekordbox', bitrate: 32, rbLead: 0, quality: { cut: 16000, cliff: 40 }, beatgrid: { bpm: 120, firstBeat: 0, beat: 1 }, cues: [{ kind: 'hot', slot: 0, start: 4 }] }]);
      await app.readBitrates(); const read = lib.get(id).bitrate;
      const pl = lib.createNode('playlist', 'With a fake'); lib.addToPlaylist(pl.id, [id]);
      const b = app.browser; const { source } = b; b.select('fake320'); await wait(100);
      const listed = b.rows.some((r) => r.track.id === id) && !!document.querySelector('.fakes-bar .dlc-primary');
      await window.rb.smokeShot('fake320');
      const done = await b.better.compare(id, now, { kbps: 133, codec: 'opus' });
      for (let k = 0; k < 200 && !lib.get(id).analyzed; k++) await wait(100);
      const t = lib.get(id); await wait(700);
      step('fake 320: replaced by the better file, cues and grid follow, the old file stays', read > 1000 && listed && done === 'ok' && t.path === now && Math.abs(t.cues[0].start - 4.5) < 0.002 && Math.abs(((t.beatgrid.firstBeat % 0.5) + 0.25) % 0.5 - 0.25) < 0.002
        && t.analyzed && pl.trackIds.includes(id) && !b.rows.some((r) => r.track.id === id) && await window.rb.exists(was), JSON.stringify({ read, listed, done, cue: t.cues[0].start, grid: t.beatgrid.firstBeat, analyzed: t.analyzed }));
      const mine = lib.createNode('playlist', 'Requests'); mine.src = 'requests'; b.renderTree();
      const order = b.treeItems(); const shown = [...document.querySelectorAll('.tree-item')].map((e) => e.dataset.id);
      step("Reboxed's own lists above the playlists", order.indexOf(mine.id) === order.indexOf('suggest') + 1 && order.indexOf('fake320') < order.indexOf(pl.id) && order.every((x, i) => shown[i] === x), `${order.length} rows`);
      lib.deleteNode(pl.id); lib.deleteNode(mine.id); lib.removeTracks([id]); b.select(source);
    }

    // ---- download centre (yt-dlp); the real network test only with REBOXED_DL_TEST=1 ----
    {
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      const tools = await app.downloads.tools();
      app.downloads.save({ folder: `${dir}/downloads`, format: 'm4a' });
      app.downloads.open('search');
      await wait(300);
      const panel = !!document.querySelector('.dlc .dlc-tabs');
      if (tools.ytdlp && (await window.rb.smokeDlTest())) {
        const found = await window.rb.dl.search('me at the zoo jawed', 5);
        const zoo = found.find((x) => x.id === 'jNQXAC9IVRw');
        app.downloads.searchResults = found; app.downloads.query = 'me at the zoo jawed'; app.downloads.renderTab(false);
        await app.downloads.enqueue([zoo]);
        let pctSeen = 0;
        for (let k = 0; k < 600 && !app.downloads.isDone(zoo.id); k++) { pctSeen = Math.max(pctSeen, app.downloads.jobs.get(zoo.id)?.pct ?? 0); await wait(100); }
        await wait(500);
        await window.rb.smokeShot('downloads');
        const file = app.downloads.cfg.done[zoo.id];
        const t = lib.get(lib.idForPath(file ?? ''));
        const pl = lib.playlists.find((n) => n.src === 'downloads');
        step('download centre: search + download', !!zoo && !!t && t.title === 'Me at the zoo' && t.artist === 'jawed' && pl?.trackIds.includes(t.id) && pctSeen > 0,
          `file=${file} title=${t?.title} artist=${t?.artist} playlist=${pl?.trackIds.length} progress seen=${pctSeen}`);
      } else {
        await window.rb.smokeShot('downloads');
        step('download centre', panel, `panel=${panel} yt-dlp=${tools.ytdlp ?? 'missing'} ffmpeg=${!!tools.ffmpeg} deno=${!!tools.deno}`);
      }
      document.querySelector('.dlc-x')?.click();
    }
    // 1.48: the queue at the bottom of the download window; Paste reads the copied link and a pasted
    // link downloads at once (the downloads themselves are stubbed: no network)
    {
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      const dl = app.downloads;
      const keep = { clipText: dl.clipText, resolveLink: dl.resolveLink, enqueue: dl.enqueue, jobs: dl.jobs };
      const item = (id, title) => ({ id, title, url: `https://www.youtube.com/watch?v=${id}`, channel: 'Smoke', duration: 200 });
      dl.jobs = new Map();
      dl.clipText = async () => 'https://www.youtube.com/watch?v=smokePaste1';
      dl.resolveLink = async () => ({ name: 'One video', items: [item('smokePaste1', 'Pasted track')] });
      dl.enqueue = async (items) => { for (const it of items) dl.jobs.set(it.id, { item: it, state: 'downloading', pct: 40, eta: '00:05' }); dl.changed(); };
      dl.save({ pasteDownloads: true });
      dl.setSource('youtube', false);
      dl.open('search');
      await wait(250);
      const queueEl = document.querySelector('.dlc .dlq');
      const atBottom = !!queueEl && !!queueEl.previousElementSibling?.classList.contains('dlc-body') && ![...document.querySelectorAll('.dlc .seg-btn')].some((b) => /Queue|File/.test(b.textContent));
      const emptyText = queueEl?.querySelector('.dlq-sum')?.textContent ?? '';
      document.querySelector('.dlc .dlc-paste')?.click();
      for (let k = 0; k < 40 && !dl.jobs.size; k++) await wait(50);
      await wait(100);
      const pasted = document.querySelector('.dlc .dlc-bar input.text')?.value;
      const row = queueEl?.querySelector('.dlq-row.downloading');
      const bar = queueEl?.querySelector('.dlq-bar')?.style.getPropertyValue('--p');
      // a few more: the strip shows 3 and "+ n more", then unfolds to all
      ['a2', 'a3', 'a4', 'a5'].forEach((id) => dl.jobs.set(id, { item: item(id, id), state: 'queued', pct: 0 }));
      dl.changed();
      await wait(50);
      const folded = queueEl.querySelectorAll('.dlq-row').length;
      const more = !!queueEl.querySelector('.dlq-more');
      queueEl.querySelector('.dlq-head').click();
      const unfolded = queueEl.querySelectorAll('.dlq-row').length;
      await window.rb.smokeShot('dl-queue');
      document.querySelector('.dlc-x')?.click();
      Object.assign(dl, keep);
      dl.queueOpen = false;
      step('download window: queue at the bottom, Paste reads the link and downloads at once',
        atBottom && /paste|colle/i.test(emptyText) && pasted === 'https://www.youtube.com/watch?v=smokePaste1' && !!row && bar === '40%'
          && folded === 3 && more && unfolded === 5,
        `bottom ${atBottom} · empty "${emptyText}" · pasted ${pasted} · row ${!!row} · bar ${bar} · folded ${folded}${more ? ' +more' : ''} · open ${unfolded}`);
    }
    // RGB waveform look (brighter colours + beat grid lines).
    {
      const before = lib.settings.waveformColor;
      lib.setSetting('waveformColor', 'rgb');
      await new Promise((r) => setTimeout(r, 400));
      await window.rb.smokeShot('rgb');
      lib.setSetting('waveformColor', before);
    }

    // ---- Preferences in tabs; download quality lives there ----
    {
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      const closed = app.openSettings('downloads');
      for (let k = 0; k < 120 && !document.querySelector('.settings-tabs button[data-tab="library"]'); k++) await wait(50);
      await wait(150);
      const tabs = [...document.querySelectorAll('.settings-tabs button')].map((b) => b.textContent);
      const active = document.querySelector('.settings-tabs button.on')?.textContent;
      const quality = [...document.querySelectorAll('.settings-pane select option')].some((o) => /MP3 320/.test(o.textContent));
      await window.rb.smokeShot('settings');
      document.querySelector('.settings-tabs button[data-tab="library"]').click();
      await wait(400);
      const libPath = document.querySelector('.settings-pane code.path')?.textContent;
      const info = await window.rb.storage.info();
      document.querySelector('.settings-tabs button[data-tab="plugins"]').click();
      await wait(500);
      const cards = [...document.querySelectorAll('.plugin-card b')].map((b) => b.textContent);
      const live = [...document.querySelectorAll('.plugin-list:not(.mods-list) .plugin-tag.live')].length;
      await window.rb.smokeShot('plugins');
      // Scrolling a long tab (and focusing its last control) moves the pane only, never the category bar.
      document.querySelector('.settings-tabs button[data-tab="keyboard"]').click();
      await wait(400);
      const pane = document.querySelector('.settings-pane');
      const barTop = document.querySelector('.settings-tabs').getBoundingClientRect().top;
      pane.scrollTop = pane.scrollHeight;
      [...pane.querySelectorAll('button')].at(-1)?.focus();
      await wait(100);
      const barMoved = Math.abs(document.querySelector('.settings-tabs').getBoundingClientRect().top - barTop);
      const outer = document.querySelector('.dialog:has(.settings) > .dialog-body').scrollTop + document.querySelector('.settings').scrollTop;
      step('preferences: only the tab scrolls', pane.scrollTop > 100 && barMoved < 0.5 && outer === 0, `pane scrolled ${pane.scrollTop}px, category bar moved ${barMoved}px, outer scroll ${outer}`);
      // Stems: engine choice (Auto / CPU / GPU) and the engine test table.
      lib.setSetting('stemsBench', { fast: { cpu: 7.0, webgpu: 6.7, dml: 9.8 }, hq: { cpu: 0.44, webgpu: 0.15, dml: 'crash' } });
      document.querySelector('.settings-tabs button[data-tab="stems"]').click();
      await wait(400);
      const engineRows = [...document.querySelectorAll('.engine-row')].map((r) => r.textContent);
      const usedCells = [...document.querySelectorAll('.engine-cell.used')].map((c) => c.textContent);
      await window.rb.smokeShot('stems-engines');
      lib.setSetting('stemsBench', null);
      step('preferences: stem engines (Auto / CPU / GPU)', engineRows.length === 2 && usedCells.length === 2 && usedCells[0].startsWith('GPU · DirectML') && usedCells[1].startsWith('CPU'),
        `${engineRows.join(' | ')} · used: ${usedCells.join(', ')}`);
      // About: version, Check for updates (real GitHub check), links.
      document.querySelector('.settings-tabs button[data-tab="about"]').click();
      await wait(400);
      const aboutVersion = document.querySelector('.about-version')?.textContent;
      document.querySelector('.about-check').click();
      for (let i = 0; i < 100 && /Checking/.test(document.querySelector('.about-status').textContent); i++) await wait(100);
      const aboutStatus = document.querySelector('.about-status').textContent;
      const links = document.querySelectorAll('.about-links .dbtn').length;
      await window.rb.smokeShot('about');
      step('preferences: About tab with Check for updates', aboutVersion === `Version ${await window.rb.version()}` && /latest version|Up to date|is available|Could not reach/.test(aboutStatus) && links === 5,
        `${aboutVersion} · ${aboutStatus} · ${links} links`);
      // Licence: a fresh trial (pill + About), a wrong key is refused by the licence server.
      const licText = document.querySelector('.license-status')?.textContent ?? '';
      document.querySelector('.license-key').value = 'REBOXED-SMOKE-NOT-A-KEY';
      document.querySelector('.license-form .dbtn.primary').click();
      for (let i = 0; i < 100 && !document.querySelector('.license-error')?.textContent; i++) await wait(100);
      const licErr = document.querySelector('.license-error')?.textContent ?? '';
      // The dialog shown once the trial is over (with a pretend status), then removed.
      openLicenseGate(app, { mode: 'expired', reason: 'trial', product: { price: '5 €', buyUrl: null, donateUrl: 'https://example.org/coffee' } });
      await wait(200);
      await window.rb.smokeShot('license-gate');
      const gate = document.querySelector('.license-gate');
      const gateOk = !!gate && /trial is over/.test(gate.textContent) && !!gate.querySelector('.license-key') && /coffee/i.test(gate.textContent);
      gate?.remove();
      step('licence: activation dialog after the trial (with Buy me a coffee)', gateOk, gate?.querySelector('h2')?.textContent ?? 'none');
      // End of the beta for a tester: thank-you title and the discount.
      openLicenseGate(app, { mode: 'expired', reason: 'betaOver', betaTester: true, product: { price: '5 €', buyUrl: null, betaDiscount: '-50 % with the code BETA50' } });
      await wait(100);
      const over = document.querySelector('.license-gate');
      const overOk = !!over && /Thank you for the beta/.test(over.textContent) && /BETA50/.test(over.querySelector('.license-discount')?.textContent ?? '');
      over?.remove();
      step('licence: end of the beta shows the tester discount', overOk, over?.querySelector('.license-discount')?.textContent ?? 'none');
      // Joining the beta: the free beta key dialog, with the beta checkout link.
      openLicenseGate(app, { mode: 'expired', reason: 'betaKey', product: { price: '5 €', betaEndsAt: '2027-01-31', betaUrl: 'https://checkout.dodopayments.com/buy/pdt_beta' } });
      await wait(100);
      const join = document.querySelector('.license-gate');
      const joinOk = !!join && /Join the open beta/.test(join.textContent) && /Get my free beta key/.test(join.textContent) && /31 January 2027/.test(join.textContent);
      join?.remove();
      step('licence: join the open beta with a free beta key', joinOk, join?.querySelector('h2')?.textContent ?? 'none');
      // During the open beta a fresh install is in beta; afterwards, in its 7-day trial.
      const lic = await window.rb.license.status();
      const fresh = lic.mode === 'beta' ? /Open beta: free until/.test(licText) && /^Beta · \d+ days?$/.test(app.trialPill.textContent)
        : lic.mode === 'trial' && /7 days left/.test(licText) && app.trialPill.textContent === 'Trial · 7 days';
      step('licence: open beta or trial, wrong key refused', fresh && !app.trialPill.hidden && !!licErr,
        `${lic.mode} · ${licText} · pill "${app.trialPill.textContent}" · ${licErr}`);
      document.querySelector('.settings-close').click();
      await closed;
      // the encrypted database driver of "write into my other DJ software's library" loads in this build
      const djl = await window.rb.djlib.status();
      step('other DJ software library: driver ready', djl.driverOk === true, JSON.stringify({ driverOk: djl.driverOk, found: djl.found, running: djl.running }));
      step('preferences tabs', tabs.length === 12 && tabs.includes('Accounts') && tabs.at(-1) === 'About' && active === 'Downloads' && quality && libPath === info.databaseDir && info.databaseDir === dir,
        `${tabs.join(' | ')} — active ${active}, library ${libPath}, stems ${info.stemsRoot}`);
      step('plugins manager', cards.length >= 5 && cards.includes('Pioneer DDJ-GRV6') && live === [...app.midi.controllers.values()].filter((d) => d.plugin?.id).length, `${cards.join(', ')} — connected ${live}`);
    }

    // ---- Appearance: themes change the colour variables, accent, icons-only top bar ----
    {
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      const bg = () => getComputedStyle(document.documentElement).getPropertyValue('--bg').trim();
      const before = bg();
      const closed = app.openSettings('appearance');
      for (let k = 0; k < 120 && !document.querySelector('.theme-card[data-theme="midnight"]'); k++) await wait(50);
      await wait(100);
      const cards = document.querySelectorAll('.theme-card').length;
      document.querySelector('.theme-card[data-theme="midnight"]').click();
      await wait(200);
      const midnight = bg();
      const panelBg = getComputedStyle(document.querySelector('.gbtn')).backgroundColor;
      await window.rb.smokeShot('theme-midnight');
      document.querySelector('.accent-dot[data-accent="#ff4f8b"]').click();
      await wait(100);
      const accent = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim();
      document.querySelector('.settings-close').click();
      await closed;
      app.library.setSetting('topbarLabels', 'icons');
      (await import('./themes.js')).applyTheme(app.library.settings);
      await wait(100);
      const labelHidden = getComputedStyle(document.querySelector('.gbtn > span:not(.ico)')).display === 'none' && getComputedStyle(document.querySelector('.gbtn > .ico')).display !== 'none';
      await window.rb.smokeShot('theme-icons');
      const groups = [...document.querySelectorAll('.gbar .ggroup')].map((g) => g.title);
      for (const [k, v] of [['theme', 'dark'], ['themeAccent', null], ['topbarLabels', 'full']]) app.library.setSetting(k, v);
      (await import('./themes.js')).applyTheme(app.library.settings);
      step('appearance: themes, accent, top bar', cards >= 8 && before === '#0e0e0f' && midnight === '#0b1020' && accent === '#ff4f8b' && labelHidden
        && groups.join() === 'Panels,Mixing helpers,Tools' && bg() === '#0e0e0f', `${cards} themes · bg ${before} → ${midnight} · accent ${accent} · gbtn ${panelBg} · groups ${groups}`);
    }

    {
      // the top bar holds on one line at any width; a title too long for its box slides; the bell only glows
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      const bad = []; const steps = [];
      app.stemJobs.set('smoke-bar', { state: 'running', quality: 'hq', done: 22, total: 100, saving: true }); app.refreshStemStatus();
      for (const w of [1080, 1330, 1600, 2560]) {
        app.bar.style.width = `${w}px`; app.barFit.fit(); steps.push(`${w}:${app.barFit.step || 'full'}`);
        const end = app.bar.getBoundingClientRect().right;
        for (const el of app.bar.querySelectorAll('button, .gstat')) {
          const r = el.getBoundingClientRect();
          if (r.width && (r.right > end + 1 || r.height > 30 || el.scrollWidth > el.clientWidth + 3)) bad.push(`${w} ${el.className}`);
        }
      }
      app.bar.style.width = ''; app.stemJobs.delete('smoke-bar'); app.refreshStemStatus(); app.barFit.fit();
      const logos = [app.relightedBtn, app.remashedBtn].every((b) => getComputedStyle(b.querySelector('span:not(.ico)')).display === 'none' && b.getAttribute('aria-label'));
      step('top bar: one line at any width, logos without words', !bad.length && logos, `${steps.join(' · ')}${bad.length ? ` · over: ${bad.slice(0, 4).join(', ')}` : ''}`);
      const v = app.deckViews[0]; const was = v.title.textContent;
      v.putTitle('A very long title '.repeat(20)); await wait(60); const slides = v.title.classList.contains('over');
      v.putTitle('Short'); await wait(60); const still = !v.title.classList.contains('over'); v.putTitle(was);
      step('deck: a title too long slides, a short one stays still', slides && still, `${slides} ${still}`);
      const kept = app.notices.list; app.notices.list = []; app.notices.paint(); const calm = !app.notices.btn.classList.contains('unread');
      app.notices.add('smoke', 'Smoke notice'); const glows = app.notices.btn.classList.contains('unread'); const quietly = !document.querySelector('.bell-panel');
      app.notices.btn.click(); const row = document.querySelector('.bell-panel .bell-row')?.textContent ?? ''; const seen = !app.notices.btn.classList.contains('unread');
      app.notices.btn.click(); const shut = !document.querySelector('.bell-panel'); app.notices.list = kept; app.notices.keep();
      step('bell: glows, opens on a click, then rests', calm && glows && quietly && /Smoke notice/.test(row) && seen && shut, `${calm} ${glows} ${quietly} "${row}" ${seen} ${shut}`);
    }

    {
      // Animations: Full plays the intro and moves menus/toasts; Off leaves everything still
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      const { applyTheme: apply, animMode: mode } = await import('./themes.js');
      const { playIntro: intro } = await import('./ui/intro.js');
      const root = document.documentElement;
      root.dataset.animForce = 'full'; apply(app.library.settings);
      const fullCls = document.body.classList.contains('anim') && document.body.classList.contains('anim-full');
      const el = intro();
      await wait(250);
      const logo = el?.querySelector('.intro-logo');
      const introOn = !!el && document.body.contains(el) && getComputedStyle(logo).animationName === 'rb-logo' && logo.complete && logo.naturalWidth > 0;
      await window.rb.smokeShot('intro');
      await wait(3300); // the intro lasts 1.75 s, the interface then slides in for 1.3 s
      await window.rb.smokeShot('anim-full');
      const introGone = !document.querySelector('.intro') && !document.body.classList.contains('intro-reveal');
      {
        const many = Array.from({ length: 90 }, (_, i) => ({ label: `Genre ${i}` })); const few = many.slice(0, 5); const over = (li) => li.dispatchEvent(new MouseEvent('mouseenter'));
        const all = (r) => r.top >= 0 && r.left >= 0 && r.bottom <= innerHeight && r.right <= innerWidth;
        contextMenu(innerWidth - 60, innerHeight - 20, [...few, { label: 'Few', submenu: few }, { label: 'Many', submenu: many }]);
        const [f, m] = document.querySelectorAll('.menu.root > li.has-sub'); const root = f.parentElement.getBoundingClientRect();
        over(f); const sf = f.querySelector('.menu').getBoundingClientRect(); const line = f.getBoundingClientRect();
        over(m); const long = m.querySelector('.menu'); const sm = long.getBoundingClientRect(); await wait(250); await window.rb.smokeShot('menu-low');
        long.scrollTop = 1e6; const scrolled = long.scrollTop; const last = long.lastElementChild.getBoundingClientRect(); const onTop = long.contains(document.elementFromPoint(last.left + 30, last.top + 8));
        const one = getComputedStyle(f.querySelector('.menu')).display === 'none';
        contextMenu(20, innerHeight - 30, many); const tall = document.querySelector('.menu.root'); const st = tall.getBoundingClientRect(); closeMenu();
        step('menus opened low: they unfold upwards, everything is on the screen, long ones scroll', all(root) && all(sf) && sf.top < line.top && all(sm) && scrolled > 100 && last.bottom <= innerHeight && onTop && one && all(st) && tall.childElementCount === 90,
          `root ${Math.round(root.top)}-${Math.round(root.bottom)} · few ${Math.round(sf.top)}-${Math.round(sf.bottom)} · many ${Math.round(sm.top)}-${Math.round(sm.bottom)} · last reachable ${onTop} · one at a time ${one} · window ${innerHeight}`);
      }
      contextMenu(40, 40, [{ label: 'A' }, { label: 'B' }]);
      const menuAnim = getComputedStyle(document.querySelector('.menu.root')).animationName;
      closeMenu();
      const t = toast('Animated', 600);
      await wait(450);
      const toastOut = t.classList.contains('out');
      root.dataset.animForce = 'off'; apply(app.library.settings);
      contextMenu(40, 40, [{ label: 'A' }]);
      const menuStill = getComputedStyle(document.querySelector('.menu.root')).animationName;
      closeMenu();
      const offCls = !document.body.classList.contains('anim') && mode(app.library.settings) === 'off';
      step('animations: launch intro, menus, toasts; off leaves everything still', fullCls && introOn && introGone && menuAnim === 'rb-menu' && toastOut && menuStill === 'none' && offCls,
        `full ${fullCls} · intro ${introOn} then gone ${introGone} · menu ${menuAnim} · toast out ${toastOut} · off: menu ${menuStill}, class ${offCls}`);
    }

    {
      // 1.47: colour with meaning, motion with the music: a playing deck pulses on its beat (only with
      // animations), its key has its Camelot colour, its row in the list takes the deck colour
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      const { applyTheme: apply } = await import('./themes.js');
      const root = document.documentElement;
      const track = app.library.all().find((t) => t.analyzed && t.key) ?? app.library.all().find((t) => t.analyzed);
      const d = app.engine.decks[0];
      await app.loadTrack(0, track.id);
      app.engine.setMasterDeck(0);
      root.dataset.animForce = 'full'; apply(app.library.settings);
      d.play();
      const seen = [];
      for (let i = 0; i < 40; i++) { await wait(30); seen.push(Number(app.deckViews[0].glow.style.opacity || 0)); }
      const pulses = Math.max(...seen) >= 0.5 && Math.min(...seen) <= 0.2;
      await window.rb.smokeShot('beat-pulse');
      const keyC = app.deckViews[0].keyBox.style.getPropertyValue('--key-c');
      const cols = app.library.settings.columns;
      if (!cols.includes('key')) app.library.setSetting('columns', [...cols, 'key']);
      app.browser.query.text = ''; app.browser.select('collection');
      await wait(100);
      const row = [...document.querySelectorAll('.tr.loaded')].find((r) => r.querySelector('.c-title')?.textContent.endsWith(track.title));
      const rowDeck = row?.style.getPropertyValue('--row-deck');
      const pills = document.querySelectorAll('.keypill').length;
      root.dataset.animForce = 'off'; apply(app.library.settings);
      await wait(120);
      const still = Number(app.deckViews[0].glow.style.opacity || 0) === 0;
      d.pause();
      d.unload();
      step('look: the deck pulses on its beat, keys in their colour, rows in their deck colour; off keeps it still',
        pulses && (!track.key || /hsl/.test(keyC)) && rowDeck === 'var(--d1)' && (!track.key || pills > 0) && still,
        `beat ${Math.min(...seen)}..${Math.max(...seen)} · key ${keyC || '-'} · row ${rowDeck} · ${pills} key pills · still when off ${still}`);
    }

    // ---- Keyboard: rebind a key in Preferences, then use it; AZERTY preset; pinned close button ----
    // 1.29: Preferences read at a glance: no wall of text (details fold behind "?"), online services
    // in their own Accounts tab, pad instructions behind a "?" on the deck
    {
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      const closed = app.openSettings('accounts');
      for (let i = 0; i < 60 && document.querySelectorAll('.acct-card').length < 3; i++) await wait(50);
      const cards = [...document.querySelectorAll('.acct-card .acct-head b')].map((x) => x.textContent).join();
      // one line per service; its "?" opens its wiki page (not clicked here: it would open the browser)
      const accountCards = [...document.querySelectorAll('.acct-card')];
      const foldedAtFirst = accountCards.every((c) => !c.querySelector('.help-more'));
      const steps = accountCards.filter((c) => c.querySelector('.help-btn')?.title).length;
      await window.rb.smokeShot('accounts');
      // every tab: the longest text shown without unfolding anything
      const tabIds = [...document.querySelectorAll('.settings-tabs button[data-tab]')].map((b) => b.dataset.tab);
      let longest = { len: 0, tab: '', text: '' };
      const walls = [];   // every text over the limit, to fix them all in one go
      for (const id of tabIds) {
        document.querySelector(`.settings-tabs button[data-tab="${id}"]`).click();
        for (let i = 0; i < 60 && /Loading…/.test(document.querySelector('.settings-pane')?.textContent ?? ''); i++) await wait(50);
        await wait(80);
        for (const el of document.querySelectorAll('.settings-pane p, .settings-pane small, .settings-pane .dim')) {
          if (el.closest('[hidden]') || el.closest('.help-more') || el.querySelector('p, small')) continue;
          // a clamped description shows two lines: what is on screen is what counts
          if (el.classList.contains('clamp')) { if (el.clientHeight > 40) longest = { len: 999, tab: id, text: `clamp ${el.clientHeight}px` }; continue; }
          const text = el.textContent.trim();
          if (text.length > 140) walls.push(`${id} ${text.length}: "${text.slice(0, 50)}…"`);
          if (text.length > longest.len) longest = { len: text.length, tab: id, text: text.slice(0, 60) };
        }
      }
      document.querySelector('.settings-close')?.click();
      await closed;
      const padHint = document.querySelector('.deck .page-hint');
      step('preferences at a glance: Accounts tab, one line per service with its wiki "?", no wall of text in any tab, pad help behind "?"',
        cards === 'Spotify,Discogs,Gemini' && foldedAtFirst && steps >= 3 && tabIds.includes('accounts') && longest.len <= 140
          && padHint?.textContent === '?' && (padHint.title ?? '').length > 10,
        `cards ${cards} · short ${foldedAtFirst} · ${steps} wiki links · ${tabIds.length} tabs · longest text ${longest.len} chars (${longest.tab}: "${longest.text}…")${walls.length ? ` · over 140: ${walls.join(" | ")}` : ""} · pad hint "${padHint?.textContent}"`);
    }
    // 1.27: Settings > Mods / Plugins in two columns side by side
    {
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      const closed = app.openSettings('plugins');
      for (let i = 0; i < 60 && document.querySelectorAll('.mods-plugins .mp-col').length < 2; i++) await wait(50);
      const cols = [...document.querySelectorAll('.mods-plugins .mp-col')].map((c) => c.getBoundingClientRect());
      const heads = [...document.querySelectorAll('.mods-plugins .mp-col > .settings-sub')].map((x) => x.textContent);
      await window.rb.smokeShot('mods-plugins');
      document.querySelector('.settings-close')?.click();
      await closed;
      step('settings: Mods and Plugins side by side', cols.length === 2 && heads.join() === 'Mods,Plugins' && cols[1].left >= cols[0].right - 1 && Math.abs(cols[0].top - cols[1].top) < 4,
        cols.map((r) => `${Math.round(r.left)}-${Math.round(r.right)} @${Math.round(r.top)}`).join(' | '));
    }
    {
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      const closed = app.openSettings('keyboard');
      await wait(400);
      const pinned = !!document.querySelector('.settings-close') && getComputedStyle(document.querySelector('.dialog:has(.settings) .dialog-buttons')).display === 'none';
      const rows = document.querySelectorAll('.keymap .key-bind').length;
      document.querySelector('.key-bind[data-key="deck1.play"]').click();
      window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyP', key: 'p', bubbles: true }));
      await wait(100);
      const bound = lib.settings.keymap?.['deck1.play'];
      const stolen = lib.settings.keymap?.['deck2.memSet']; // Shift+KeyP stays: only KeyP was taken
      await window.rb.smokeShot('keyboard');
      [...document.querySelectorAll('.settings-content .dbtn')].find((b) => /AZERTY/.test(b.textContent)).click();
      await wait(100);
      const azertyPlay = lib.settings.keymap?.['deck1.play'];
      document.querySelector('.key-bind[data-key="deck1.play"]').click();
      window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyP', key: 'p', bubbles: true }));
      await wait(100);
      document.querySelector('.settings-close').click();
      await closed;
      const k1 = app.engine.decks[0];
      if (!k1.loaded) await app.loadTrack(0, lib.all()[0].id);
      const before = k1.playing;
      window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyP', key: 'p', bubbles: true }));
      window.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyP', key: 'p', bubbles: true }));
      await wait(150);
      const toggled = k1.playing !== before;
      if (k1.playing) k1.pause();
      lib.setSetting('keymap', null);
      step('keyboard: rebind, AZERTY preset, pinned close', pinned && rows > 50 && bound === 'KeyP' && stolen === 'Shift+KeyP' && azertyPlay === 'KeyW' && toggled,
        `pinned ${pinned} · ${rows} keys · play → ${bound} · AZERTY play ${azertyPlay} · P toggles ${toggled}`);
    }

    // ---- Sampler: an empty slot takes the playing loop; save / edit / eject on loaded slots ----
    {
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      const k1 = app.engine.decks[0];
      if (!k1.loaded) await app.loadTrack(0, lib.all()[0].id);
      app.sampler.stopAll();
      for (let i = 0; i < 16; i++) app.sampler.clear(i);
      if (app.samplerView.el.hidden) app.toggleSampler();
      k1.seek(4); k1.beatLoop(2);
      app.samplerView.tiles[5].tile.dispatchEvent(new PointerEvent('pointerdown', { button: 0, bubbles: true }));
      for (let i = 0; i < 50 && !app.sampler.slots[5].buffer; i++) await wait(100);
      const got = app.sampler.slots[5];
      const len = got.buffer?.duration ?? 0;
      const actions = app.samplerView.tiles[5].tile.querySelectorAll('.smp-act').length;
      await window.rb.smokeShot('sampler-capture');
      const editing = app.editSample(5);
      await wait(300);
      const editor = !!document.querySelector('.sample-editor canvas');
      document.querySelector('.dialog:has(.sample-editor) .dialog-buttons button').click();
      await editing;
      app.samplerView.tiles[5].tile.querySelector('.smp-act[title="Eject"]').click();
      const ejected = !app.sampler.slots[5].buffer;
      k1.exitLoop();
      app.toggleSampler();
      step('sampler: click an empty slot captures the loop; edit, eject', Math.abs(len - k1.period * 2) < 0.02 && actions === 3 && editor && ejected,
        `slot 6: ${len.toFixed(3)} s (2 beats = ${(k1.period * 2).toFixed(3)} s) · ${actions} buttons · editor ${editor} · ejected ${ejected}`);
      // No loop set: the click still captures, a loop of the chosen size (4 beats) from the closest beat.
      k1.seek(6); k1.setBeatLoopSize(4); k1.play();
      await wait(300);
      app.samplerPress(6);
      for (let i = 0; i < 50 && !app.sampler.slots[6].buffer; i++) await wait(100);
      const noLoop = app.sampler.slots[6].buffer?.duration ?? 0;
      k1.pause();
      app.sampler.clear(6);
      step('sampler: capture without a loop takes the chosen loop size', Math.abs(noLoop - k1.period * 4) < 0.02 && !k1.loop,
        `${noLoop.toFixed(3)} s (4 beats = ${(k1.period * 4).toFixed(3)} s), deck loop untouched: ${!k1.loop}`);
    }

    // ---- Pad pages (dropdown like rekordbox), page bar, KEY panel, BEAT SYNC / KEY SYNC ----
    {
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      const v = app.deckViews[0];
      const k1 = app.engine.decks[0];
      v.modeBtn.click();
      const items = [...document.querySelectorAll('.menu.root > li')].map((li) => li.textContent.replace('✓', '').trim());
      const seq = [...document.querySelectorAll('.menu.root > li')].find((li) => li.textContent.includes('SEQ CALL'));
      [...document.querySelectorAll('.menu.root > li')].find((li) => li.textContent.trim().endsWith('MEMORY CUE')).click();
      const memPage = v.padMode === 'MEMORY CUE' && !!v.pageBar.querySelector('button[title^="Add a memory cue"]');
      k1.addMemoryCue();
      v.setPadMode('PAD FX');
      v.padDown(0, {});
      const fxOn = app.padFx[0].held === 0 && v.pads[0].classList.contains('active');
      v.padUp(0);
      const fxOff = app.padFx[0].held === null;
      v.setPadMode('HOT CUE');
      k1.setKeyShift(0);
      v.keyBox.click();
      document.querySelector('.key-pop button[title="One semitone up"]').click();
      const shifted = k1.keyShift === 1 && document.querySelector('.key-pop-val')?.textContent === '+1';
      const shiftInfo = `${k1.keyShift} / ${document.querySelector('.key-pop-val')?.textContent}`;
      await wait(400); // let the hidden smoke window repaint before the screenshot
      await window.rb.smokeShot('pad-pages');
      v.keyBox.click();
      k1.setKeyShift(0);
      const head = [...v.el.querySelectorAll('.deck-headbtns .dbtn')].map((b) => b.textContent).filter(Boolean).join(','); // + icon buttons (menu, eject)
      step('pad pages, page bar, KEY panel', items.length === 12 && seq?.classList.contains('disabled') && memPage && fxOn && fxOff && shifted && !document.querySelector('.key-pop') && head === 'MASTER,BEAT SYNC,KEY SYNC',
        `${items.length} pages (SEQ CALL disabled ${seq?.classList.contains('disabled')}) · MEMORY CUE page ${memPage} · PAD FX hold ${fxOn}/${fxOff} · KEY +1 ${shifted} (${shiftInfo}) · header ${head}`);
      await wait(50);
    }

    // ---- Updates: real check against GitHub (network test only) ----
    if (await window.rb.smokeDlTest()) {
      const { checkForUpdates } = await import('./ui/updates.js');
      const info = await checkForUpdates(app, { silent: true });
      step('updates: GitHub release check', !!info?.latest && typeof info.newer === 'boolean' && app.updatePill.hidden === !info.newer, `current ${info?.current} · latest ${info?.latest} · newer ${info?.newer}`);
    }

    // ---- Export to a USB drive for CDJ / XDJ (a folder stands for the drive) ----
    {
      const root = `${dir}\\cdj-usb`;
      const t128 = lib.all().find((t) => t.title === 'Kick 128');
      lib.update(t128.id, { cues: [...(t128.cues ?? []).filter((c) => c.kind !== 'hot'), { kind: 'hot', slot: 0, start: 1, color: '#ff8c00', name: 'Drop' }, { kind: 'memory', start: 2 }] });
      const tracks = lib.all().map((t) => ({ ...t, features: undefined }));
      const r = await window.rb.cdj.export({ root, tracks, playlists: [{ type: 'folder', name: 'Sets', children: [{ type: 'playlist', name: 'Smoke set', trackIds: tracks.map((t) => t.id) }] }], settings: (await import('../shared/cdj/mysettings.js')).defaultSettings() });
      const files = await Promise.all(['PIONEER\\rekordbox\\export.pdb', 'PIONEER\\MYSETTING.DAT', 'PIONEER\\DEVSETTING.DAT'].map((f) => window.rb.exists(`${root}\\${f}`)));
      step('cdj export', r.tracks > 0 && r.tracks + r.missing.length === tracks.length && r.playlists >= 1 && files.every(Boolean), `${JSON.stringify({ ...r, missing: r.missing.length })} files=${files}`);
      // 1.30.1: a second export over the first is journaled; undo puts the first one back
      const r2 = await window.rb.cdj.export({ root, tracks: tracks.slice(0, 1), playlists: [], settings: (await import('../shared/cdj/mysettings.js')).defaultSettings() });
      const backups = await window.rb.cdj.backups(root);
      const u = await window.rb.cdj.undo(root, backups[0].dir);
      // the first export's database is back in place, the second one kept aside, the backup no longer offered
      const same = (await window.rb.exists(`${root}\\PIONEER\\rekordbox\\export.pdb`)) && (await window.rb.exists(`${u.dir}\\PIONEER\\rekordbox\\export.pdb`))
        && !(await window.rb.cdj.backups(root)).some((b) => b.dir === backups[0].dir);
      let refused = '';
      try { await window.rb.cdj.undo(root, `${dir}\\elsewhere\\backup-x`); } catch (err) { refused = err.message; }
      step('cdj export: journaled, undone through the app, undo limited to the drive\'s backups',
        r2.tracks === 1 && !!r2.backup && backups.length >= 1 && u.restored >= 1 && same && /Not a backup of this drive/.test(refused),
        `second export backup ${!!r2.backup} · ${backups.length} backup(s) · restored ${u.restored}, set aside ${u.setAside} · first database back ${same} · foreign folder refused ${!!refused}`);
    }

    // ---- Download centre: Search with a platform choice, Link with platform detection ----
    {
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      const dlc = app.downloads;
      dlc.save({ platform: 'youtube' });
      dlc.open('search');
      await wait(200);
      // 1.26: the four sources with their marks, one field for a search or a link from any of them
      const tabs = [...document.querySelectorAll('.dlc-tabs button')].map((x) => x.textContent.replace(/ \(.*/, ''));
      document.querySelector('.dlc-sources [data-platform="soundcloud"]').click();
      await wait(150);
      const scPlaceholder = document.querySelector('.dlc-bar input.text')?.placeholder ?? '';
      const remembered = dlc.cfg.platform;
      const logos = document.querySelectorAll('.dlc-sources .dlc-logo svg').length;
      await window.rb.smokeShot('dl-search');
      const kinds = ['https://youtu.be/jNQXAC9IVRw', 'https://soundcloud.com/indochineofficiel/3-nuits-par-semaine', 'https://open.spotify.com/intl-fr/playlist/37i9dQZF1DXcBWIGoYBM5M',
        'spotify:track:0dEIca2nhcxDUV8C5QkPYb', 'https://www.deezer.com/fr/album/6575789', 'https://link.deezer.com/s/30abc', 'https://example.com/song.mp3'].map(platformOf);
      // a link from another source switches to it (the reading itself goes online: not here)
      const realRead = dlc.readLink; dlc.readLink = async () => {};
      const field = document.querySelector('.dlc-bar input.text');
      field.value = 'https://www.deezer.com/fr/album/6575789';
      document.querySelector('.dlc-bar .dlc-primary').click();
      await wait(100);
      dlc.readLink = realRead;
      const switched = dlc.source;
      step('download centre: four sources with logos, links of all four recognised',
        tabs.join('|') === 'YouTube|SoundCloud|Spotify|Deezer|New releases' && logos === 4 && /SoundCloud/.test(scPlaceholder) && remembered === 'soundcloud'
          && kinds.join() === 'youtube,soundcloud,spotify,spotify,deezer,deezer,' && switched === 'deezer',
        `tabs ${tabs.join('|')} · logos ${logos} · ${scPlaceholder} · kinds ${kinds.join()} · switched ${switched}`);
      // 1.26.1: what is offered for download is compared with the collection
      {
        const pick = app.library.all().find((x) => x.title && x.duration > 0);
        const oldArtist = pick?.artist ?? '';
        if (pick && !pick.artist) app.library.update(pick.id, { artist: 'Smoke Owner' });
        const mine = pick && app.library.get(pick.id);
        if (!mine) step('download centre: tracks already in the collection are flagged', false, 'no track with a length in the smoke library');
        else {
          dlc.setSource('youtube', false);
          dlc.searchResults = [
            { id: 'smoke:own', platform: 'youtube', url: 'https://youtu.be/x', title: `${mine.artist} - ${mine.title} (Official Video)`, channel: `${mine.artist.replace(/\s+/g, '')}VEVO`, duration: Math.round(mine.duration) + 1 },
            { id: 'smoke:other', platform: 'youtube', url: 'https://youtu.be/y', title: 'Zzyzx Unknown - Nothing Alike', channel: 'Nobody', duration: 200 },
          ];
          dlc.searchPlatform = 'youtube'; dlc.linkList = null;
          dlc.renderTab(false);
          await wait(100);
          const flagged = [...document.querySelectorAll('.dlc-row')].map((r) => !!r.querySelector('.dlc-owned'));
          const sp = { platform: 'deezer', name: 'Smoke list', src: 'deezer:smoke', tracks: [
            { title: mine.title, artist: mine.artist, duration: mine.duration, status: 'waiting', match: null },
            { title: 'Nothing Alike', artist: 'Zzyzx Unknown', duration: 200, status: 'waiting', match: null },
            { title: mine.title, artist: mine.artist, duration: mine.duration + 60, status: 'waiting', match: null }] };
          const ownedSp = sp.tracks.map((t) => { const o = dlc.ownedCatalog(t); return o ? (o.sure ? 'sure' : 'maybe') : 'no'; });
          dlc.searchResults = null;
          if (!oldArtist) app.library.update(pick.id, { artist: oldArtist });
          step('download centre: tracks already in the collection are flagged (same names, other length: maybe)', flagged.join() === 'true,false' && ownedSp.join() === 'sure,no,maybe',
            `"${mine.artist} - ${mine.title}" · search rows ${flagged.join()} · list ${ownedSp.join()}`);
        }
      }
      // 1.28: a followed Spotify playlist: a track added to it later shows in New releases, once
      {
        // covers: one that does not load (undecodable), one missing: both rows still get a square
        const t1 = { title: 'Follow One', artist: 'Smoke Lister', duration: 201, spotifyId: 'F1', cover: 'data:image/png;base64,AAAA' };
        const t2 = { title: 'Follow Two', artist: 'Smoke Lister', duration: 202, spotifyId: 'F2' };
        const t3 = { title: 'Follow Three', artist: 'Smoke Lister', duration: 203, spotifyId: 'F3' };
        const url = 'https://open.spotify.com/playlist/SMOKEFOLLOW0000000001';
        const realRead = dlc.catalogRead;
        let served = [t1, t2];
        dlc.catalogRead = async () => ({ kind: 'playlist', name: 'Smoke follow', tracks: served, via: 'account' });
        const before = { lists: dlc.cfg.lists ?? [], subs: dlc.cfg.subs, seen: dlc.cfg.seen };
        dlc.save({ subs: [] });
        dlc.setSource('spotify', false);
        await dlc.readSpotify(url);
        dlc.renderTab(false);
        await wait(150);
        const accountBar = document.querySelector('.dlc-account')?.textContent ?? '';
        await wait(200);
        const thumbs = [...document.querySelectorAll('.dlc-sprow')].map((r) => (r.querySelector('img.dlc-thumb') ? (r.querySelector('img.dlc-thumb').naturalWidth ? 'img' : 'broken') : r.querySelector('.dlc-thumb.none') ? 'none' : 'missing'));
        const csp = document.querySelector('meta[http-equiv="Content-Security-Policy"]')?.content ?? '';
        const spotifyImages = /img-src[^;]*\*\.scdn\.co/.test(csp) && /img-src[^;]*\*\.spotifycdn\.com/.test(csp);
        document.querySelector('.dlc-star')?.click();
        const followed = dlc.isFollowedList(url);
        const star = document.querySelector('.dlc-star')?.textContent ?? '';
        await dlc.checkFeeds();
        const quiet = dlc.newCount;
        served = [t1, t3, t2];
        await dlc.checkFeeds();
        const news = (dlc.listNews ?? []).flatMap((x) => x.tracks.map((t) => t.title));
        const count = dlc.newCount;
        dlc.showTab('feeds');
        await wait(150);
        const shown = [...document.querySelectorAll('.dlc-sprow .dlc-title')].map((x) => x.textContent);
        const chip = !!document.querySelector('.dlc-chip-list');
        await window.rb.smokeShot('dl-followed');
        dlc.markSeen();
        await dlc.checkFeeds();
        const after = dlc.newCount;
        delete dlc.catalogRead; void realRead;
        dlc.save(before);
        dlc.listNews = []; dlc.newCount = 0; dlc.sp = null;
        dlc.setSource('youtube', false);
        step('followed Spotify playlist: a track added later shows in New releases, once; account hint without sign-in; covers allowed, a missing or broken one leaves a square',
          followed && /Following/.test(star) && quiet === 0 && news.join() === 'Follow Three' && count === 1 && shown.includes('Follow Three') && chip && after === 0 && /Connect my Spotify account/.test(accountBar)
            && thumbs.join() === 'none,none' && spotifyImages,
          `followed ${followed} (${star}) · first check ${quiet} new · after adding: ${news.join()} (${count}) · shown ${shown.join()} · after "seen" ${after} · account bar "${accountBar}" · covers ${thumbs.join()} · Spotify images allowed ${spotifyImages}`);
      }
      const tools = await dlc.tools();
      if (tools.ytdlp && (await window.rb.smokeDlTest())) {
        const found = await window.rb.dl.search('indochine trois nuits par semaine', 5, 'soundcloud');
        const link = await window.rb.dl.resolve('https://soundcloud.com/indochineofficiel/3-nuits-par-semaine');
        step('download centre: real SoundCloud search + link', found.length > 0 && found.every((x) => x.platform === 'soundcloud' && x.id.startsWith('sc:') && /soundcloud\.com/.test(x.url))
          && link.length === 1 && link[0].platform === 'soundcloud', `${found.map((x) => `${x.title} (${x.channel}${x.preview ? ', preview' : ''})`).join(' · ')} · link ${link[0]?.title}`);
      }
      dlc.save({ platform: 'youtube' });
      document.querySelector('.dlc-x')?.click();
    }

    // ---- Link the collection to a USB-like music folder, stems move along ----
    {
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      const usb = `${dir}\\usb\\Tracks`;
      const copy = async (title, name) => {
        const t = lib.all().find((x) => x.title === title);
        const buf = await (await fetch(mediaUrl(t.path))).arrayBuffer();
        await window.rb.writeFile(`${usb}\\${name}`, new Uint8Array(buf));
        return t;
      };
      const k128 = await copy('Kick 128', 'Kick 128.wav');
      await copy('Kick 100', 'Kick 100.wav');
      await copy('Kick 100', 'Only On The Key.wav');
      // A homonym under another name and folder (track number, mix name): found and confirmed by duration.
      const structure = await copy('Structure', 'Hip\\01 - Structure (Original Mix).wav');
      const kick140 = lib.all().find((x) => /^Kick 140/.test(x.title)); // not on the drive: copied there
      const before = await window.rb.stems.meta(k128.id, k128.path);
      const done = openRelink(app, usb);
      for (let k = 0; k < 100 && !document.querySelector('.mig-row'); k++) await wait(100);
      const rows = document.querySelectorAll('.mig-row').length;
      await window.rb.smokeShot('relink');
      document.querySelector('.rbi-dialog .dialog-buttons button.primary')?.click();
      for (let k = 0; k < 150 && !document.querySelector('.rbi-report'); k++) await wait(100);
      document.querySelector('.rbi-dialog .dialog-buttons button.primary')?.click();
      const rep = await done;
      const moved = lib.get(k128.id);
      const after = await window.rb.stems.meta(k128.id, moved.path);
      const info = await window.rb.storage.info();
      const added = lib.all().some((x) => x.path.endsWith('Only On The Key.wav'));
      const homonym = lib.get(structure.id).path.toLowerCase() === `${usb}\\Hip\\01 - Structure (Original Mix).wav`.toLowerCase();
      const copied = lib.get(kick140.id).path.toLowerCase().startsWith(`${usb}\\From computer\\`.toLowerCase());
      const missing = lib.all().filter((x) => x.missing).length;
      step('move the collection to a USB folder', rep?.linked >= 3 && rows > 0 && moved.path.toLowerCase() === `${usb}\\Kick 128.wav`.toLowerCase()
        && (!before || after?.dir.toLowerCase() === `${usb}\\stems\\Kick 128`.toLowerCase()) && info.stemsRoot === `${usb}\\stems` && added
        && homonym && copied && rep.remaining <= missing,
        `report=${JSON.stringify(rep)} homonym=${homonym} copied=${copied} (missing files ${missing}), stems ${before?.dir} -> ${after?.dir}`);
    }

    // ---- Browser: resizable columns (fit to content) and the detailed track information ----
    {
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      const b = app.browser;
      b.select('collection');
      const t = lib.all().find((x) => x.title === 'Kick 140 (rb)') ?? lib.all()[0];
      lib.update(t.id, { title: 'A very long track title that does not fit the default column width at all (Extended Club Mix)' });
      b.refreshRows();
      await wait(200);
      const grips = document.querySelectorAll('.thead .col-grip').length;
      const before = b.colWidth('title');
      b.autoFit('title');
      await wait(100);
      const after = b.colWidth('title');
      const cell = [...document.querySelectorAll('.td.c-title')].find((x) => x.textContent.includes('very long track'));
      const shown = cell ? cell.scrollWidth <= cell.clientWidth + 1 : false;
      await window.rb.smokeShot('columns');
      b.lib.setSetting('columnWidths', {}); b.applyWidths();
      step('browser columns: resize to fit', grips === b.columns.length && after > before && shown && lib.settings.columnWidths.title === undefined,
        `grips=${grips} title ${before}px -> ${after}px, full title visible=${shown}`);
      // Columns move by drag and drop of their header: BPM dropped on the left half of TITLE.
      {
        const orderBefore = lib.settings.columns.slice();
        const target = document.querySelector('.thead .th.c-title');
        const dt = new DataTransfer();
        dt.setData('application/x-rb-column', 'bpm');
        const r = target.getBoundingClientRect();
        target.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, clientX: r.left + 2, clientY: r.top + 5, bubbles: true, cancelable: true }));
        await wait(100);
        const moved = lib.settings.columns;
        const headOrder = [...document.querySelectorAll('.thead .th')].map((x) => x.className.match(/c-(\w+)/)?.[1]);
        const ok = moved.indexOf('bpm') === moved.indexOf('title') - 1 && headOrder.indexOf('bpm') === headOrder.indexOf('title') - 1;
        lib.setSetting('columns', orderBefore);
        step('browser columns: drag a header to move the column', ok, `${orderBefore.join(',')} → ${moved.join(',')}`);
      }

      const closed = b.editTrack(t.id);
      await wait(300);
      const sections = [...document.querySelectorAll('.trackinfo h4')].map((x) => x.textContent);
      const fields = document.querySelectorAll('.trackinfo input, .trackinfo select, .trackinfo textarea').length;
      const title = document.querySelector('.trackinfo .ti-field input');
      title.value = 'Kick 140 (edited)';
      document.querySelectorAll('.trackinfo .ti-star')[3].click();
      const keySel = [...document.querySelectorAll('.trackinfo select')].find((x) => [...x.options].some((o) => o.value === '5A'));
      keySel.value = '5A';
      const tagInput = [...document.querySelectorAll('.trackinfo input')].find((x) => /warm-up/.test(x.placeholder));
      tagInput.value = 'peak, vocal';
      await window.rb.smokeShot('trackinfo');
      document.querySelector('.dialog:has(.trackinfo) .dialog-buttons button.primary').click();
      await closed;
      const e = lib.get(t.id);
      step('track information: detailed and editable', sections.length === 4 && fields >= 20 && e.title === 'Kick 140 (edited)' && e.rating === 4 && e.key === '5A' && e.myTags.join() === 'peak,vocal',
        `${sections.join(' | ')} · ${fields} fields · saved: ${e.title}, ${e.rating}★, ${e.key}, [${e.myTags}]`);

      // Genres as tags, and a cover put by hand.
      {
        const { coversApi } = await import('./ui/covers.js'); const was = lib.get(t.id); const real = coversApi.lookup;
        coversApi.lookup = async (q, s) => ({ candidates: [{ title: q.title, artist: 'A', album: s, artworkUrl: `assets/logo.svg?${s}` }] });
        const done = b.editTrack(t.id); await wait(200);
        const field = document.querySelector('.trackinfo .gtag-field'); field.value = 'Tech House';
        const box = field.querySelector('.gtag-in'); box.value = 'Hard Techno'; box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); const tags = field.querySelectorAll('.gtag').length;
        [...document.querySelectorAll('.cov button')].find((x) => x.textContent === tx('Search a cover')).click(); await wait(300); const offers = document.querySelectorAll('.cov-found img').length;
        const c = new OffscreenCanvas(300, 200); const g = c.getContext('2d'); g.fillStyle = '#e02070'; g.fillRect(0, 0, 300, 200);
        const drop = new DataTransfer(); drop.items.add(new File([await c.convertToBlob({ type: 'image/webp' })], 'cover.webp', { type: 'image/webp' }));
        document.querySelector('.cov').dispatchEvent(new DragEvent('drop', { dataTransfer: drop, bubbles: true, cancelable: true })); await wait(400);
        await window.rb.smokeShot('trackinfo-tags');
        document.querySelector('.dialog:has(.trackinfo) .dialog-buttons button.primary').click(); await done; coversApi.lookup = real;
        const now = lib.get(t.id); b.select('collection'); await wait(200); await window.rb.smokeShot('genre-tags');
        const img = new Image(); img.src = mediaUrl(now.artwork); await img.decode().catch(() => {});
        step('genres are tags, a cover can be put by hand', tags === 2 && now.genre === 'Tech House, Hard Techno' && offers >= 2 && img.naturalWidth === 96 && document.querySelectorAll('.td.gtags .gtag').length >= 2,
          `${tags} tags · ${now.genre} · ${offers} covers offered · cover ${img.naturalWidth} px`);
        // the genres beside the tracks: drag one onto a selection, drop tracks onto one, click to filter
        lib.setSetting('genreNames', ['Smoke Genre']); b.genresBtn.click(); await wait(200);
        const row = (name) => [...document.querySelectorAll('.gpane-row')].find((x) => x.querySelector('.gtag span').textContent === name); const ev = (el, type, dt) => el.dispatchEvent(new DragEvent(type, { dataTransfer: dt, bubbles: true, cancelable: true }));
        const others = b.rows.filter((r) => r.track.id !== t.id).slice(0, 2); const before = others.map((r) => [r.track.id, r.track.genre ?? '']);
        b.selected = new Set(others.map((r) => r.key)); const target = b.rowEls.get(b.rows.indexOf(others[0]));
        const d1 = new DataTransfer(); ev(row('Smoke Genre'), 'dragstart', d1); const took = !ev(target, 'dragover', d1); ev(target, 'drop', d1);
        const d2 = new DataTransfer(); d2.setData('application/x-rb-tracks', JSON.stringify([t.id])); ev(row('Smoke Genre'), 'drop', d2); await wait(200);
        const got = [t.id, ...before.map(([id]) => id)].map((id) => lib.get(id).genre); const total = b.rows.length; row('Hard Techno').click(); await wait(250); await window.rb.smokeShot('genre-pane'); const only = b.rows.length;
        row('Hard Techno').click(); await wait(150); const back = b.rows.length; b.genresBtn.click(); await wait(100);
        step('genres beside the tracks: drag and drop both ways, click filters', took && got.every((g) => /Smoke Genre$/.test(g)) && got[0].startsWith('Tech House, Hard Techno') && only === 1 && back === total && b.genres.el.hidden, `${got.join(' | ')} · filter ${only} of ${total}, then ${back} · closed ${b.genres.el.hidden}`);
        for (const [id, genre] of before) lib.update(id, { genre }); lib.setSetting('genreNames', []); b.selected = new Set();
        lib.update(t.id, { genre: was.genre ?? '', artwork: was.artwork ?? '' });
      }

      // The public's requests: start, a list by votes, what is owned already, the menu, stop.
      {
        const { requestsApi } = await import('./ui/requests.js'); const keep = { ...requestsApi }; const asked = []; const rq = app.requests; const own = lib.all().find((x) => x.title === 'Kick 128');
        let st = { on: false, live: false, error: '', guests: 0, list: [], code: 'ABC234', password: 'XYZ789', name: '', link: 'https://reboxed.github.io/live.html#ABC234.XYZ789', page: 'reboxed.github.io/live.html' };
        const req = (key, title, artist, votes, duration) => ({ key, title, artist, votes, duration, status: 'new', at: 1, cover: '', source: 'deezer', id: '1' });
        Object.assign(requestsApi, { state: async () => st, set: async (o) => (st = { ...st, ...o }), start: async () => (st = { ...st, on: true, live: true, guests: 12, list: [req('a', 'Song A', 'Artist A', 1, 200), req('b', own.title, own.artist, 7, own.duration)] }), stop: async () => (st = { ...st, on: false, live: false }), send: (m) => asked.push(m) });
        const done = rq.open(); await wait(300); const off = !!document.querySelector('.rq-start'); document.querySelector('.rq-go').click(); await wait(500); await window.rb.smokeShot('requests');
        const rows = [...document.querySelectorAll('.rq-row')]; const votes = rows.map((r) => r.querySelector('.rq-votes').textContent).join(); const owned = rows[0].querySelector('button').textContent; const get = !!rows[1].querySelector('.dlc-get'); const qr = document.querySelector('.rq-qr').width;
        rows[1].lastElementChild.click(); const li = document.querySelector('.menu.root > li'); const at = li.getBoundingClientRect(); const seen = li.contains(document.elementFromPoint(at.left + 40, at.top + at.height / 2)); await wait(250); await window.rb.smokeShot('requests-menu'); const stays = !!document.querySelector('.menu.root');
        document.querySelector('.rq').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); const esc = stays && !document.querySelector('.menu.root') && !!document.querySelector('.rq'); rows[1].lastElementChild.click(); document.querySelector('.menu.root > li').click(); await wait(50);
        rows[0].querySelector('button').click(); await wait(300); await done; const shown = b.selectedRows()[0]?.track.id === own.id;
        rq.update({ ...st, list: [...st.list, req('c', 'Song C', 'C', 1, 200)] }); const badge = rq.badge.textContent; const lit = app.requestsBtn.classList.contains('on'); rq.update(await requestsApi.stop());
        Object.assign(requestsApi, keep); rq.update({ ...st, list: [] });
        step('requests: start, sorted by votes, owned ones shown, others to download, badge, stop', seen && esc && off && votes === '7,1' && get && qr === 328 && asked[0]?.t === 'status' && asked[0].status === 'played' && shown && badge === '1' && lit && !app.requestsBtn.classList.contains('on'), `menu on top ${seen}, Escape closes it first ${esc} · off first ${off} · votes ${votes} · "${owned}" · download ${get} · QR ${qr} · sent ${JSON.stringify(asked)} · shown ${shown} · badge ${badge}`);
      }
      // 1.61.2: tracks without stems, stems after a download, a track deleted with its file, unused files.
      {
        const sr = ctx.sampleRate; const udir = `${dir}\\unused`;
        const pcm = [new Float32Array(sr).fill(0.1), new Float32Array(sr).fill(0.1)];
        for (const n of ['Mine', 'Spare A', 'Spare B', 'stems\\x\\vocals']) await window.rb.writeFile(`${udir}\\${n}.wav`, encodeWav(pcm, sr));
        await window.rb.writeFile(`${udir}\\stems\\x\\reboxed-stems.json`, new TextEncoder().encode('{}'));
        const auto = lib.settings.autoAnalyze; lib.settings = { ...lib.settings, autoAnalyze: false };
        const [mine] = await app.importPaths([`${udir}\\Mine.wav`]);
        const there = async (n) => (await window.rb.existsMany([`${udir}\\${n}.wav`]))[0];
        const until = async (f) => { for (let k = 0; k < 80 && !f(); k++) await wait(50); return f(); };
        const button = (text) => [...document.querySelectorAll('.overlay')].at(-1)?.querySelectorAll('button') && [...[...document.querySelectorAll('.overlay')].at(-1).querySelectorAll('button')].find((x) => x.textContent === text);

        const form = b.editTrack(mine); await until(() => document.querySelector('.trackinfo'));
        const box = [...document.querySelectorAll('.trackinfo label.check')].find((l) => l.textContent === tx('No stems for this track')).querySelector('input'); box.click();
        document.querySelector('.dialog:has(.trackinfo) .dialog-buttons button.primary').click(); await form;
        const marked = lib.get(mine).noStems === true;
        const refused = (await app.separateStems(mine, { urgent: false })) === null && !app.stemJobs.has(mine);
        const asked = []; const real = app.separateStems; app.separateStems = async (id, o) => { asked.push([id, o?.urgent]); return null; };
        const cfg = lib.settings.downloads; const dl = (stems) => { lib.settings = { ...lib.settings, downloads: { ...cfg, stems, playlist: false } }; app.downloads.afterImport({ id: 'smoke-u', title: 'Mine' }, `${udir}\\Mine.wav`); };
        dl(true); const none = asked.length; app.setNoStems([mine], false); dl(false); const off = asked.length; dl(true); const on = asked.length === 1 && asked[0][0] === mine && asked[0][1] === false;
        app.separateStems = real;
        step('tracks marked without stems are left alone; downloads get their stems when asked', marked && refused && none === 0 && off === 0 && on, `marked ${marked} · refused ${refused} · download: marked ${none}, option off ${off}, on ${on}`);

        const { openUnusedFiles } = await import('./ui/unused-files.js');
        const shown = openUnusedFiles(app, { folders: [{ dir: udir, deep: true }] });
        await until(() => document.querySelectorAll('.uf-row').length);
        const names = () => [...document.querySelectorAll('.uf-row .dup-title')].map((x) => x.textContent).join();
        const found = names(); const idle = document.querySelector('.uf-delete').disabled;
        document.querySelector('.uf-row input').click(); await window.rb.smokeShot('unused-files');
        button(tx('Import into the collection')).click(); await until(() => names() === 'Spare B.wav');
        const imported = lib.idForPath(`${udir}\\Spare A.wav`);
        document.querySelector('.uf-row input').click(); document.querySelector('.uf-delete').click();
        await until(() => button(tx('OK'))); button(tx('OK')).click();
        await until(() => button(tx('Delete for good'))); const kept = await there('Spare B'); button(tx('Delete for good')).click();
        await until(() => !document.querySelector('.uf-row')); const gone = !(await there('Spare B'));
        button(tx('Close')).click(); await shown;
        step('unused files: listed without the stems, imported or deleted', found === 'Spare A.wav,Spare B.wav' && idle && !!imported && kept && gone && await there('stems\\x\\vocals'), `found ${found} · imported ${!!imported} · asked again before deleting for good ${kept} · deleted ${gone}`);

        const no = app.deleteTracksAndFiles([mine]); await until(() => button(tx('Cancel'))); await window.rb.smokeShot('delete-track'); button(tx('Cancel')).click(); await no;
        const safe = !!lib.get(mine) && await there('Mine');
        const yes = app.deleteTracksAndFiles([mine]); await until(() => button(tx('Delete'))); button(tx('Delete')).click();
        await until(() => button(tx('Delete for good'))); button(tx('Delete for good')).click(); const n = await yes;
        const again = !app.downloads.isDone('smoke-u');
        step('a track deleted with its file: asked first, gone from the disk and the collection', safe && n === 1 && !lib.get(mine) && !(await there('Mine')) && again, `cancel keeps it ${safe} · deleted ${n} · can be downloaded again ${again}`);
        lib.removeTracks([imported]); lib.settings = { ...lib.settings, autoAnalyze: auto, downloads: cfg };
      }
      {
        const art = [...document.querySelectorAll('.deck')].map((d) => [getComputedStyle(d).getPropertyValue('--deck').trim(), getComputedStyle(d.querySelector('.deck-art')).backgroundImage]).filter(([, i]) => i.includes('gradient'));
        const names = [...document.querySelectorAll('.list-tools > *')].at(-1); const all = new Set(art.map(([, i]) => i));
        step('a deck without a cover has its own colour; GENRES is at the far right', art.length >= 2 && all.size === new Set(art.map(([c]) => c)).size && names === b.genresBtn, `${art.map(([c, i]) => `${c}: ${i.slice(0, 60)}`).join(' | ')}`);
      }

      // Search online (offline: canned answer like the merged Spotify + Deezer one): Genre ticked by
      // default, only ticked fields change.
      const { lookupApi } = await import('./ui/track-lookup.js');
      const realLookup = lookupApi.lookup;
      lookupApi.lookup = async () => ({ sources: ['Spotify', 'Deezer'], errors: [], candidates: [
        { source: 'spotify', completedFrom: 'deezer', title: 'Kick 140', mixName: 'Extended Mix', artist: 'Smoke Artist', album: 'Smoke EP', albumArtist: 'Smoke Artist',
          genre: 'Melodic Techno', genres: ['Melodic Techno', 'Hard Techno'], year: 2024, trackNumber: 2, discNumber: 1, label: '', duration: e.duration, artworkUrl: '', thumbUrl: '', url: '' },
        { source: 'deezer', title: 'Kick 140', mixName: '', artist: 'Smoke Artist', album: 'Smoke EP', albumArtist: 'Smoke Artist',
          genre: 'Dance', genres: ['Dance'], year: 2024, trackNumber: 2, discNumber: 1, label: 'Smoke Records', duration: 300, artworkUrl: '', thumbUrl: '', url: '' }] });
      const closed2 = b.editTrack(t.id);
      await wait(300);
      document.querySelector('.trackinfo .ti-sp-open').click();
      await wait(200);
      const ticked = [...document.querySelectorAll('.ti-sp-row')].filter((r) => r.querySelector('input').checked).map((r) => r.querySelector('.ti-sp-k').textContent);
      const options = [...document.querySelectorAll('.ti-sp-status select option')].map((o) => o.textContent.slice(0, 9));
      let askedSource = null;
      const canned = lookupApi.lookup;
      lookupApi.lookup = async (q, src) => { askedSource = src; return canned(q, src); };
      document.querySelector('.ti-sp-source [data-source="spotify"]').click();
      await wait(150);
      const spotifyAsked = askedSource;
      document.querySelector('.ti-sp-source [data-source="deezer"]').click();
      await wait(150);
      const deezerAsked = askedSource;
      await window.rb.smokeShot('lookup');
      document.querySelector('.ti-spotify .dlc-primary').click();
      await wait(100);
      document.querySelector('.dialog:has(.trackinfo) .dialog-buttons button.primary').click();
      await closed2;
      lookupApi.lookup = realLookup;
      const s2 = lib.get(t.id);
      step('track information: Search online fills the ticked fields', ticked.join() === 'Genre' && s2.genre === 'Melodic Techno' && s2.title === 'Kick 140 (edited)' && s2.album !== 'Smoke EP'
        && options.join() === '[Spotify],[Deezer] ' && spotifyAsked === 'spotify' && deezerAsked === 'deezer',
        `ticked [${ticked}] · genre ${s2.genre} · title ${s2.title} · album ${s2.album} · options ${options} · source ${spotifyAsked}/${deezerAsked}`);
      if (await window.rb.smokeDlTest()) {
        const r = await window.rb.metadata.lookup({ title: 'Trois nuits par semaine', artist: 'Indochine' }, 'deezer');
        const dz = r.candidates.find((c) => c.source === 'deezer');
        step('track information: real Deezer lookup has genres', r.sources.includes('Deezer') && !!dz?.genre && dz.year > 0, `${dz?.artist} — ${dz?.title} · ${dz?.album} ${dz?.year} · ${dz?.genres} · ${dz?.label} · errors ${r.errors}`);
      }

      // Auto-tag (offline: canned Spotify / Deezer): recipe -> review -> apply -> undo.
      {
        const { autotagApi, openAutoTag, undoAutoTag } = await import('./ui/autotag.js');
        const real = { ...autotagApi };
        const asked = [];
        autotagApi.pause = 0;
        autotagApi.lookup = async (q, source) => {
          asked.push(`${source}:${q.artist}|${q.title}`);
          if (source === 'spotify') return { candidates: [{ title: 'Kick 128', mixName: 'Original Mix', artist: 'Smoke DJ', duration: lib.all().find((x) => x.title === 'Kick 128')?.duration ?? 24 }] };
          return { candidates: q.artist === 'Smoke DJ' ? [{ title: 'Kick 128', mixName: 'Original Mix', artist: 'Smoke DJ', genre: 'Techno', duration: 24 }] : [] };
        };
        const k128 = lib.all().find((x) => x.title === 'Kick 128');
        const before = { title: k128.title, artist: k128.artist ?? '', genre: k128.genre ?? '' };
        lib.update(k128.id, { genre: '' });
        const done = openAutoTag(app, [k128.id]);
        await wait(200);
        const stepsShown = document.querySelectorAll('.at-step').length;
        document.querySelector('.autotag-dialog .dialog-buttons .primary').click();
        for (let i = 0; i < 50 && !document.querySelector('.at-change'); i++) await wait(50);
        const changes = [...document.querySelectorAll('.at-change')].map((x) => `${x.querySelector('.at-k').textContent}=${x.querySelector('.at-to')?.textContent}`);
        await window.rb.smokeShot('autotag');
        document.querySelector('.autotag-dialog .dialog-buttons .primary').click();
        for (let i = 0; i < 50 && !/done/.test(document.querySelector('.autotag-dialog h2')?.textContent ?? ''); i++) await wait(50);
        const after = lib.get(k128.id);
        const applied = { title: after.title, artist: after.artist, genre: after.genre };
        document.querySelector('.autotag-dialog .dialog-buttons .primary').click();
        await done;
        undoAutoTag(app);
        const undone = lib.get(k128.id);
        Object.assign(autotagApi, real);
        step('auto-tag: Spotify title + artist, then the genre with them; review, apply, undo',
          stepsShown === 2 && changes.join() === 'Title=Kick 128 (Original Mix),Artist=Smoke DJ,Genre=Techno' && asked.join() === `spotify:${before.artist}|Kick 128,genre:Smoke DJ|Kick 128 (Original Mix)`
            && applied.title === 'Kick 128 (Original Mix)' && applied.artist === 'Smoke DJ' && applied.genre === 'Techno'
            && undone.title === 'Kick 128' && (undone.artist ?? '') === before.artist && (undone.genre ?? '') === '',
          `${stepsShown} steps · ${changes} · asked ${asked} · applied ${JSON.stringify(applied)} · undo → ${undone.title}/${undone.artist}/${undone.genre}`);
        lib.update(k128.id, { genre: before.genre });
        if (await window.rb.smokeDlTest()) {
          const { runRecipe } = await import('../shared/autotag.js');
          const [r] = await runRecipe([{ id: 'x', title: 'INDOCHINE - Trois nuits par semaine (clip officiel)', artist: '', duration: 312 }],
            { tolerance: 4, steps: [{ source: 'deezer', fields: ['title', 'artist', 'genre', 'year'], titleWithMix: true }] }, window.rb.metadata.lookup);
          step('auto-tag: real Deezer recipe', r.steps[0].changes.map((c) => `${c.field}=${c.to}`).join() === 'title=Trois nuits par semaine,artist=Indochine,genre=Disco,year=1985',
            r.steps[0].changes.map((c) => `${c.field}=${c.to}`).join() || r.steps[0].error);
        }
      }

      // Name cleaner: a download named like a video is cleaned when it joins the collection, and
      // "Clean names" fixes tracks already there.
      {
        const src = lib.all().find((x) => x.title === 'Kick 100');
        const wav = await (await fetch(mediaUrl(src.path))).arrayBuffer();
        const dirty = `${dir}\\downloads\\Indochine - Trois nuits par semaine (Clip officiel) [Paroles].wav`;
        await window.rb.writeFile(dirty, new Uint8Array(wav));
        await app.downloads.finished({ id: 'smoke-clean', title: 'Indochine - Trois nuits par semaine (Clip officiel) [Paroles]' }, dirty);
        const added = lib.get(lib.idForPath(dirty));
        const other = lib.all().find((x) => x.title === 'Kick 140 (edited)');
        lib.update(other.id, { title: 'Kick 140 (Official Visualizer) | Lyrics', artist: 'Smoke DJ - Topic' });
        const { openCleanNames } = await import('./ui/clean-names.js');
        const closedClean = openCleanNames(app, [other.id, added.id]);
        await wait(150);
        const proposals = document.querySelectorAll('.at-clean').length;
        await window.rb.smokeShot('clean-names');
        document.querySelector('.autotag-dialog .dialog-buttons .primary').click();
        await closedClean;
        const fixed = lib.get(other.id);
        step('name cleaner: downloads cleaned on arrival, Clean names on the collection',
          added?.title === 'Trois nuits par semaine' && added?.artist === 'Indochine' && proposals === 1 && fixed.title === 'Kick 140' && fixed.artist === 'Smoke DJ',
          `download → ${added?.artist} / ${added?.title} · ${proposals} proposal(s) · collection → ${fixed.artist} / ${fixed.title}`);
        lib.update(other.id, { title: 'Kick 140 (edited)', artist: '' });
      }

      // Date Added shows the time for tracks added now.
      b.select('collection');
      await wait(200);
      const dates = [...document.querySelectorAll('.td.c-dateAdded')].map((x) => x.textContent);
      step('date added with time', dates.some((x) => /^\d{4}-\d\d-\d\d \d\d:\d\d$/.test(x)), dates.slice(0, 4).join(' | '));
    }

    // ---- Playlist tree: drag a playlist into a folder, then back to the top level ----
    {
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      const folder = lib.createNode('folder', 'Club sets');
      const pl = lib.createNode('playlist', 'Peak time');
      await wait(100);
      const row = (id) => document.querySelector(`.tree-item[data-id="${id}"]`);
      const drag = (from, to, where) => {
        const dt = new DataTransfer();
        from.dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer: dt }));
        const r = to.getBoundingClientRect();
        const y = r.top + r.height * (where === 'before' ? 0.1 : where === 'after' ? 0.9 : 0.5);
        to.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt, clientY: y }));
        const mark = to.className;
        to.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt, clientY: y }));
        return mark;
      };
      const mark = drag(row(pl.id), row(folder.id), 'inside');
      await wait(100);
      const inside = lib.findNode(pl.id)?.parent?.id === folder.id;
      await window.rb.smokeShot('tree');
      drag(row(folder.id), row(pl.id), 'inside');   // a folder into its own child: refused
      const refused = lib.findNode(folder.id)?.parent === null;
      drag(row(pl.id), document.querySelector('.tree-section[title^="Drop"]'), 'inside');
      await wait(100);
      // back at the top level (another playlist, e.g. "Suspected duplicates" made by a download
      // checked in the background, may have been added after it)
      const top = lib.findNode(pl.id)?.parent === null && lib.playlists.some((n) => n.id === pl.id);
      step('playlist tree: drag into a folder and back', inside && /drop-into/.test(mark) && refused && top, `inside=${inside} (${mark}) refused=${refused} top=${top}`);
      lib.deleteNode(folder.id); lib.deleteNode(pl.id);
    }

    // ---- Histories can be cleaned: entries, one day, or all; full screen setting ----
    {
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      const b = app.browser;
      const ids = lib.all().slice(0, 3).map((t) => t.id);
      lib.histories.push({ id: 'history-2026-01-01', date: '2026-01-01', trackIds: [...ids] });
      lib.emit('history', {});
      b.select('history-2026-01-01');
      await wait(100);
      b.selected = new Set([b.rows[0].key]);
      await b.removeSelected();
      const afterRemove = lib.histories.find((x) => x.id === 'history-2026-01-01')?.trackIds.length;
      const okDialog = async (fn) => { const p = fn(); await wait(150); document.querySelector('.dialog-buttons button.primary')?.click(); await p; };
      await okDialog(() => b.deleteHistory(lib.histories.find((x) => x.id === 'history-2026-01-01')));
      const deleted = !lib.histories.some((x) => x.id === 'history-2026-01-01') && b.source === 'collection';
      lib.histories.push({ id: 'history-2026-01-02', date: '2026-01-02', trackIds: [ids[0]] }, { id: 'history-2026-01-03', date: '2026-01-03', trackIds: [ids[1]] });
      lib.emit('history', {});
      await wait(100);
      const before = lib.histories.length;
      await okDialog(() => b.clearHistories());
      await wait(100);
      const trashBtn = !!document.querySelector('.tree-section button[title="Delete all histories"]');
      step('histories: remove entries, delete a day, delete all', afterRemove === 2 && deleted && before >= 2 && lib.histories.length === 0 && !trashBtn && lib.all().length >= ids.length,
        `entries 3 -> ${afterRemove}, day deleted=${deleted}, all ${before} -> ${lib.histories.length}`);
      const fs = await window.rb.fullscreen();
      await window.rb.setFullscreen({ startMode: 'fullscreen' });
      const full = await window.rb.fullscreen();
      await window.rb.setFullscreen({ startMode: 'maximized' });
      step('window at start: maximised by default (setting)', fs.startMode === 'maximized' && fs.now === false && full.startMode === 'fullscreen',
        `default ${fs.startMode}, smoke window full screen=${fs.now}, after change ${full.startMode}`);
    }

    // 1.58.0: Modder (pad mode keys bound to the modes of your choice) + DDJ-FLX2 SHIFT + top-row pad
    {
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      const p2 = app.plugins.forPort('DDJ-FLX2');
      const sent = [];
      const flx2 = app.midi.attachDriver('virtual-flx2', await app.plugins.mapping(p2), (b) => sent.push(b), 'DDJ-FLX2 (virtual)', p2);
      const savedBinds = app.library.settings.modeBinds;
      const rx = (...m) => m.forEach((x) => flx2.receive(x));
      // SHIFT (90 3F) + pad 3 of the hot cue layer (98 02): LOOP; then the pads set loops
      rx([0x90, 0x3f, 0x7f], [0x98, 0x02, 0x7f], [0x98, 0x02, 0], [0x90, 0x3f, 0]);
      const viaShift = flx2.decks[0].mode;
      // SHIFT + BEAT SYNC (90 2A) then pad 1: HOT CUE
      rx([0x90, 0x3f, 0x7f], [0x90, 0x2a, 0x7f], [0x90, 0x2a, 0], [0x90, 0x3f, 0]);
      const choosing = !!flx2.decks[0].modeSelect;
      rx([0x97, 0x60, 0x7f], [0x97, 0x60, 0]);
      const viaSelect = flx2.decks[0].mode;
      // the Modder: shows this controller, LOOP key -> BEAT JUMP, pads follow
      app.modder.show('pioneer-ddj-flx2');
      for (let k = 0; k < 40 && !document.querySelector('.modder .md-key'); k++) await wait(25);
      const keys = [...document.querySelectorAll('.modder .md-deck:first-child .md-key')].map((b) => b.textContent);
      rx([0x90, 0x3f, 0x7f], [0x98, 0x02, 0x7f], [0x98, 0x02, 0], [0x90, 0x3f, 0]); // pressing the key picks it
      await wait(50);
      const picked = document.querySelector('.modder .md-key.picked')?.textContent;
      [...document.querySelectorAll('.modder .md-mode')].find((b) => b.textContent.startsWith('BEAT JUMP'))?.click();
      await wait(50);
      const bound = flx2.keyMode('BeatLoop');
      const deckMode = flx2.decks[0].mode;
      sent.length = 0;
      flx2.updateLeds(true);
      const blinkLeds = sent.filter((b) => b[0] === 0x97).length;
      await window.rb.smokeShot('modder');
      const pos = d1.position();
      rx([0x97, 0x61, 0x7f], [0x97, 0x61, 0]); // pad 2 of the loop layer: BEAT JUMP
      await wait(30);
      const jumped = Math.abs(d1.position() - pos) > 0.05;
      document.querySelector('.modder .md-foot .dbtn')?.click(); // back to the defaults
      await wait(30);
      const reset = flx2.keyMode('BeatLoop');
      // a controller with mode buttons (not connected: prepared from its mapping)
      await app.modder.show('pioneer-ddj-grv6');
      for (let k = 0; k < 40 && document.querySelectorAll('.modder .md-deck:first-child .md-keycol').length < 4; k++) await wait(25);
      const cols = document.querySelectorAll('.modder .md-deck:first-child .md-keycol').length;
      await wait(150);
      await window.rb.smokeShot('modder-buttons');
      app.modder.close();
      app.midi.controllers.delete('virtual-flx2');
      app.library.setSetting('modeBinds', savedBinds);
      step('Modder + DDJ-FLX2 pad modes: SHIFT + top-row pad, SHIFT + BEAT SYNC then a pad, a key bound to another mode',
        viaShift === 'BEAT LOOP' && choosing && viaSelect === 'HOT CUE' && keys.length === 4 && /LOOP/.test(picked ?? '') && bound === 'BEAT JUMP' && deckMode === 'BEAT JUMP' && blinkLeds > 0 && reset === 'BEAT LOOP' && cols === 4,
        `shift ${viaShift} · select ${choosing}/${viaSelect} · keys ${keys.join(', ')} · picked ${picked} · bound ${bound}/${deckMode} · leds ${blinkLeds} · jumped ${jumped} · reset ${reset} · GRV6 keys ${cols}`);
    }

    // 1.57.0: the stem queue (sorted, reordered, sent first, removed); MT label; sister app logos; Preferences on General; FLX2 stems mod
    {
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      const ids = lib.all().slice(0, 3).map((t) => t.id);
      if (ids.length === 3 && (await window.rb.stems.status()).models.fast && (await window.rb.stems.status()).models.hq) {
        const hold = app.pumpStems; app.pumpStems = () => {}; // nothing starts while the queue is checked
        const ps = ids.map((id) => app.separateStems(id, { quality: 'hq', urgent: false }));
        await wait(100);
        const asked = [...app.stemOrder];
        openStemQueue(app); await wait(80);
        const rows = document.querySelectorAll('.sq-row.wait').length;
        app.reorderStems([ids[2]]);
        const next = app.stemOrder[0];
        const sel = document.querySelector('.sq-head select'); sel.value = 'title'; sel.dispatchEvent(new Event('change'));
        const titles = app.stemOrder.map((id) => lib.get(id).title);
        app.removeStemJob(ids[1]);
        const removed = await ps[1];
        await window.rb.smokeShot('stem-queue');
        app.pumpStems = hold;
        app.removeStemJob(ids[0]); app.removeStemJob(ids[2]);
        await Promise.all(ps); await wait(200);
        document.querySelector('.overlay')?.remove(); app.stemQueueView = null;
        step('stem queue: listed, sent first, sorted, removed', [...asked].sort().join() === [...ids].sort().join() && rows === 3 && next === ids[2] && titles.join('|') === [...titles].sort((a, b) => a.localeCompare(b)).join('|') && removed === null && !app.stemJobs.size && !app.stemOrder.length,
          `rows ${rows} · next ${lib.get(next)?.title} · sorted ${titles.join(', ')} · removed ${removed}`);
        // a running separation can be stopped
        const hq = lib.all().find((x) => x.stems === 'hq');
        const kept = hq ? await app.separateStems(hq.id, { quality: 'fast' }) : null;
        const bare = lib.all().filter((x) => !x.stems).map((x) => x.id);
        const run = app.separateStems(bare[0], { quality: 'fast' });
        for (let i = 0; i < 200 && app.stemJobs.get(bare[0])?.state !== 'running'; i++) await wait(25);
        app.removeStemJob(bare[0]);
        const stopped = await run;
        const after = await app.separateStems(bare[1] ?? bare[0], { quality: 'fast', urgent: true });
        step('stem queue: a running separation stops, the engine goes on; HQ stems are not redone in FAST', stopped === null && after?.stems?.length === 4 && (!hq || (kept?.quality === 'hq' && !app.stemJobs.size)), `stopped ${stopped} · next one ${after?.stems?.length} stems · HQ kept ${kept?.quality}`);
      }
      const mt = app.deckViews[0].mtBtn;
      const logos = [app.relightedBtn, app.remashedBtn].map((b) => b.querySelector('img.app-logo')?.getAttribute('src'));
      step('MT button and the sister apps\' logos in the top bar', mt.textContent === 'MT' && logos.join() === 'assets/relighted.svg,assets/remashed.svg', `${mt.textContent} · ${logos.join(', ')}`);
      localStorage.setItem('reboxed.settingsTab', 'stems');
      const closed = app.openSettings(); await wait(300);
      const tab = document.querySelector('.settings-tabs button.on, .settings-tabs [aria-selected=true]')?.dataset.tab ?? document.querySelector('.settings-head h3')?.textContent;
      document.querySelector('.settings-close')?.click(); await closed;
      const flx2 = app.plugins.all.find((p) => p.id === 'pioneer-ddj-flx2');
      step('Preferences open on General; DDJ-FLX2 has the stems mod', /general/i.test(String(tab)) && flx2?.mods?.[0]?.id === 'stems' && !app.plugins.problem(flx2), `tab ${tab} · FLX2 mods ${flx2?.mods?.map((m) => m.id)}`);
    }
    // 1.58.1: delete a track's stems (track menu)
    {
      const t = lib.all().find((x) => x.stems && !app.engine.decks.some((d) => d.track?.id === x.id));
      if (t) {
        const before = await window.rb.stems.meta(t.id, t.path).catch(() => null);
        const n = await app.deleteStems([t.id], { ask: false });
        const after = await window.rb.stems.meta(t.id, t.path).catch(() => null);
        const menuHas = typeof app.deleteStems === 'function';
        step('stems deleted from the track menu: files gone, the track has no stems', !!before && n === 1 && !after && !lib.get(t.id).stems && menuHas,
          `before ${before?.quality} · deleted ${n} · after ${after?.quality ?? 'none'} · field ${lib.get(t.id).stems ?? 'none'}`);
      } else step('stems deleted from the track menu: files gone, the track has no stems', true, 'no track with stems at this point (skipped)');
    }
    // ---- 1.18: Stems list, Preview column, played tracks, phrases by hand, transfer, setup, second output ----
    {
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      const b = app.browser;
      const kicks = lib.all().filter((t) => /^Kick (100|128|140)/.test(t.title) && t.analyzed);
      b.select('stems'); await wait(50);
      const stemRows = b.rows.length; const withStems = lib.all().filter((t) => t.stems).length;
      if (!lib.settings.columns.includes('preview')) lib.setSetting('columns', [...lib.settings.columns, 'preview']);
      b.select('collection'); await wait(150);
      const showRow = async (id) => { b.scroller.scrollTop = Math.max(0, b.rows.findIndex((r) => r.track.id === id) * 24 - 24); b.renderBody(); await wait(50); };
      await showRow(kicks[0].id);
      const previews = b.body.querySelectorAll('img.wave-preview').length;
      step('Stems list and waveform Preview column', stemRows === withStems && kicks.length > 0 && kicks.every((t) => t.wavePreview?.length > 100) && previews > 0,
        `stems ${stemRows}/${withStems} · previews ${kicks.filter((t) => t.wavePreview).length}/${kicks.length} tracks, ${previews} on screen`);

      // 1.31: interface choices kept between sessions (beat jump page 2, a list sorted by BPM…)
      {
        const dv = app.deckViews[0];
        dv.setPadMode('BEAT JUMP'); dv.setPadPage(1);
        const pl = lib.playlists.find((n) => n.type === 'playlist');
        b.select(pl.id);
        await wait(50);
        const bpmHead = b.el.querySelector('.th.c-bpm');
        bpmHead?.click();                      // ascending BPM
        await wait(50);
        const sortKept = app.ui.get(`sort:${pl.id}`);
        b.select('collection');
        const collSort = b.sort.col;
        b.select(pl.id);
        const sortBack = `${b.sort.col}:${b.sort.dir}`;
        // a new launch: the deck starts from the default (nothing written), then takes its choices back
        dv.uiRestored = false;
        dv.setPadMode('HOT CUE');
        const meanwhile = app.ui.get('deck0.pads')?.mode;
        dv.restoreUi();
        const restored = `${dv.padMode} p${dv.padPage + 1}`;
        b.source = 'collection';
        b.restoreUi();
        const listBack = b.source === pl.id;
        // Preferences: off = defaults; back to the defaults forgets everything
        const count = app.ui.count;
        lib.settings.rememberUi = false;
        const offRead = app.ui.get('deck0.pads', 'default');
        lib.settings.rememberUi = true;
        app.ui.clear();
        dv.setPadMode('HOT CUE');
        step('interface choices kept between sessions: pad page, the sort of each list, the open list; off and reset',
          sortKept?.col === 'bpm' && sortKept.dir === 1 && collSort === 'dateAdded' && sortBack === 'bpm:1' && meanwhile === 'BEAT JUMP' && restored === 'BEAT JUMP p2'
            && listBack && count >= 3 && offRead === 'default' && app.ui.count <= 2,
          `sort kept ${JSON.stringify(sortKept)} · collection ${collSort} · playlist again ${sortBack} · deck after restart ${restored} (memory kept ${meanwhile}) · list reopened ${listBack} · ${count} choices · off ${offRead} · after reset ${app.ui.count}`);
      }
      // 1.28: CLASSIC writes nothing in the history, PERFORMANCE writes the tracks played
      {
        const count = () => lib.histories.reduce((n, x) => n + x.trackIds.length, 0);
        const plays = () => lib.get(kicks[1].id)?.playCount ?? 0;
        const modes = [...app.modeSel.options].map((o) => o.value).join();
        app.setMode('classic');
        const [h0, p0] = [count(), plays()];
        app.engine.onTrackPlayed({ track: kicks[1] });
        const [h1, p1] = [count(), plays()];
        app.setMode('performance');
        const perfEdge = app.modeSel.classList.contains('perf');
        app.engine.onTrackPlayed({ track: kicks[1] });
        const [h2, p2] = [count(), plays()];
        app.setMode('classic');
        step('CLASSIC mode writes nothing in the history; PERFORMANCE writes the tracks played',
          modes === 'classic,performance,library' && h1 === h0 && p1 === p0 && h2 === h0 + 1 && p2 === p0 + 1 && perfEdge && lib.settings.playMode === 'classic' && app.modeSel.value === 'classic',
          `options ${modes} · classic: history ${h0}→${h1}, plays ${p0}→${p1} · performance: history →${h2}, plays →${p2}, red edge ${perfEdge}`);
      }
      // 1.41: PLANNER, an extension: a map of the analysed tracks, a plan rated transition by
      // transition, suggestions, saved as a playlist; Space goes back to the decks
      {
        const pl = app.planner;
        app.setMode('planner');
        const refused = !document.body.classList.contains('planner-on') && pl.el.offsetParent === null && ![...app.modeSel.options].some((o) => o.value === 'planner');
        app.setPlannerEnabled(true);
        app.modeSel.value = 'planner'; app.modeSel.dispatchEvent(new Event('change'));
        await wait(300);
        const shown = document.body.classList.contains('planner-on') && !pl.el.hidden && app.browser.el.offsetParent === null && pl.canvas.width > 50;
        const analysed = lib.all().filter((t) => t.features?.length);
        const placed = pl.pos?.size ?? 0;
        pl.add(analysed.slice(0, Math.min(3, Math.max(1, analysed.length - 1))).map((t) => t.id));
        await wait(100);
        const rows = pl.list.querySelectorAll('.pl-row').length;
        const links = pl.list.querySelectorAll('.pl-link .pl-trans').length;
        const cards = pl.suggBox.querySelectorAll('.pl-card').length;
        const perMode = [];
        for (const m of ['tempo', 'key', 'sound']) { pl.modeSel.value = m; pl.modeSel.dispatchEvent(new Event('change')); await wait(50); perMode.push(`${m} ${pl.pos.size}`); }
        await window.rb.smokeShot('planner');
        pl.toPlaylist(pl.plan.trackIds, 'Smoke plan');
        const saved = lib.playlistList().find((p) => p.label === 'Smoke plan');
        const savedN = saved ? lib.findNode(saved.id).node.trackIds.length : 0;
        // 1.42: zoomed in, the tracks are cards (cover, title, artist); the free board keeps where
        // each card is put; the PLANNER button docks it under the decks outside the PLANNER mode
        const firstId = pl.plan.trackIds[0];
        const p0 = pl.toScreen(pl.pos.get(firstId));
        pl.view.scale = 12; pl.view.ox += pl.W / 2 - p0.x * 1; pl.view.oy += pl.H / 2 - p0.y * 1;
        const c0 = pl.toScreen(pl.pos.get(firstId)); pl.view.ox += pl.W / 2 - c0.x; pl.view.oy += pl.H / 2 - c0.y;
        pl.draw();
        const cardS = pl.cardS;
        const c1 = pl.toScreen(pl.pos.get(firstId));
        const cardHit = pl.pick(c1.x, c1.y + cardS / 2 + 14) === firstId;
        await wait(300); await window.rb.smokeShot('planner-zoom'); await wait(300);
        pl.resetView(); pl.draw();
        pl.setView('board');
        pl.boardAdd(pl.plan.trackIds.slice(0, 2), 100, 80);
        const bcards = pl.boardIn.querySelectorAll('.pl-bcard').length;
        const card = pl.boardIn.querySelector('.pl-bcard');
        const r0 = pl.board.getBoundingClientRect();
        const at = (x, y, type) => card.dispatchEvent(new PointerEvent(type, { bubbles: true, button: 0, pointerId: 1, clientX: r0.left + x, clientY: r0.top + y }));
        at(130, 110, 'pointerdown'); at(330, 260, 'pointermove'); at(330, 260, 'pointerup');
        const moved = pl.plan.board?.[card.dataset.id];
        // 1.42.1: link two cards with the ● handle, write a comment; hide panel blocks for the plan's list
        const other = [...pl.boardIn.querySelectorAll('.pl-bcard')].find((c) => c.dataset.id !== card.dataset.id);
        const hb = pl.boardCard(card.dataset.id).querySelector('.pl-bhandle').getBoundingClientRect();
        const ob = other.getBoundingClientRect();
        const ev = (el, type, x, y) => el.dispatchEvent(new PointerEvent(type, { bubbles: true, button: 0, pointerId: 1, clientX: x, clientY: y }));
        ev(pl.boardCard(card.dataset.id).querySelector('.pl-bhandle'), 'pointerdown', hb.x + 7, hb.y + 7);
        ev(pl.board, 'pointermove', ob.x + ob.width / 2, ob.y + 30);
        ev(pl.board, 'pointerup', ob.x + ob.width / 2, ob.y + 30);
        for (let k = 0; k < 40 && !document.querySelector('.pl-note-edit'); k++) await wait(25);
        const noteBox = document.querySelector('.pl-note-edit');
        if (noteBox) { noteBox.value = 'Filter out the bass on the break'; noteBox.closest('.dialog').querySelector('.dialog-buttons button.primary').click(); }
        await wait(150);
        const linkOk = pl.plan.links?.length === 1 && pl.plan.links[0].note === 'Filter out the bass on the break'
          && pl.boardIn.querySelectorAll('.pl-blink').length === 1 && pl.boardIn.querySelectorAll('.pl-bline').length === 1;
        // 1.42.2: zoom out on the board and the map; a playlist of the library in the panel, its tracks draggable
        pl.zoomBoard(1 / 1.25); pl.zoomBoard(0.3);
        const boardOut = Math.abs(pl.boardView.s - 0.3) < 0.01 && /scale\(0\.3\)/.test(pl.boardIn.style.transform);
        pl.fitBoard();
        const fitted = pl.boardView.s > 0.3 && pl.boardView.s <= 1;
        pl.setView('map'); for (let k = 0; k < 6; k++) pl.zoomMap(1 / 1.4);
        const mapOut = pl.view.scale >= 0.2 && pl.view.scale < 0.5;
        pl.resetView(); pl.setView('board');
        pl.plSel.value = 'collection'; pl.plSel.dispatchEvent(new Event('change')); await wait(50);
        const plRows = pl.plRows.querySelectorAll('.pl-card[draggable="true"]').length;
        // 1.43: a chain into the plan in one click, the link's ✕, an endless board, the grid with filters, resizable blocks
        const { addPairLink: addPairLinkSmoke } = await import('../shared/planner.js');
        const [ca, cb] = [card.dataset.id, other.dataset.id];
        pl.setPlan({ trackIds: pl.plan.trackIds.filter((x) => x !== ca && x !== cb) });
        pl.boardIn.querySelector('.pl-blink-btn.chain').click(); await wait(50);
        const chained = pl.plan.trackIds.includes(ca) && pl.plan.trackIds.includes(cb);
        pl.boardView.ox = 50000; pl.boardView.oy = -40000; pl.placeBoard();
        const endless = /translate\(50000px, -40000px\)/.test(pl.boardIn.style.transform);
        pl.fitBoard();
        pl.boardIn.querySelector('.pl-blink-btn.del').click(); await wait(50);
        const delOk = (pl.plan.links ?? []).length === 0;
        pl.saveLinks(addPairLinkSmoke(pl.plan.links, ca, cb, 'Filter out the bass on the break'));
        pl.setView('grid'); await wait(100);
        const tilesAll = pl.gGrid.querySelectorAll('.pl-gtile').length;
        pl.save({ grid: { keys: ['8A'] } }); pl.renderGrid();
        const tiles8A = [...pl.gGrid.querySelectorAll('.pl-gtile')].map((x) => lib.get(x.dataset.id)?.key);
        pl.save({ grid: { dance: [99, 100] } }); pl.renderGrid();
        const tilesNone = pl.gGrid.querySelectorAll('.pl-gtile').length;
        pl.save({ grid: {} }); pl.renderGrid();
        const gridOk = tilesAll === pl.tracks.length && tiles8A.length >= 1 && tiles8A.every((k) => k === '8A') && tilesNone <= tilesAll && pl.gKeys.querySelectorAll('.pl-gkey').length === 24;
        await wait(200); await window.rb.smokeShot('planner-grid'); await wait(200);
        pl.setView('board');
        const sb = pl.splits.sugg; const sr = sb.getBoundingClientRect();
        const sh0 = pl.blocks.sugg.getBoundingClientRect().height;
        const pe = (type, y) => sb.dispatchEvent(new PointerEvent(type, { bubbles: true, button: 0, pointerId: 1, clientX: sr.x + 10, clientY: y }));
        pe('pointerdown', sr.y + 3); pe('pointermove', sr.y - 120); pe('pointerup', sr.y - 120);
        const sh1 = pl.blocks.sugg.getBoundingClientRect().height;
        const resized = sh1 > sh0 + 60 && pl.cfg.sizes?.sugg > 0;
        sb.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
        const listH0 = pl.list.clientHeight;
        for (const k of ['hideStats', 'hideCurve', 'hidePl', 'hideSugg']) pl.sideToggles.find((b) => b.dataset.k === k).click();
        await wait(100);
        const listH1 = pl.list.clientHeight;
        pl.sideBtn.click(); await wait(100);
        const sideGone = pl.el.querySelector('.pl-side').offsetParent === null;
        pl.sideBtn.click();
        for (const k of ['hideStats', 'hideCurve', 'hidePl', 'hideSugg']) pl.sideToggles.find((b) => b.dataset.k === k).click();
        await wait(50);
        const sideBack = pl.el.querySelector('.pl-side').offsetParent !== null && !pl.suggBox.hidden;
        await wait(300); await window.rb.smokeShot('planner-board'); await wait(300);
        pl.boardRemove(other.dataset.id);
        const pruned = (pl.plan.links ?? []).length === 0;
        pl.setView('map');
        const boardKept = !!moved && moved[0] === 300 && moved[1] === 230 && pl.board.hidden;
        app.toggleLayout();
        const left = !document.body.classList.contains('planner-on') && pl.el.offsetParent === null && app.modeSel.value === app.playMode;
        app.plannerBtn.click(); await wait(200);
        const docked = !app.plannerBtn.hidden && !pl.el.hidden && pl.el.offsetParent !== null && app.browser.el.offsetParent === null && !document.body.classList.contains('planner-on');
        app.plannerBtn.click(); await wait(50);
        const undocked = pl.el.offsetParent === null && app.browser.el.offsetParent !== null;
        app.setPlannerEnabled(false);
        const gone = ![...app.modeSel.options].some((o) => o.value === 'planner');
        step('PLANNER (extension): map, plan with rated transitions, suggestions, playlist; zoom cards, free board with commented links, panel blocks hidden',
          refused && shown && placed === analysed.length && placed > 1 && rows === pl.plan.trackIds.length && rows >= 1 && links === rows - 1
            && cards >= 1 && savedN === rows && left && gone && cardS >= 26 && cardHit && bcards === 2 && boardKept && linkOk && chained && endless && delOk && gridOk && resized && pruned && boardOut && fitted && mapOut && plRows === lib.all().length && listH1 > listH0 + 100 && sideGone && sideBack && docked && undocked && app.plannerBtn.hidden,
          `off at first ${refused} · shown ${shown} · ${placed}/${analysed.length} placed · ${rows} in the plan, ${links} transitions, ${cards} suggestions · ${perMode.join(', ')} · playlist ${savedN} · zoom cards ${cardS}px hit ${cardHit} · board ${bcards} cards, moved to ${moved}, link ${linkOk} (pruned ${pruned}) · chain→plan ${chained} · endless ${endless} · ✕ ${delOk} · grid ${tilesAll} all / ${tiles8A.length} in 8A / ${tilesNone} at 99+ ${gridOk} · resize ${Math.round(sh0)}→${Math.round(sh1)}px ${resized} · zoom board 30% ${boardOut}, see all ${fitted}, map ${pl.view.scale} ${mapOut} · playlist block ${plRows} draggable · plan list ${listH0}→${listH1}px, panel off ${sideGone} back ${sideBack} · Space back ${left} · docked ${docked} / undocked ${undocked} · off again ${gone}`);
      }
      // 1.42: a Spotify playlist linked to two playlists of the collection: a track downloaded from
      // it lands in both; the playlist shows 🔗 and its right-click offers the link
      {
        const { link, addToLinked, unlink } = await import('./ui/playlist-links.js');
        const pa = lib.createNode('playlist', 'Linked A'); const pb = lib.createNode('playlist', 'Linked B');
        const named = lib.createNode('playlist', 'Smoke Spotify list');
        lib.findNode(named.id).node.src = 'spotify:smoke123';
        lib.addToPlaylist(named.id, [kicks[1].id]);
        const sp = { url: 'https://open.spotify.com/playlist/smoke123', name: 'Smoke Spotify list', platform: 'spotify' };
        const joined = await link(app, sp, pa.id, { follow: false });
        await link(app, sp, pb.id, { follow: false });
        const n = addToLinked(app, kicks[0].id, 'spotify:smoke123');
        const again = addToLinked(app, kicks[0].id, 'spotify:smoke123');
        const ta = lib.findNode(pa.id).node.trackIds; const tb = lib.findNode(pb.id).node.trackIds;
        b.renderTree(); await wait(50);
        const mark = !![...b.tree.querySelectorAll('.plink-mark')].length;
        lib.deleteNode(pb.id);
        const pruned = (await import('./ui/playlist-links.js')).links(app).length;
        unlink(app, 'spotify:smoke123', pa.id);
        const left = (lib.settings.playlistLinks ?? []).length;
        lib.deleteNode(pa.id); lib.deleteNode(named.id);
        step('a Spotify playlist linked to playlists of the collection: its downloads land in each of them',
          joined === 1 && n === 2 && again === 0 && ta.includes(kicks[0].id) && ta.includes(kicks[1].id) && tb.includes(kicks[0].id) && mark && pruned === 1 && left === 0,
          `back-filled ${joined} · added to ${n} playlist(s), again ${again} · A ${ta.length} B ${tb.length} · 🔗 in the tree ${mark} · after deleting B ${pruned} link(s) · unlinked ${left}`);
      }
      // 1.42: find missing covers (the lookup is replaced here: no network in the smoke test)
      {
        const { openFindCovers, coversApi } = await import('./ui/covers.js');
        const keep = { ...coversApi };
        const t = kicks[2] ?? kicks[0];
        const before = t.artwork ?? '';
        lib.update(t.id, { artwork: '' });
        const cover = 'https://e-cdns-images.dzcdn.net/images/cover/smoke/1000x1000-000000-80-0-0.jpg';
        Object.assign(coversApi, { pause: 0, spotify: async () => false, lookup: async () => ({ candidates: [{ title: t.title, artist: t.artist ?? '', duration: 1, artworkUrl: cover, thumbUrl: 'assets/logo.svg' }] }) });
        let asked = null;
        coversApi.fromUrl = async (u) => { asked = u; return 'smoke-cover.jpg'; };
        const missing = lib.all().filter((x) => !x.artwork).length;
        const done = openFindCovers(app);
        const dlg = () => document.querySelector('.covers-dialog');
        await wait(100);
        dlg().querySelector('.dialog-buttons button.primary').click();
        for (let k = 0; k < 100 && !dlg()?.querySelector('.cv-grid'); k++) await wait(30);
        const shown = dlg().querySelectorAll('.cv-item').length;
        [...dlg().querySelectorAll('.cv-item input')].forEach((x) => { if (x.closest('.cv-item').querySelector('b').textContent !== t.title) x.click(); });
        dlg().querySelector('.dialog-buttons button.primary').click();
        for (let k = 0; k < 100 && !/saved/.test(dlg()?.querySelector('h2')?.textContent ?? ''); k++) await wait(30);
        const got = lib.get(t.id).artwork;
        dlg().querySelector('.dialog-buttons button.primary').click();
        const res = await done;
        Object.assign(coversApi, keep);
        lib.update(t.id, { artwork: before });
        step('find missing covers: tracks without one are looked up, the ticked covers are saved',
          missing >= 1 && shown >= 1 && got === 'smoke-cover.jpg' && asked === cover && res?.saved >= 1,
          `${missing} without a cover · ${shown} found · saved ${got} from ${asked ? 'the Deezer URL' : '-'} · result ${JSON.stringify(res)}`);
      }
      lib.addToHistory(kicks[0].id); await wait(100);
      await showRow(kicks[0].id);
      const row =[...b.body.querySelectorAll('.tr')].find((r) => b.rows[Number(r.dataset.i)]?.track.id === kicks[0].id);
      step('a track played today is marked in the browser', lib.playedToday().has(kicks[0].id) && !!row?.classList.contains('played') && !!row.querySelector('.played-mark'),
        `played ${lib.playedToday().size} · row ${row?.className}`);

      const ph = [{ start: 0, end: 8, startBar: 0, bars: 4, label: 'INTRO', num: 1 }, { start: 8, end: 16, startBar: 4, bars: 4, label: 'CHORUS', num: 1 }];
      const before = d1.analysis?.phrases?.phrases ?? [];
      await app.setPhrases(d1, ph);
      await app.setPhrases(d1, relabelPhrase(d1.analysis.phrases.phrases, 0, 'DOWN'));
      const stored = await window.rb.getAnalysis(d1.track.id);
      const edited = stored?.phrases?.edited && stored.phrases.phrases[0].label === 'DOWN' && d1.analysis.phrases.phrases[0].label === 'DOWN';
      await app.resetPhrases(d1);
      step('phrases changed by hand are saved, and can be reset', !!edited && !d1.analysis.phrases.edited && d1.analysis.phrases.phrases.length === before.length,
        `edited ${edited} · after reset ${d1.analysis.phrases.phrases.length} phrase(s) (${before.length} before)`);

      // Export two tracks to a .rbxd on "a USB drive", forget them, then import as another computer would.
      {
        const { openRbxdExport, openRbxdImport } = await import('./ui/rbxd.js');
        const withSt = lib.all().find((t) => t.stems && kicks.some((k) => k.id === t.id)) ?? kicks[0];
        const other = kicks.find((t) => t.id !== withSt.id);
        const send = lib.createNode('playlist', 'To the other PC');
        lib.addToPlaylist(send.id, [withSt.id, other.id]);
        lib.update(withSt.id, { title: 'Edited before export', myTags: ['peak', 'smoke'], rating: 5 });
        const before = [withSt.id, other.id].map((id) => structuredClone(lib.get(id)));
        const grids = await Promise.all(before.map((t) => window.rb.getAnalysis(t.id)));
        const file = `${dir}\\usb\\smoke.rbxd`;
        const same = driveOf(before[0].path) === driveOf(file);
        const sent = await openRbxdExport(app, [send.id], { file });
        const lists = JSON.stringify(lib.playlists);
        lib.removeTracks([withSt.id, other.id]); lib.deleteNode(send.id);
        for (const t of before) await window.rb.putAnalysis(t.id, { emptied: true });
        const rep = await openRbxdImport(app, { file, auto: {} });
        const got = before.map((t) => lib.get(t.id));
        const back = await Promise.all(before.map((t) => window.rb.getAnalysis(t.id)));
        const diff = before.flatMap((t, i) => Object.keys(t).filter((k) => k !== 'missing' && JSON.stringify(t[k]) !== JSON.stringify(got[i]?.[k])).map((k) => `${k}: ${JSON.stringify(t[k])?.slice(0, 60)} -> ${JSON.stringify(got[i]?.[k])?.slice(0, 60)}`));
        const again = await openRbxdImport(app, { file, auto: {} });
        step('Reboxed export / import (.rbxd): every field, analysis, playlist and stems back, nothing copied nor analysed again',
          sent?.tracks === 2 && rep?.added === 2 && rep.toAnalyse === 0 && !diff.length && JSON.stringify(back) === JSON.stringify(grids) && (!same || sent.copied === 0)
            && lib.findNode(send.id)?.node.trackIds.join() === [withSt.id, other.id].join() && rep.stems === before.filter((t) => t.stems).length && again?.added === 0 && again.updated === 2,
          `${JSON.stringify(sent)} · ${JSON.stringify(rep)} · ${diff.join(' | ') || 'no field lost'}`);
        // Stems of the other Reboxed: read where they are, not copied; music moved with the file is found
        {
          const root = `${dir}\\usb\\Their Stems`; const stem = other.path.split('\\').pop().replace(/\.[^.]+$/, '');
          await window.rb.writeFile(`${root}\\${stem}\\reboxed-stems.json`, JSON.stringify({ track: other.path, quality: 'hq', format: 'mp3' }));
          const there = await window.rb.copyInto(other.path, `${dir}\\usb\\moved\\Reboxed Music`);
          const { stems: _s, ...plain } = before[1];
          const f2 = `${dir}\\usb\\moved\\stems.rbxd`;
          await window.rb.rbxd.write(f2, { format: 'rbxd', v: 1, created: new Date().toISOString(), file: 'Q:\\old\\stems.rbxd', all: false, playlists: [], histories: [], tagList: [],
            tracks: [{ ...plain, id: 'from-the-other-pc', path: 'Q:\\old\\Reboxed Music\\' + there.split('\\').pop(), fileSize: 1 }], stems: { 'from-the-other-pc': { dir: `${root}\\${stem}`, quality: 'hq' } } });
          if (lib.get(other.id)?.stems) await app.deleteStems([other.id], { ask: false }); // its own, beside it, would come first
          const r2 = await openRbxdImport(app, { file: f2, auto: {} });
          const t2 = lib.get('from-the-other-pc');
          const where = t2 && await window.rb.stems.meta(t2.id, t2.path);
          step('Reboxed import: music moved with the file is found, stems are used where they are', r2?.added === 1 && t2?.path === there && t2.stems === 'hq' && where?.dir === `${root}\\${stem}`,
            `${t2?.path} · stems ${where?.dir}`);
          lib.removeTracks(['from-the-other-pc']);
        }
        lib.deleteNode(send.id); lib.playlists = JSON.parse(lists).filter((n) => n.id !== send.id); lib.emit('playlists');

        // Rekordbox import: the library of this computer read (from a copy), the import window shown, then cancelled
        if ((await window.rb.djlib.status()).found) {
          const n = lib.tracks.size; const done = app.importDjLibrary();
          for (let i = 0; i < 600 && !document.querySelector('.rbi-stats') && !document.querySelector('.rbi-error'); i++) await wait(50);
          const shown = document.querySelector('.rbi-stats')?.textContent ?? '';
          const cancel = document.querySelector('.rbi-dialog .dialog-buttons button'); cancel?.click();
          step('Rekordbox import: the library of this computer is read without an XML, nothing changes before Import', /\d/.test(shown) && await done === null && lib.tracks.size === n, shown);
        }

        // The menus of the collection bar, and the Analyze button beside the status
        const bar = app.browser.el.querySelector('.tree-tools');
        const open = async (name) => { bar.querySelector(`[data-tool="${name}"]`).click(); for (let i = 0; i < 80 && !document.querySelector('.menu.root'); i++) await wait(25); return [...document.querySelectorAll('.menu.root > li:not(.sep)')]; };
        const io = (await open('transfer')).map((li) => ({ text: li.textContent, hint: li.title, logo: !!li.querySelector('img, svg') }));
        document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
        document.querySelector('.menu.root')?.remove();
        lib.update(other.id, { path: `${other.path}.gone` }, { silent: true });
        const col = (await open('manage')).map((li) => ({ text: li.textContent, hint: li.title, off: li.classList.contains('disabled') }));
        document.querySelector('.menu.root')?.remove();
        lib.update(other.id, { path: other.path }); await app.checkMissing();
        const col2 = (await open('manage')).map((li) => li.classList.contains('disabled'));
        document.querySelector('.menu.root')?.remove();
        lib.update(other.id, { analyzed: false });
        const on = !app.browser.analyzeBtn.disabled && app.browser.analyzeBtn.nextElementSibling === app.browser.stemsBtn && app.browser.genresBtn === app.browser.stemsBtn.nextElementSibling;
        lib.update(other.id, { analyzed: true });
        step('collection bar: Import/Export and Collection menus with logos and explanations, Analyze button',
          io.length === 7 && io.every((x) => x.hint && x.logo) && col.length === 5 && col.every((x) => x.hint) && !col[3].off && col2[3] === lib.all().every((t) => !t.missing) && on,
          `${io.map((x) => x.text).join(', ')} · ${col.map((x) => x.text).join(', ')} · missing greyed ${col2[3]} · analyze ${on}`);
      }

      // Beatgrid buttons pinned on the deck bar (Set downbeat by default), the beatgrid menu's list,
      // and the load-while-playing switch of the deck menu.
      {
        const bar = app.gridQuickBars[0];
        const firstIcon = bar.querySelector('.gq-btn')?.dataset.id;
        app.setGridQuick(['downbeat', 'double', 'half']);
        const pinned = [...bar.querySelectorAll('.gq-btn')].map((b) => b.dataset.id).join();
        const placed = bar.previousElementSibling === app.deckViews[0].keySyncBtn && bar.nextElementSibling?.classList.contains('grid-bpm') && bar.nextElementSibling.nextElementSibling?.title === 'Beatgrid';
        const g0 = d1.grid ? { ...d1.grid } : null;
        bar.querySelector('[data-id="double"]').click(); await wait(50);
        const doubled = g0 && Math.abs(d1.grid.bpm - g0.bpm * 2) < 0.01;
        bar.querySelector('[data-id="half"]').click(); await wait(50);
        app.setGridQuick(['downbeat']);
        const before = !!lib.settings.loadOnPlaying;
        app.toggleLoadOnPlaying(); const flipped = lib.settings.loadOnPlaying === !before;
        app.toggleLoadOnPlaying();
        step('beatgrid buttons on the deck bar (icons) and the load-while-playing switch',
          firstIcon === 'downbeat' && pinned === 'downbeat,double,half' && placed && doubled && flipped && lib.settings.loadOnPlaying === before,
          `default ${firstIcon} · pinned ${pinned} · between KEY SYNC and the beatgrid menu ${placed} · ×2 ${g0?.bpm} → ${doubled} · load while playing ${before} → ${flipped}`);
      }

      lib.setSetting('setupDone', false);
      const setup = openSetup(app); await wait(250);
      const sd = () => document.querySelector('.setup-dialog');
      const first = sd()?.querySelector('h2')?.textContent;
      const railSteps = [...sd().querySelectorAll('.setup-step b')].map((x) => x.textContent).join();
      const welcomeCards = sd().querySelectorAll('.setup-card').length;
      // every button is a real button: no "null" (an empty slot shown as text)
      const firstButtons = [...sd().querySelector('.dialog-buttons').childNodes].map((n) => (n.nodeType === 3 ? `text:${n.textContent}` : n.textContent)).filter((x) => x).join('|');
      sd().querySelector('.dialog-buttons button.primary').click(); await wait(300);
      const switchTitle = sd()?.querySelector('h2')?.textContent;
      const switchTools = sd()?.querySelectorAll('.setup-tool').length;
      await window.rb.smokeShot('setup-switch');
      sd().querySelector('.dialog-buttons button.primary').click(); await wait(300);
      const second = sd()?.querySelector('h2')?.textContent;
      const hasQuality = !!sd()?.querySelector('select');
      const count = sd()?.querySelector('.setup-count')?.textContent;
      sd().querySelector('.dialog-buttons button.primary').click();
      for (let k = 0; k < 60 && sd()?.querySelectorAll('.acct-card').length < 3; k++) await wait(50);
      const third = sd()?.querySelector('h2')?.textContent;
      const acctCards = sd()?.querySelectorAll('.acct-card').length;
      await window.rb.smokeShot('setup-accounts');
      [...sd().querySelectorAll('.setup-step')].at(-1).click();
      for (let k = 0; k < 160 && !sd()?.querySelector('.setup-sum'); k++) await wait(50);
      const summary = [...sd().querySelectorAll('.setup-sum b')].map((x) => x.textContent).join();
      await window.rb.smokeShot('setup-done');
      sd().closest('.overlay').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      await setup;
      step('setup assistant: step list, moving over from another DJ software (6 tools), accounts step with the 3 cards, summary, no "null" button, skippable',
        first === 'Welcome to Reboxed' && railSteps === 'Welcome,Your old DJ software,Your music,Your accounts,Stems,Downloads,Ready' && welcomeCards === 5
          && switchTitle === 'Coming from another DJ software' && switchTools === 6
          && firstButtons === "Skip the setup|Let's go" && second === 'Your music' && hasQuality && count === 'Step 2 of 5'
          && third === 'Link your accounts' && acctCards === 3 && summary === 'Your music,Spotify,Discogs,Gemini,Stems,Downloads'
          && lib.settings.setupDone && !sd(),
        `${first} [${railSteps}] buttons ${firstButtons} · ${switchTitle}: ${switchTools} tools · ${second} (${count}, quality ${hasQuality}) · ${third}: ${acctCards} cards · summary ${summary} · done ${lib.settings.setupDone}`);

      let copyErr = '';
      try { await app.engine.setMasterCopyDevice('default'); await app.engine.setMasterCopyDevice(''); } catch (err) { copyErr = err.message; }
      step('master also on the computer (second output)', !copyErr && !!app.engine.copyEl, copyErr || 'default device, then off');

      // Duplicate finder on real audio: a song, its copy at another level, its radio edit (starts
      // 16 s later) and a "VIP Remix" with the same name but other music.
      {
        const sr = ctx.sampleRate;
        const song = (seed, seconds, from = 0, gain = 1) => {
          const buf = syntheticTrack(ctx, 124, seconds);
          const sect = (k) => { const x = Math.sin((k + 1) * 12.9898 * seed) * 43758.5453; return 0.12 + 0.88 * (x - Math.floor(x)); };
          return [0, 1].map((c) => buf.getChannelData(c).map((v, i) => v * 0.7 * gain * sect(Math.floor((i / sr + from) / 4))));
        };
        const ddir = `${dir}\\dups`;
        const files = [['Dup Song', song(1, 96)], ['Dup Song (1)', song(1, 96, 0, 0.55)], ['Dup Song (Radio Edit)', song(1, 72, 16)], ['Dup Song (VIP Remix)', song(2, 96)]];
        for (const [name, pcm] of files) await window.rb.writeFile(`${ddir}\\${name}.wav`, encodeWav(pcm, sr));
        await app.importPaths([ddir]);
        while (app.analyzing || app.queue.length) await wait(100);
        const dupTracks = files.map(([name]) => lib.all().find((t) => t.path.endsWith(`\\${name}.wav`)));
        const pl = lib.createNode('playlist', 'Dup set');
        lib.addToPlaylist(pl.id, [dupTracks[1].id, dupTracks[3].id, dupTracks[1].id]);
        const { findDuplicates, openDuplicates } = await import('./ui/duplicates.js');
        const res = await findDuplicates(app, dupTracks);
        const g = res.groups[0];
        const kinds = g ? g.pairs.map((p) => `${p.a.title}↔${p.b.title}: ${p.verdict.kind} ${p.verdict.score} (sound ${p.audio?.score}, lag ${p.audio?.lag})`) : [];
        const groupIds = new Set(g?.tracks.map((t) => t.id));
        const remixApart = !groupIds.has(dupTracks[3].id) && res.versions.some((p) => [p.a.id, p.b.id].includes(dupTracks[3].id));
        step('duplicates: same recording at another level and the radio edit found by ear; the remix with the same name is not',
          res.groups.length === 1 && groupIds.size === 3 && [0, 1, 2].every((i) => groupIds.has(dupTracks[i].id)) && remixApart
            && g.pairs.some((p) => p.verdict.kind === 'same') && g.pairs.some((p) => p.verdict.kind === 'edit'),
          `${kinds.join(' | ')} · remix apart ${remixApart} (sound ${res.versions.map((p) => p.audio?.score).join(', ')})`);
        // 1.27: a download checked by ear against the collection: its twins go to "Suspected duplicates"
        {
          await app.downloads.checkByEar(dupTracks[1].id);
          const susp = lib.playlists.find((n) => n.src === 'dup-suspects');
          const ids = susp?.trackIds ?? [];
          step('after a download: checked by ear, its twins go to "Suspected duplicates", the remix does not',
            !!susp && susp.name === 'Suspected duplicates' && ids.includes(dupTracks[1].id) && ids.includes(dupTracks[0].id) && !ids.includes(dupTracks[3].id),
            `${susp?.name}: ${ids.map((id) => lib.get(id)?.title).join(', ')} · ${(app.downloads.earLog ?? []).join(' | ')}`);
          if (susp) lib.deleteNode(susp.id);
        }
        // The window, then a merge: the kept file replaces the others everywhere.
        const shown = openDuplicates(app, pl.id);
        for (let i = 0; i < 100 && !document.querySelector('.dup-group'); i++) await wait(50);
        const repeats = /more than once/.test(document.querySelector('.dup')?.textContent ?? '');
        const groupsShown = document.querySelectorAll('.dup-group').length;
        document.querySelector('.dup-dialog .dialog-buttons button').click();
        await shown;
        const before = lib.tracks.size;
        lib.mergeDuplicates(dupTracks[0].id, [dupTracks[1].id, dupTracks[2].id]);
        const plIds = lib.findNode(pl.id).node.trackIds;
        step('duplicates window and merge: the kept version replaces the others in the playlists',
          repeats && groupsShown >= 1 && lib.tracks.size === before - 2 && plIds.join() === [dupTracks[0].id, dupTracks[3].id].join(),
          `repeats shown ${repeats} · ${groupsShown} box(es) · tracks ${before} → ${lib.tracks.size} · playlist ${plIds.map((id) => lib.get(id)?.title).join(', ')}`);
        // 1.30: field by field: the kept file gets exactly what is ticked from each version
        {
          await app.importPaths([ddir]);  // the merged copies come back (their files are still there)
          while (app.analyzing || app.queue.length) await wait(100);
          // (updates give new objects: keep the fresh ones)
          const a = lib.update(dupTracks[0].id, { rating: 1, genre: '' });
          const b = lib.update(lib.all().find((t) => t.path.endsWith('\\Dup Song (1).wav')).id, { rating: 4, genre: 'Tech House', title: 'Dup Song (Club)' });
          const fp = lib.createNode('playlist', 'Field pick');
          lib.addToPlaylist(fp.id, [a.id, b.id]);
          try { localStorage.setItem('reboxed.dupFieldMode', '1'); } catch { /* private storage */ }
          const win = openDuplicates(app, fp.id);
          for (let k = 0; k < 200 && !document.querySelector('.dup-grid'); k++) await wait(50);
          const grid = document.querySelector('.dup-grid');
          const heads = grid ? grid.querySelectorAll('.dup-gh:not(.dup-gcorner)').length : 0;
          // the versions side by side (same top, one to the right of the other)
          const boxes = grid ? [...grid.querySelectorAll('.dup-gh:not(.dup-gcorner)')].map((x) => x.getBoundingClientRect()) : [];
          const sideBySide = boxes.length === 2 && Math.abs(boxes[0].top - boxes[1].top) < 2 && boxes[1].left > boxes[0].right - 1;
          const rowLabels = grid ? [...grid.querySelectorAll('.dup-gl')].map((x) => x.firstChild.textContent) : [];
          // keep a's file; take b's title (ticked by hand), its genre and rating (a has none / less)
          // columns follow the group's order: find a's and b's by their titles
          const colOf = (t) => [...document.querySelectorAll('.dup-grid .dup-gh:not(.dup-gcorner) .dup-title')].findIndex((x) => x.textContent === t.title);
          const [ca, cb] = [colOf(a), colOf(b)];
          if (!document.querySelectorAll('.dup-grid .dup-gh:not(.dup-gcorner)')[ca]?.classList.contains('kept')) document.querySelectorAll('.dup-grid .dup-keepfile input')[ca].click();
          await wait(50);
          const cellOf = (label, col) => {
            const labels = [...document.querySelectorAll('.dup-grid .dup-gl')];
            const at = labels.findIndex((x) => x.firstChild.textContent === label);
            return [...document.querySelectorAll('.dup-grid .dup-cell')][at * 2 + col];
          };
          cellOf('Title', cb).querySelector('input').click();
          cellOf('Rating', cb).querySelector('input').click();
          await wait(50);
          const mode = document.querySelector('.dup-mode input')?.checked;
          await window.rb.smokeShot('dup-fields');
          [...document.querySelectorAll('.dup-picker button')].find((x) => /Merge with these choices/.test(x.textContent)).click();
          await wait(150);
          document.querySelector('.dup-dialog .dialog-buttons button').click();
          await win;
          const kept = lib.get(a.id);
          step('duplicates, field by field: a grid of the versions, ticks chosen per information, the kept file gets them',
            heads === 2 && sideBySide && rowLabels.includes('Title') && rowLabels.includes('Rating') && rowLabels.includes('Genre') && mode
              && kept?.title === 'Dup Song (Club)' && kept.rating === 4 && kept.genre === 'Tech House' && kept.path.endsWith('\\Dup Song.wav') && !lib.get(b.id),
            `columns ${heads} (side by side ${sideBySide}) · rows ${rowLabels.join(', ')} · mode ${mode} · kept "${kept?.title}" ★${kept?.rating} ${kept?.genre} · file ${kept?.path.split('\\').pop()} · other gone ${!lib.get(b.id)}`);
          try { localStorage.removeItem('reboxed.dupFieldMode'); } catch { /* private storage */ }
          lib.deleteNode(fp.id);
          const back = lib.all().find((t) => t.path.endsWith('\\Dup Song (Radio Edit).wav'));
          if (back) lib.removeTracks([back.id]);
        }
        lib.removeTracks([dupTracks[0].id, dupTracks[3].id]); lib.deleteNode(pl.id);
      }

      // NVIDIA engine (when one is installed here, or REBOXED_NVIDIA_DIR points at one): its speed,
      // then a real separation through the normal path, in its own process.
      let nv = await window.rb.nvidia.status();
      // REBOXED_NVIDIA_INSTALL=1 (with REBOXED_NVIDIA_DIR on an empty folder): the real install, ~1.3 GB.
      if (!nv.installed && nv.support?.ok && (await window.rb.smokeEnv?.('REBOXED_NVIDIA_INSTALL')) === '1') {
        const t0 = performance.now();
        nv = await window.rb.nvidia.install();
        step('NVIDIA engine: real install (download, checksums, setup)', nv.installed, `${((performance.now() - t0) / 1000).toFixed(0)} s → ${nv.dir}`);
      }
      if (nv.installed) {
        const b = await window.rb.stems.bench('hq', 'cuda', 4);
        const before = lib.settings.stemsProvider;
        lib.setSetting('stemsProvider', 'cuda');
        const t = kicks.find((x) => !x.stems) ?? kicks[1];
        const t0 = performance.now();
        const meta = await app.separateStems(t.id, { quality: 'hq', urgent: true });
        lib.setSetting('stemsProvider', before);
        // The speed is reported, not required: other programs may be using the card meanwhile.
        step('NVIDIA engine (CUDA): speed and a real HQ separation', typeof b.speed === 'number' && b.speed > 0 && meta?.ep === 'cuda' && meta.stems.length === 4,
          `${nv.gpu?.name} · HQ ${b.speed?.toFixed?.(1) ?? JSON.stringify(b)}× real time · ${t.title} separated on ${meta?.ep} in ${((performance.now() - t0) / 1000).toFixed(1)} s`);
      } else report.steps.push({ name: `NVIDIA engine: not installed here (${nv.gpu?.name ?? 'no NVIDIA card'}${nv.support?.ok ? '' : ` · ${nv.support?.reason}`})`, ok: true, info: '' });

      // Small computers: the window's process runs above normal priority; low memory mode plays.
      {
        const prio = await window.rb.smokePriority();
        lib.setSetting('lowMemory', 'on');
        app.applySettingsToEngine();
        await app.loadTrack(0, kicks[0].id);
        const on = app.engine.compactPcm;
        d1.play();
        let peak = 0;
        for (let i = 0; i < 12; i++) { await wait(80); peak = Math.max(peak, app.engine.levels().channels[0]); }
        const moved = d1.position();
        d1.pause();
        lib.setSetting('lowMemory', 'auto');
        app.applySettingsToEngine();
        await app.loadTrack(0, kicks[0].id);
        step('small computers: priority above normal, a deck plays in low memory mode', (prio < 0 || quiet) && on && peak > 0.05 && moved > 0.5 && app.engine.compactPcm === lowMemoryWanted('auto', app.ramGB),
          `priority ${prio} · level ${peak.toFixed(3)} at ${moved.toFixed(2)} s · ${Math.round(app.ramGB)} GB: automatic ${app.engine.compactPcm}`);
      }

      // Active loop: yellow edges and dimmed surroundings on the big waveform, marks on the deck.
      {
        await app.loadTrack(0, kicks[0].id);
        await wait(300);
        const pos = d1.position();
        d1.setLoop({ start: Math.max(0, pos - 0.4), end: pos + 0.4, beats: 2 });
        await wait(200);
        const c = app.waveCanvases[0];
        const spp = (app.zoom * (d1.rate || 1)) / c.width;
        const xEdge = Math.round(c.width / 2 + (d1.loop.end - d1.position()) / spp);
        const px = c.getContext('2d').getImageData(xEdge, Math.round(c.height * 0.6), 1, 1).data;
        const yellow = px[0] > 200 && px[1] > 170 && px[2] < 90;
        const marks = app.waveRows[0].classList.contains('looping') && app.deckViews[0].el.classList.contains('looping') && app.deckViews[0].loopBtn.classList.contains('on');
        await window.rb.smokeShot('loop');
        d1.exitLoop();
        for (let k = 0; k < 40 && app.waveRows[0].classList.contains('looping'); k++) await wait(50);
        const left = !app.waveRows[0].classList.contains('looping') && d1.lastLoop?.beats === 2;
        step('an active loop stands out: yellow edge on the waveform, marks on the deck and its row', yellow && marks && left, `edge pixel rgb(${[...px].slice(0, 3)}) at x=${xEdge} · marks ${marks} · after exit ${left}`);
      }

      // Constant tempo setting: a variable grid from an earlier analysis becomes constant at load.
      {
        const t0 = kicks[1];
        const period = 60 / 128;
        const beats = Array.from({ length: 40 }, (_, i) => Math.round((0.2 + i * period + (i % 2 ? 0.003 : -0.003)) * 1000) / 1000);
        const was = { beatgrid: t0.beatgrid, bpm: t0.bpm, source: t0.source };
        const prevMode = lib.settings.analysisMode;
        lib.setSetting('analysisMode', 'normal');
        lib.update(t0.id, { beatgrid: { bpm: 128, firstBeat: beats[0], beat: 1, beats }, dynamicGrid: true });
        await app.loadTrack(1, t0.id);
        const kept = !!d2.bg?.dynamic;
        const shown = Array.from({ length: 12 }, (_, i) => d2.bg.smoothBpmAt(i * 1.5));
        const moving = Math.max(...shown) - Math.min(...shown);
        lib.update(t0.id, { dynamicGrid: false });
        await app.loadTrack(1, t0.id);
        const flat = !d2.bg?.dynamic && Math.abs(d2.originalBpm - 128) < 0.05 && !lib.get(t0.id).beatgrid.beats;
        step('constant tempo: a variable grid becomes constant at load, unless asked as dynamic; the shown BPM is steady',
          kept && flat && moving < 0.15, `dynamic on purpose kept ${kept} (shown BPM moves ${moving.toFixed(3)}) · flattened ${flat} → ${d2.originalBpm.toFixed(2)} BPM`);
        lib.update(t0.id, was);
        lib.setSetting('analysisMode', prevMode);
      }

      // A finished download that cannot join the library is said, not silently marked as done.
      {
        const dc = app.downloads;
        const item = { id: 'smoke-lost', title: 'Lost track', url: 'https://www.youtube.com/watch?v=smoke-lost' };
        dc.jobs.set(item.id, { item, state: 'done', pct: 100 });
        await dc.finished(item, `${dir}\\does-not-exist.mp3`);
        const job = dc.jobs.get(item.id);
        step('download: a file that cannot be added shows an error and is not marked as done', job.state === 'error' && !dc.isDone(item.id) && /cannot read/.test(job.error), `${job.state} · ${job.error}`);
        // Recovery of a download recorded under a garbled path.
        const real = `${await dc.folder()}\\Beyoncé - Déjà Vu.wav`;
        const buf = syntheticTrack(ctx, 124, 4);
        await window.rb.writeFile(real, encodeWav([0, 1].map((c) => buf.getChannelData(c).map((x) => x * 0.7)), buf.sampleRate));
        dc.save({ done: { ...dc.cfg.done, 'smoke-garbled': `${await dc.folder()}\\Beyonc� - D�j� Vu.wav` } });
        const recovered = await dc.recoverLost();
        const fixedPath = dc.cfg.done['smoke-garbled'];
        const rid = lib.idForPath(fixedPath);
        step('download: a track lost by the old garbled path is recovered at start', recovered === 1 && !!rid && /Beyoncé - Déjà Vu\.wav$/.test(fixedPath), `${recovered} recovered · in library ${!!rid} · ${fixedPath}`);
        if (rid) lib.removeTracks([rid]);
        const { 'smoke-garbled': _g, ...restDone } = dc.cfg.done;
        dc.save({ done: restDone });
        dc.jobs.delete(item.id);
      }

      // Jog wheels stay round when the height is short (zoomed interface, small screen).
      const jogShape = () => [...document.querySelectorAll('.jog-canvas')].filter((c) => c.offsetParent).map((c) => [c.clientWidth, c.clientHeight]);
      // A short screen (or Windows scaling at 125-150 %) leaves the platter column less height than
      // width: forced here with a short column, in 2 and 4 decks.
      const decksBefore = lib.settings.deckCount;
      const short = []; const normal = [];
      for (const n of [2, 4]) {
        lib.setSetting('deckCount', n); app.applyLayout(); await wait(200);
        const cols = [...document.querySelectorAll('.deck-transport')].filter((c) => c.offsetParent);
        cols.forEach((c) => { c.style.height = n === 2 ? '160px' : '120px'; c.parentElement.style.alignItems = 'start'; });
        // the platter is resized on the next frames: waited for (a slow machine draws few frames)
        const settle = async () => { await wait(300); for (let k = 0; k < 30 && !jogShape().every(([w, hh]) => Math.abs(w - hh) <= 1); k++) await wait(100); };
        await settle();
        short.push(...jogShape());
        cols.forEach((c) => { c.style.height = ''; c.parentElement.style.alignItems = ''; });
        await settle();
        normal.push(...jogShape());
      }
      lib.setSetting('deckCount', decksBefore); app.applyLayout();
      step('jog wheels stay round (short screen and normal)', [...short, ...normal].length > 0 && [...short, ...normal].every(([w, hh]) => Math.abs(w - hh) <= 1),
        `short: ${short.map((x) => x.join('×')).join(' ')} · normal: ${normal.map((x) => x.join('×')).join(' ')}`);

      // Spotify playlist → YouTube (offline: a canned search), shown in the download window.
      const dc = app.downloads;
      dc.sp = { url: 'https://open.spotify.com/playlist/x', name: 'Smoke list', src: 'spotify:x', via: 'embed', tracks: [
        { title: 'Obsidian', artist: 'Kevin de Vries, Juan Elvadin', duration: 203, status: 'waiting', match: null },
        { title: 'Nowhere', artist: 'Nobody', duration: 100, status: 'waiting', match: null }] };
      await dc.findSpotifyOnYoutube({ download: false, search: async (q) => (/Obsidian/.test(q) ? [{ id: 'yt1', url: 'https://www.youtube.com/watch?v=yt1', title: 'Obsidian', channel: 'Kevin de Vries - Topic', duration: 203 }] : []) });
      dc.open('spotify'); await wait(150);
      const spRows = [...document.querySelectorAll('.dlc-sprow')].map((r) => r.querySelector('.dlc-match').textContent);
      document.querySelector('.dlc-x').click();
      step('Spotify playlist: each track found on YouTube (or not), listed in the download window',
        dc.sp.tracks[0].match?.id === 'yt1' && dc.sp.tracks[1].status === 'none' && spRows.length === 2 && /Obsidian/.test(spRows[0]) && /Not found/.test(spRows[1]),
        spRows.join(' | '));
      {
        // downloaded lists: a playlist in the folder of their source; YouTube lists make none
        const lib = app.library;
        const tid = [...lib.tracks.keys()][0];
        dc.addToNamed(tid, { name: 'Smoke SC list', src: 'soundcloud:smoke' });
        dc.addToNamed(tid, { name: 'Smoke SP list', src: 'spotify:smoke-folder' });
        const where = (src) => { const all = []; const walk = (ns, parent) => ns.forEach((n) => { if (n.src === src) all.push(parent?.name ?? '(top)'); if (n.type === 'folder') walk(n.children, n); }); walk(lib.playlists, null); return all.join(); };
        const sc = where('soundcloud:smoke'); const spf = where('spotify:smoke-folder');
        const inColl = !!lib.get(tid);
        for (const src of ['soundcloud:smoke', 'spotify:smoke-folder']) { const walk = (ns) => ns.forEach((n) => { if (n.src === src) lib.deleteNode(n.id); else if (n.type === 'folder') walk(n.children); }); walk(lib.playlists); }
        step('downloaded lists go into a SoundCloud / Spotify / Deezer folder, the tracks stay in the collection', sc === 'SoundCloud' && spf === 'Spotify' && inColl,
          `soundcloud list in ${sc} · spotify list in ${spf} · track in the collection ${inColl}`);
      }
      dc.sp = null;
      if (await window.rb.smokeDlTest()) {
        const r = await window.rb.spotify.playlist('https://open.spotify.com/album/4m2880jivSbbyEGAKfITCa');
        step('Spotify album read without an account', r.tracks.length > 5 && !!r.tracks[0].artist, `${r.name} · ${r.tracks.length} tracks via ${r.via}`);
      }

      const settingsOpen = app.openSettings('general');
      for (let i = 0; i < 60 && !document.querySelector('.settings-content .form-grid'); i++) await wait(50);
      const grid = document.querySelector('.settings-content .form-grid');
      const cells = [...grid.children];
      const uneven = cells.filter((c, i) => i % 2 === 0 && cells[i + 1] && Math.abs(c.getBoundingClientRect().height - cells[i + 1].getBoundingClientRect().height) > 0.5).length;
      document.querySelector('.settings-close').click(); await settingsOpen;
      step('preferences rows: label and value cells as tall (straight lines)', uneven === 0, `${uneven} uneven row(s) of ${cells.length / 2}`);
    }

    // PADS with a virtual Launchpad X: Programmer mode, pads play, RGB LEDs, instrument, capture.
    {
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      const sent = [];
      const lp = app.midi.attachLaunchpad('virtual-lpx', (b) => sent.push([...b]), 'Launchpad X (virtual)');
      step('a Launchpad starts on the wave visualizer', app.padSurface.mode === 'show' && app.padSurface.idleOverride === 'wave' && app.padSurface.frame(1).side.some((c) => c.join() === '127,127,127'),
        `mode ${app.padSurface.mode} · background ${app.padSurface.idleOverride}`);
      app.setPadsEnabled(true);
      app.togglePads(true);
      const programmer = sent[0]?.join(',') === '240,0,32,41,2,12,14,1,247';
      const rgb = sent.filter((m) => m[6] === 3);
      const panel = !app.padView.el.hidden && app.padView.el.querySelectorAll('.lp-pad').length === 64;
      app.pads.selectKit(0);
      app.padSurface.setMode('sampler');
      lp.receive([0x90, 11, 127]); // bottom-left pad: KICK
      await wait(150);
      const kickPlaying = app.pads.kit.pads[56]?.src.drum === 'kick' && app.pads.isPlaying(56);
      sent.length = 0;
      lp.frame(performance.now(), true);
      const lit = sent.flatMap((m) => { const e = []; for (let k = 7; k + 4 < m.length; k += 5) e.push(m.slice(k, k + 5)); return e; });
      const kickLed = lit.find((e) => e[1] === 11);
      lp.receive([0xb0, 96, 127]); // Note: instrument mode
      lp.receive([0x90, 11, 100]);
      await wait(120);
      const noteOn = app.pads.notes.size === 1;
      const heldBefore = JSON.stringify([...app.padSurface.heldNotes]);
      lp.receive([0x90, 11, 0]);
      await wait(150);
      const noteOff = app.pads.notes.size === 0;
      const noteInfo = `held ${heldBefore} → notes ${JSON.stringify([...app.pads.notes.keys()])} mode ${app.padSurface.mode}/${app.pads.kit.instrument.mode}`;
      // Endless note: held longer than the sub's own sound, it still plays; released, it stops.
      app.pads.kit.instrument.mode = 'sustain';
      lp.receive([0x90, 11, 100]);
      await wait(2200);
      const held = [...app.pads.notes.values()][0];
      const endless = app.pads.notes.size === 1 && held?.src.loop === true && held.src.loopEnd > held.src.loopStart;
      lp.receive([0x90, 11, 0]);
      await wait(150);
      const endlessOff = app.pads.notes.size === 0;
      lp.receive([0xb0, 95, 127]); // Session: back to the pads
      const emptyBefore = app.pads.kit.pads.filter((p) => !p).length;
      const slot = await app.capturePad();
      const captured = slot !== null && !!app.pads.kit.pads[slot]?.src.path && app.pads.kit.pads.filter((p) => !p).length === emptyBefore - 1;
      const saved = app.library.settings.padKits?.kits?.[0]?.pads?.[slot]?.src?.path === app.pads.kit.pads[slot]?.src.path;
      sent.length = 0;
      lp.close();
      const live = sent.at(-1)?.join(',') === '240,0,32,41,2,12,14,0,247';
      if (slot !== null) app.pads.setPad(slot, null);
      app.midi.launchpads.delete('virtual-lpx');
      app.togglePads(false);
      step('pads: Launchpad X in Programmer mode, pads play and light up (RGB SysEx), instrument notes, capture into a pad, back to Live mode',
        programmer && rgb.length > 0 && panel && kickPlaying && kickLed?.[2] > 60 && noteOn && noteOff && endless && endlessOff && captured && saved && live,
        `programmer ${programmer} · ${rgb.length} RGB msg · panel ${panel} · kick ${kickPlaying} led ${kickLed?.slice(2)} · note on/off ${noteOn}/${noteOff} (${noteInfo}) · endless note ${endless}/${endlessOff} · capture → pad ${slot} saved ${saved} · live ${live}`);
    }

    // Security: the window never opens or navigates to another page (a dropped link, window.open…).
    {
      const popup = window.open('https://example.com/');
      const before = location.href;
      try { location.assign('https://example.com/'); } catch { /* refused */ }
      await new Promise((r) => setTimeout(r, 800));
      step('security: no new window, no navigation away from Reboxed, bridge still here',
        popup === null && location.href === before && typeof window.rb?.version === 'function',
        `window.open → ${popup} · still on ${location.href}`);
    }

    if (!d1.hotCue(0)) d1.hotCuePress(0); // automix replaced deck 1's track
    const padA = app.deckViews[0].pads[0];
    step('ui hot cue pad', padA.classList.contains('set'), `${padA.className} cues=${d1.track.cues.length} loop=${!!d1.loop}`);
    step('ui frames', app.frames > 10, `${app.frames} frames`);
    // ---- 1.50: deck 3 / 4 from the controller in the 2-deck view; session kept; computer gauge ----
    {
      lib.setSetting('deckCount', 2); app.applyLayout();
      const w8 = (ms) => new Promise((r) => setTimeout(r, ms));
      const seen = (i) => !!app.deckViews[i].el.isConnected && app.decksEl.contains(app.deckViews[i].el);
      app.showDeckOnSide(2);
      const left3 = app.deckCount === 2 && seen(2) && !seen(0) && seen(1) && app.mixer.stripsEl.querySelector('.strip.ch3') && !app.mixer.stripsEl.querySelector('.strip.ch1');
      app.showDeckOnSide(3);
      const both = seen(2) && seen(3) && app.deckCount === 2;
      await w8(400); await window.rb.smokeShot('decks-3-4');
      app.showDeckOnSide(0); app.showDeckOnSide(1);
      step('DECK 3 / 4 from the controller: the 2-deck view shows it on its side, 4 decks only by hand', left3 && both && seen(0) && seen(1),
        `deck 3 on the left ${!!left3} · 3 and 4 ${both} · back to 1 and 2 ${seen(0) && seen(1)}`);
      // the session: mixer controls, crossfader assigns, decks
      app.mixer.assignBtns[0].B.click();
      app.mixer.controls.get('ch1.hi').apply(0.3);
      app.saveSession();
      const ses = app.ui.get('session');
      const keptMixer = ses?.mixer?.assign?.[0] === 'B' && Math.abs(ses.mixer.v['ch1.hi'] - 0.3) < 1e-3 && !!d1.track && !('track' in (ses.decks?.[0] ?? {})) && typeof ses.decks?.[0]?.tempo === 'number';
      app.mixer.assignBtns[0].thru.click(); app.mixer.controls.get('ch1.hi').apply(0.5);
      app.mixer.restore(ses.mixer);
      const back = app.engine.channels[0].state.assign === 'B' && app.mixer.assignBtns[0].B.classList.contains('on');
      app.mixer.assignBtns[0].thru.click(); app.mixer.controls.get('ch1.hi').apply(0.5);
      // on close: written to disk before the window goes (it used to quit while the file was being written)
      await app.flushForClose();
      // the same, saved change by change: nothing may be missing from the file (a track changed in place would be)
      const inMind = (lib) => JSON.stringify([[...lib.tracks.values()], lib.playlists, lib.histories, lib.tagList]);
      app.library.update(app.library.all()[0].id, { comments: 'saved alone' });
      await app.library.saveNow();
      const file = await window.rb.loadLibrary();
      const sameFile = JSON.stringify([file.tracks, file.playlists, file.histories, file.tagList]) === inMind(app.library);
      step('library: saved change by change, the file is the whole collection', sameFile && file.tracks[0].comments === 'saved alone', `${file.tracks.length} tracks`);
      const onDisk = file?.settings?.ui?.session;
      const keptOnDisk = !!onDisk?.mixer && !onDisk?.decks?.some((x) => x?.track);
      step('Reboxed keeps its state for the next launch: mixer controls, A / THRU / B, deck tempo — but never reloads a track (written before closing)', keptMixer && back && keptOnDisk,
        `saved assign ${ses?.mixer?.assign?.join()} · hi ${ses?.mixer?.v?.['ch1.hi']} · deck 1 track saved ${'track' in (ses?.decks?.[0] ?? {})} · restored ${back} · on disk no track ${keptOnDisk}`);
      const perf = await window.rb.perf();
      const gauge = document.querySelector('.perf-meter');
      step('CPU / GPU / RAM gauge left of the controller', typeof perf.cpu === 'number' && perf.ramMB > 0 && !!gauge && gauge.nextElementSibling === app.midiStatus,
        `cpu ${perf.cpu}% · gpu ${perf.gpu ?? '—'} · ram ${perf.ramMB} MB (${perf.ramSysPct}%)`);

      // live link for Relighted: a program on this computer receives the decks, mixer and controller
      await window.rb.live.enable(true);
      const lt = await window.rb.live.selftest();
      const fr = lt.frame;
      const d0 = fr?.decks?.[0];
      app.liveLink.setListeners(1);
      app.liveLink.event({ name: 'ChannelFader', deck: 0, value01: 0.5, raw: [1, 2, 3] });
      const evFrame = app.liveLink.frame();
      app.liveLink.setListeners(0);
      await window.rb.live.enable(app.relightedEnabled);
      step('live link for Relighted: decks (BPM, beat, stems), mixer and controller events on 127.0.0.1', !!fr && fr.decks.length === 4 && d0?.loaded && d0.bpm > 0 && typeof d0.phase === 'number' && 'crossfader' in fr.mixer && evFrame.events[0]?.value01 === 0.5 && !('raw' in evFrame.events[0]),
        `port ${lt.port ?? lt.error} · deck 1 ${d0?.bpm} BPM beat ${d0?.beat} stems ${d0?.stems ? 'yes' : 'no'} · mixer keys ${Object.keys(fr?.mixer ?? {}).length} · event ${JSON.stringify(evFrame.events[0])}`);
      // RELIGHTED extension: on = button with the link state, off = no button and no live server
      const wasRl = app.relightedEnabled;
      app.setRelightedEnabled(true);
      app.liveLink.setListeners(1); app.refreshRelighted();
      const lit = !app.relightedBtn.hidden && app.relightedBtn.classList.contains('linked');
      app.liveLink.setListeners(0); app.refreshRelighted();
      const waiting = !app.relightedBtn.hidden && !app.relightedBtn.classList.contains('linked');
      app.setRelightedEnabled(false);
      const offHidden = app.relightedBtn.hidden;
      const offPort = await new Promise((res) => { const x = new XMLHttpRequest(); x.open('GET', `http://127.0.0.1:${lt.port ?? 47820}/hello`); x.timeout = 800; x.onload = () => res(x.status); x.onerror = () => res('closed'); x.ontimeout = () => res('closed'); x.send(); });
      const rlExe = await window.rb.relighted.find();
      app.setRelightedEnabled(wasRl);
      step('RELIGHTED extension: top-bar button with the link state (green when linked), off = no button and the live link closed', lit && waiting && offHidden && offPort === 'closed',
        `linked ${lit} · waiting ${waiting} · off hidden ${offHidden} · port when off ${offPort} · Relighted found: ${rlExe ?? 'not installed'}`);    }

      // your own AI agent instead of Gemini: the MCP server (started like Claude Code does) reads the
      // waiting request and answers it; Reboxed gets the answer
      const prevProvider = lib.settings.aiProvider;
      lib.settings.aiProvider = 'agent';
      const asked = app.askAi('Answer JSON only: {"ok": true}', { kind: 'test', title: 'smoke' });
      const who = app.aiName();
      const mt = await window.rb.agent.selftest('{"ok": true}');
      const got = await Promise.race([asked, new Promise((r) => setTimeout(() => r('timeout'), 5000))]).catch((e) => `error ${e.message}`);
      lib.settings.aiProvider = prevProvider;
      const mstate = (() => { try { return JSON.parse(mt.state); } catch { return null; } })();
      step('AI agent instead of Gemini: MCP server lists its tools, reads the decks and answers a waiting request', mt.server === 'reboxed' && mt.tools.length === 11 && mstate?.decks?.length === 4 && mt.requests.includes('Answer JSON only') && got === '{"ok": true}' && who !== 'Gemini',
        `server ${mt.server ?? mt.error} · ${mt.tools?.length} tools · decks ${mstate?.decks?.length} · answered "${got}" · ${mt.answered}`);    await new Promise((r) => setTimeout(r, 1000));
    step('ui hot cue pad (1 s later)', padA.classList.contains('set'), `${padA.className} cues=${JSON.stringify(d1.track.cues)} playing=${d1.playing} bank=${app.deckViews[0].bank} mode=${app.deckViews[0].padMode}`);
    report.ok = !report.softFailed; // a soft timing failure still makes the run not ok
    // Back to the default 2-deck layout for the --shot screenshot.
    lib.setSetting('deckCount', 2); app.applyLayout();
    app.browser.select('collection');
    await new Promise((r) => setTimeout(r, 600));
  } catch (err) {
    report.error = String(err?.stack ?? err);
  }
  window.rb.smokeReady(report);
}

const app = new App();
window.rbApp = app;
app.init().then(() => {
  // the intro fades once the interface has been laid out and painted (the fade then stays smooth)
  requestAnimationFrame(() => requestAnimationFrame(() => app.introReady?.()));
  if (new URLSearchParams(location.search).has('smoke')) smoke(app);
  if (new URLSearchParams(location.search).has('shots')) import('./demo-shots.js').then((m) => m.runShots(app));
}).catch((err) => {
  console.error(err);
  document.body.textContent = `Startup failed: ${err.message}`;
  if (new URLSearchParams(location.search).has('smoke')) window.rb.smokeReady({ ok: false, error: String(err?.stack ?? err) });
});
