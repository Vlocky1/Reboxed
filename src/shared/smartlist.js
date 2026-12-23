// Intelligent playlists: a list of conditions combined with "match all" / "match any",
// re-evaluated against the collection whenever it changes (Rekordbox smartlist semantics:
// text contains / does not contain / starts with / ends with, numeric and date ranges,
// "in the last N days").
import { tx } from './i18n.js';
import { normalizeForSearch } from '../search/normalize.js';
import { compatibleKeys } from './keys.js';
import { genresOf } from './genre-tags.js';

export const SMART_FIELDS = {
  title: { label: tx('Track Title'), type: 'text' },
  artist: { label: tx('Artist'), type: 'text' },
  album: { label: 'Album', type: 'text' },
  albumArtist: { label: tx('Album Artist'), type: 'text' },
  genre: { label: 'Genre', type: 'text' },
  comments: { label: tx('Comments'), type: 'text' },
  composer: { label: tx('Composer'), type: 'text' },
  label: { label: 'Label', type: 'text' },
  mixName: { label: tx('Mix Name'), type: 'text' },
  originalArtist: { label: tx('Original Artist'), type: 'text' },
  remixer: { label: tx('Remixer'), type: 'text' },
  grouping: { label: tx('Grouping'), type: 'text' },
  fileName: { label: tx('File Name'), type: 'text', get: (t) => String(t.path ?? '').split(/[\\/]/).pop() },
  key: { label: tx('Key'), type: 'key' },
  myTags: { label: 'My Tag', type: 'tags' },
  color: { label: tx('Color'), type: 'enum' },
  bpm: { label: 'BPM', type: 'number' },
  year: { label: tx('Year'), type: 'number' },
  rating: { label: tx('Rating'), type: 'number' },
  playCount: { label: tx('DJ Play Count'), type: 'number' },
  duration: { label: tx('Time (sec)'), type: 'number' },
  dateAdded: { label: tx('Date Added'), type: 'date' },
};

export const SMART_OPS = {
  text: [['contains', tx('contains')], ['notContains', tx('does not contain')], ['is', tx('is')], ['isNot', tx('is not')], ['startsWith', tx('starts with')], ['endsWith', tx('ends with')]],
  key: [['is', tx('is')], ['isNot', tx('is not')], ['compatible', tx('is compatible with')]],
  tags: [['has', 'has'], ['hasNot', tx('does not have')]],
  enum: [['is', tx('is')], ['isNot', tx('is not')]],
  number: [['range', tx('is in the range')], ['is', tx('is')], ['gte', tx('is at least')], ['lte', tx('is at most')]],
  date: [['inLast', tx('is in the last (days)')], ['notInLast', tx('is not in the last (days)')], ['range', tx('is in the range')]],
};

/** @typedef {{field: string, op: string, value: any, value2?: any}} Condition */
/** @typedef {{match: 'all'|'any', conditions: Condition[], limit?: number}} SmartRules */

const DAY = 86400000;

function compileCondition(c, now) {
  const def = SMART_FIELDS[c.field];
  if (!def) return () => false;
  const get = def.get ?? ((t) => t[c.field]);
  switch (def.type) {
    case 'text': {
      const needle = normalizeForSearch(c.value ?? '');
      const norm = (t) => normalizeForSearch(get(t) ?? '');
      if (c.field === 'genre' && ['is', 'isNot', 'startsWith', 'endsWith'].includes(c.op)) { // one of its genres
        const one = (g) => (c.op === 'startsWith' ? g.startsWith(needle) : c.op === 'endsWith' ? g.endsWith(needle) : g === needle);
        const has = (t) => norm(t) === needle || genresOf(t).some((g) => one(normalizeForSearch(g)));
        return c.op === 'isNot' ? (t) => !has(t) : has;
      }
      switch (c.op) {
        case 'contains': return (t) => norm(t).includes(needle);
        case 'notContains': return (t) => !norm(t).includes(needle);
        case 'is': return (t) => norm(t) === needle;
        case 'isNot': return (t) => norm(t) !== needle;
        case 'startsWith': return (t) => norm(t).startsWith(needle);
        case 'endsWith': return (t) => norm(t).endsWith(needle);
        default: return () => false;
      }
    }
    case 'key': {
      if (c.op === 'compatible') { const set = new Set(compatibleKeys(c.value)); return (t) => set.has(get(t)); }
      return c.op === 'isNot' ? (t) => get(t) !== c.value : (t) => get(t) === c.value;
    }
    case 'tags': {
      const has = (t) => (get(t) ?? []).includes(c.value);
      return c.op === 'hasNot' ? (t) => !has(t) : has;
    }
    case 'enum': return c.op === 'isNot' ? (t) => (get(t) ?? '') !== c.value : (t) => (get(t) ?? '') === c.value;
    case 'number': {
      const a = Number(c.value); const b = Number(c.value2);
      const val = (t) => Number(get(t) ?? 0);
      switch (c.op) {
        case 'range': return (t) => val(t) >= Math.min(a, b) && val(t) <= Math.max(a, b);
        case 'is': return (t) => Math.abs(val(t) - a) < 1e-6;
        case 'gte': return (t) => val(t) >= a;
        case 'lte': return (t) => val(t) <= a;
        default: return () => false;
      }
    }
    case 'date': {
      const ts = (t) => Date.parse(get(t) ?? '') || 0;
      if (c.op === 'inLast' || c.op === 'notInLast') {
        const since = now.getTime() - Number(c.value) * DAY;
        return c.op === 'inLast' ? (t) => ts(t) >= since : (t) => ts(t) < since;
      }
      const lo = Date.parse(c.value) || 0; const hi = (Date.parse(c.value2) || Infinity) + DAY - 1;
      return (t) => ts(t) >= lo && ts(t) <= hi;
    }
    default: return () => false;
  }
}

/**
 * @param {SmartRules} rules
 * @param {Date} [now]
 * @returns {(track: object) => boolean}
 */
export function compileSmartList(rules, now = new Date()) {
  const preds = (rules.conditions ?? []).map((c) => compileCondition(c, now));
  if (preds.length === 0) return () => false;
  return rules.match === 'any' ? (t) => preds.some((p) => p(t)) : (t) => preds.every((p) => p(t));
}

/** Evaluate a smart list over tracks, honouring an optional limit (most recently added first). */
export function evaluateSmartList(rules, tracks, now = new Date()) {
  const pred = compileSmartList(rules, now);
  const out = tracks.filter(pred);
  if (rules.limit > 0) {
    out.sort((a, b) => String(b.dateAdded ?? '').localeCompare(String(a.dateAdded ?? '')));
    return out.slice(0, rules.limit);
  }
  return out;
}

/** A sensible new condition for a field. */
export function defaultCondition(field = 'genre') {
  const type = SMART_FIELDS[field]?.type ?? 'text';
  const op = SMART_OPS[type][0][0];
  const value = { text: '', key: '8A', tags: '', enum: 'Red', number: type === 'number' && field === 'bpm' ? 120 : 0, date: 30 }[type];
  return { field, op, value, value2: field === 'bpm' ? 130 : type === 'number' ? 0 : '' };
}
