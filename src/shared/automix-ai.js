// AI Automix: Gemini plans the set (order, where each track leaves and the next one enters, how long
// the blend lasts and which technique it uses); the Automix plays that plan on decks 1 and 2.
// Gemini is given what a DJ reads on the screen: BPM, key, energy, the beat grid (where bars start),
// the phrases (intro, verse, chorus, outro… with their bars) and the cues already set. Reboxed
// proposes exit and entry points that start on a bar at a phrase or cue, Gemini picks among them.
// Never the audio, never the file path.

import { toBeatgrid } from './beatgrid.js';

/** Transition techniques the Automix can play. */
export const STYLES = {
  fade: 'smooth crossfader blend (both tracks together for the whole length)',
  bass_swap: 'blend where the incoming track has no bass until halfway, then the basses change hands on a downbeat (the classic house/techno blend)',
  filter: 'the outgoing track is filtered out (high-pass sweep) while the incoming one opens from a low-pass',
  cut: 'instant switch on the downbeat (for drops, breaks, or tracks that do not blend)',
};
const BEATS = [4, 8, 16, 32, 64];
const r1 = (x) => Math.round(x * 10) / 10;

/** The first downbeat at or after t. */
function downbeatAfter(g, t) {
  const b = g.floorBar(t);
  return b < t - 0.01 ? g.timeOf(Math.round(g.indexAt(b)) + 4) : b;
}
/** The downbeat nearest to t. */
export function snapBar(g, t) {
  if (!g) return t;
  const a = g.floorBar(t); const b = g.timeOf(Math.round(g.indexAt(a)) + 4);
  return t - a <= b - t ? a : b;
}
/** Bar number (1 = first bar of the track) at t. */
function barAt(g, t) {
  const first = downbeatAfter(g, 0);
  return Math.round((g.indexAt(t) - g.indexAt(first)) / 4) + 1;
}

/**
 * Exit points (in the last part of the track) and entry points (in its first part) on bars:
 * phrase starts, cues, and blocks of 16 / 32 beats before the end. Each is {id, at, bar, what}.
 */
export function mixPoints(t, phrases = []) {
  const g = toBeatgrid(t.beatgrid);
  const dur = t.duration ?? 0;
  const out = []; const inn = [];
  const add = (list, prefix, at, what, max) => {
    if (!(at >= 0) || at > dur) return;
    const s = g ? snapBar(g, at) : at;
    if (list.some((p) => Math.abs(p.at - s) < (g ? g.period * 3 : 2))) return;
    if (list.length < max) list.push({ at: Math.round(s * 1000) / 1000, what, ...(g ? { bar: barAt(g, s) } : {}) });
  };
  const cues = (t.cues ?? []).filter((c) => ['hot', 'memory', 'mixin', 'mixout'].includes(c.kind));
  const cueName = (c) => (c.kind === 'hot' ? `hot cue ${String.fromCharCode(65 + c.slot)}` : c.kind === 'memory' ? 'memory cue' : `${c.kind} cue`) + (c.name ? ` "${c.name}"` : '');
  // exits: the DJ's own mix-out cue first, then the outro and the phrases of the last part
  for (const c of cues.filter((c) => c.kind === 'mixout')) add(out, 'o', c.start, cueName(c), 7);
  for (const p of phrases.filter((p) => p.start >= dur * 0.45).reverse()) add(out, 'o', p.start, `${p.label} starts (${p.bars} bars)`, 7);
  for (const c of cues.filter((c) => c.kind !== 'mixout' && c.start >= dur * 0.45)) add(out, 'o', c.start, cueName(c), 7);
  if (g) for (const beats of [32, 64]) add(out, 'o', g.floorBar(dur - beats * g.period), `${beats} beats before the end`, 7);
  // entries: the start, the mix-in cue, the intro phrases and cues of the first part
  for (const c of cues.filter((c) => c.kind === 'mixin')) add(inn, 'i', c.start, cueName(c), 6);
  add(inn, 'i', g ? downbeatAfter(g, 0) : 0, 'first bar', 6);
  for (const p of phrases.filter((p) => p.start > 0 && p.start <= dur * 0.4)) add(inn, 'i', p.start, `${p.label} starts (${p.bars} bars)`, 6);
  for (const c of cues.filter((c) => c.kind !== 'mixin' && c.start <= dur * 0.4)) add(inn, 'i', c.start, cueName(c), 6);
  out.sort((a, b) => a.at - b.at); inn.sort((a, b) => a.at - b.at);
  out.forEach((p, k) => { p.id = `o${k + 1}`; }); inn.forEach((p, k) => { p.id = `i${k + 1}`; });
  return { out, in: inn };
}

/** What is sent for a track. analysis: {phrases} from the track's analysis, when there is one. */
export function trackSummary(t, i, analysis = {}) {
  const g = toBeatgrid(t.beatgrid);
  const phrases = analysis.phrases ?? [];
  const pts = mixPoints(t, phrases);
  const s = {
    i, title: t.title ?? '', artist: t.artist ?? '', genre: t.genre ?? '', bpm: t.bpm ? r1(t.bpm) : null,
    key: t.key ?? '', seconds: Math.round(t.duration ?? 0),
  };
  if (Array.isArray(t.features) && t.features.length > 13) s.energy = Math.round(t.features[13] * 100) / 100;
  if (g) s.grid = { firstBar: r1(downbeatAfter(g, 0)), barSeconds: Math.round(g.period * 4 * 1000) / 1000, ...(g.dynamic ? { tempo: 'variable' } : {}) };
  if (phrases.length) s.structure = phrases.slice(0, 28).map((p) => `${p.label}@${r1(p.start)}s${g ? `/bar ${barAt(g, p.start)}` : ''} ${p.bars} bars`);
  const cues = (t.cues ?? []).filter((c) => ['hot', 'memory', 'mixin', 'mixout'].includes(c.kind)).slice(0, 12);
  if (cues.length) s.cues = cues.map((c) => `${c.kind === 'hot' ? String.fromCharCode(65 + c.slot) : c.kind}${c.name ? ` "${c.name}"` : ''}@${r1(c.start)}s${g ? `/bar ${barAt(g, c.start)}` : ''}`);
  s.exits = pts.out.map((p) => `${p.id}: ${r1(p.at)}s${p.bar ? ` bar ${p.bar}` : ''}, ${p.what}`);
  s.entries = pts.in.map((p) => `${p.id}: ${r1(p.at)}s${p.bar ? ` bar ${p.bar}` : ''}, ${p.what}`);
  return s;
}

