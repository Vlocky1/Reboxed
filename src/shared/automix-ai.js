// AI Automix: Gemini plans the set (order, where each track leaves and the next one enters, how long
// the blend lasts and which technique it uses); the Automix plays that plan on decks 1 and 2.
// Only titles, artists, BPM, keys, genres, lengths and cue times are sent, never the audio.

/** Transition techniques the Automix can play. */
export const STYLES = {
  fade: 'crossfader blend',
  bass_swap: 'blend with the bass swapped halfway (EQ low of the incoming track cut until the swap)',
  filter: 'outgoing track filtered out (high-pass) while the incoming one opens from a low-pass',
  cut: 'quick cut on the beat (2 beats)',
};
const BEATS = [4, 8, 16, 32, 64];

/** What is sent for a track: its index in the list and what a DJ reads from it. */
export function trackSummary(t, i) {
  const cues = (t.cues ?? []).filter((c) => c.kind === 'hot' || c.kind === 'memory' || c.kind === 'mixin' || c.kind === 'mixout')
    .slice(0, 12).map((c) => `${c.kind === 'hot' ? String.fromCharCode(65 + c.slot) : c.kind}${c.name ? ` "${c.name}"` : ''}@${Math.round(c.start)}s`);
  return {
    i, title: t.title ?? '', artist: t.artist ?? '', genre: t.genre ?? '', bpm: t.bpm ? Math.round(t.bpm * 10) / 10 : null,
    key: t.key ?? '', seconds: Math.round(t.duration ?? 0), ...(cues.length ? { cues } : {}),
  };
}

/** The request: the tracks and the rules of the answer (JSON). keepOrder: play them in the list order. */
export function automixPrompt(tracks, { keepOrder = false } = {}) {
  return [
    'You are an experienced club DJ. Plan a continuous mix of these tracks on two decks with BPM sync (tempos are matched automatically).',
    keepOrder ? 'Keep the order of the list.' : 'Choose the order for a good flow: harmonic keys (Camelot neighbours), tempo steps of a few BPM, energy that builds then breathes.',
    'For every transition choose:',
    '- outAt: second in the outgoing track where the blend starts (in its last third, on a phrase: near a cue of the outro when there is one; leave the outro time to play the blend);',
    '- inAt: second in the incoming track where it starts playing (its intro, usually 0 or a cue near the start);',
    `- beats: blend length, one of ${BEATS.join(', ')};`,
    `- style: one of ${Object.entries(STYLES).map(([k, v]) => `"${k}" (${v})`).join(', ')}.`,
    'Answer with JSON only: {"order":[track indexes], "transitions":[{"from":i,"to":j,"outAt":seconds,"inAt":seconds,"beats":n,"style":"...","why":"a few words"}]}, one transition per pair of consecutive tracks of the order.',
    `Tracks: ${JSON.stringify(tracks.map(trackSummary))}`,
  ].join('\n');
}

/**
 * The plan from the answer, checked: an order holding every track once (missing ones appended), and for
 * each consecutive pair a transition with times inside the tracks, a known length and style (else the
 * defaults). Returns {order: track indexes, transitions: Map "from>to" -> {outAt, inAt, beats, style, why}}.
 */
export function parseAutomixPlan(text, tracks, { keepOrder = false, beats = 16 } = {}) {
  let data = null;
  try { data = JSON.parse(String(text).replace(/^```(json)?|```$/gm, '').trim()); } catch { data = null; }
  const n = tracks.length;
  const order = [];
  if (!keepOrder) for (const x of Array.isArray(data?.order) ? data.order : []) { const i = Number(x); if (Number.isInteger(i) && i >= 0 && i < n && !order.includes(i)) order.push(i); }
  for (let i = 0; i < n; i++) if (!order.includes(i)) order.push(i);
  const given = new Map();
  for (const t of Array.isArray(data?.transitions) ? data.transitions : []) given.set(`${Number(t?.from)}>${Number(t?.to)}`, t);
  const transitions = new Map();
  for (let k = 0; k + 1 < order.length; k++) {
    const a = tracks[order[k]]; const b = tracks[order[k + 1]];
    const g = given.get(`${order[k]}>${order[k + 1]}`) ?? {};
    const da = a.duration ?? 0; const db = b.duration ?? 0;
    const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : null);
    const len = BEATS.includes(Number(g.beats)) ? Number(g.beats) : beats;
    const blend = (len * 60) / (a.bpm || 120);
    let outAt = num(g.outAt);
    if (outAt == null || outAt < da * 0.4 || outAt > da - Math.min(blend, da * 0.3) - 1) outAt = null; // null: the Automix's own point
    let inAt = num(g.inAt);
    if (inAt == null || inAt < 0 || inAt > db * 0.5) inAt = null;
    transitions.set(`${order[k]}>${order[k + 1]}`, { outAt, inAt, beats: len, style: Object.hasOwn(STYLES, g.style) ? g.style : 'fade', why: String(g.why ?? '').slice(0, 120) });
  }
  return { order, transitions, understood: !!data };
}
