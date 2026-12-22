// Analysing a collection again when the engine is new: whose is each grid, and which ones get a new one.
import { constantFromBeats, toBeatgrid } from './beatgrid.js';

/** The engine that finds the grids: 2 since 1.59 (learnt on real tracks). Kept on the tracks it analysed. */
export const GRID_ENGINE = 2;

/** The same beats and the same bars all along? lead: b on the other clock, that much later (mp3-lead.js). */
export function sameGrid(a, b, lead = 0) {
  const x = toBeatgrid(a); const y = toBeatgrid(b);
  if (!x || !y) return false;
  if (Math.abs(x.bpm / y.bpm - 1) > 0.002) return false;
  const end = (x.beats ?? y.beats)?.at(-1) ?? 180; let off = 0;
  for (let k = 1; k <= 7; k++) {
    const i = Math.round(x.indexAt((end * k) / 8)) + (k % 4); const t = x.timeOf(i); const j = Math.round(y.indexAt(t + lead));
    if (Math.abs(y.timeOf(j) - lead - t) > 0.003 || x.barPos(i) !== y.barPos(j)) off++;
  }
  return off <= 1;
}

/**
 * Whose is the grid of a track?
 * @param {object} track @param {{beatgrid?: object, bpmConfidence?: number}|null} stored what its analysis kept
 *   (confidence 1: a grid it was given)
 * @returns {'none'|'locked'|'new'|'moved'|'imported'|'old'} new: made by this engine; moved: put right by
 *   the DJ; old: made by the engine before
 */
export function gridOwner(track, stored) {
  if (!track.beatgrid) return 'none';
  if (track.gridLocked) return 'locked';
  if (track.gridEngine === GRID_ENGINE) return 'new';
  const made = stored?.beatgrid;
  if (made) {
    // "constant tempo" puts the constant grid closest to a moving one in its place
    const was = made.beats && !track.beatgrid.beats ? constantFromBeats(made).grid : made;
    if (!sameGrid(track.beatgrid, was) && !(track.rbLead && sameGrid(track.beatgrid, was, track.rbLead))) return 'moved';
  }
  return track.source === 'rekordbox' && !(stored?.bpmConfidence < 1) ? 'imported' : 'old';
}

/** The tracks to analyse again. @param {{id: string, owner: string}[]} list @param {{imported?: boolean}} [o] their imported grids too */
export const toAnalyse = (list, { imported = false } = {}) => list.filter((t) => t.owner === 'none' || t.owner === 'old' || (imported && t.owner === 'imported')).map((t) => t.id);