/** The request. analyses[i]: {phrases} of tracks[i]. keepOrder: play them in the list order. */
export function automixPrompt(tracks, { keepOrder = false, analyses = [] } = {}) {
  return [
    'You are an experienced club DJ. Plan a continuous mix of these tracks on two decks. Tempos are matched automatically and the incoming track starts exactly on a bar, in phase with the outgoing one.',
    keepOrder ? 'Keep the order of the list.' : 'Choose the order for a good flow: harmonic keys (same or neighbouring Camelot numbers, or the same number A/B), tempo steps of a few BPM, energy that builds then breathes (energy 0..1 is given).',
    'Every track lists its beat grid, its structure (phrases with their bars), its cues, and the exit points ("exits", ids o1, o2…) and entry points ("entries", ids i1, i2…) Reboxed found on bars.',
    'For every transition:',
    '- out: the exit id of the outgoing track. Blend on phrase boundaries: start in the outro (or the last phrase before it) so the blend ends as the outgoing track ends its phrase; never cut a chorus or a drop in the middle;',
    '- in: the entry id of the incoming track, usually its first bar or its intro, so that its intro plays during the blend and its first drop/chorus arrives right after the blend;',
    `- beats: blend length, one of ${BEATS.join(', ')} (a multiple of the phrase: 16 or 32 for intros/outros of 8 bars or more; it must fit in what remains of the outgoing track after the exit);`,
    `- style: one of ${Object.entries(STYLES).map(([k, v]) => `"${k}" (${v})`).join(', ')}.`,
    'Answer with JSON only: {"order":[track indexes], "transitions":[{"from":i,"to":j,"out":"o2","in":"i1","beats":n,"style":"...","why":"a few words"}]}, one transition per pair of consecutive tracks of the order.',
    `Tracks: ${JSON.stringify(tracks.map((t, i) => trackSummary(t, i, analyses[i])))}`,
  ].join('\n');
}

/**
 * The plan from the answer, checked: an order holding every track once (missing ones appended), and for
 * each consecutive pair a transition whose exit / entry are points Reboxed proposed (or a time given,
 * put on the nearest bar), a length that fits before the end, a known style. Returns
 * {order, transitions: Map "from>to" -> {outAt, inAt, beats, style, why}, understood}.
 */
export function parseAutomixPlan(text, tracks, { keepOrder = false, beats = 16, analyses = [] } = {}) {
  let data = null;
  try { data = JSON.parse(String(text).replace(/^```(json)?|```$/gm, '').trim()); } catch { data = null; }
  const n = tracks.length;
  const order = [];
  if (!keepOrder) for (const x of Array.isArray(data?.order) ? data.order : []) { const i = Number(x); if (Number.isInteger(i) && i >= 0 && i < n && !order.includes(i)) order.push(i); }
  for (let i = 0; i < n; i++) if (!order.includes(i)) order.push(i);
  const given = new Map();
  for (const t of Array.isArray(data?.transitions) ? data.transitions : []) given.set(`${Number(t?.from)}>${Number(t?.to)}`, t);
  const points = tracks.map((t, i) => mixPoints(t, analyses[i]?.phrases ?? []));
  const num = (v) => (v != null && v !== '' && Number.isFinite(Number(v)) ? Number(v) : null);
  const transitions = new Map();
  for (let k = 0; k + 1 < order.length; k++) {
    const ia = order[k]; const ib = order[k + 1];
    const a = tracks[ia]; const b = tracks[ib];
    const ga = toBeatgrid(a.beatgrid); const gb = toBeatgrid(b.beatgrid);
    const g = given.get(`${ia}>${ib}`) ?? {};
    const da = a.duration ?? 0; const db = b.duration ?? 0;
    const beat = ga ? ga.period : 60 / (a.bpm || 120);
    let outAt = points[ia].out.find((p) => p.id === g.out)?.at ?? null;
    if (outAt == null && num(g.outAt) != null) outAt = ga ? snapBar(ga, num(g.outAt)) : num(g.outAt);
    if (outAt != null && (outAt < da * 0.3 || outAt > da - 4 * beat)) outAt = null; // null: the Automix's own point
    let inAt = points[ib].in.find((p) => p.id === g.in)?.at ?? null;
    if (inAt == null && num(g.inAt) != null) inAt = gb ? snapBar(gb, num(g.inAt)) : num(g.inAt);
    if (inAt != null && (inAt < 0 || inAt > db * 0.5)) inAt = null;
    let len = BEATS.includes(Number(g.beats)) ? Number(g.beats) : beats;
    // the blend has to end before the outgoing track does
    if (outAt != null) while (len > 4 && outAt + len * beat > da - 0.2) len = BEATS[BEATS.indexOf(len) - 1];
    transitions.set(`${ia}>${ib}`, { outAt, inAt, beats: len, style: Object.hasOwn(STYLES, g.style) ? g.style : 'fade', why: String(g.why ?? '').slice(0, 120) });
  }
  return { order, transitions, understood: !!data };
}
