// The keys of a controller that choose the pad mode ("mode keys"), as the modder draws and binds them.
//   style "buttons": a row of mode buttons above the pads, each with a SHIFT function (DDJ-FLX4,
//                    DDJ-GRV6, DDJ-FLX6, DDJ-FLX10, ...); found from the mapping.
//   style "pads":    no mode buttons; SHIFT + a pad of the top row chooses the mode (DDJ-FLX2);
//                    plugin.json "modeKeys" lists them left to right.

/** Rekordbox function names of the pad mode buttons. */
export const MODE_FUNCTIONS = ['HotCue', 'Keyboard', 'Stems', 'PadFx1', 'PadFx2', 'BeatJump', 'BeatLoop', 'Sampler', 'KeyShift', 'Slicer', 'MemoryCue'];

/** Pad modes a mode key can open (what the pads of Reboxed can do). */
export const BINDABLE_MODES = ['HOT CUE', 'PAD FX', 'PAD FX2', 'BEAT JUMP', 'BEAT LOOP', 'SAMPLER', 'KEYBOARD', 'KEY SHIFT', 'STEMS', 'SLICER', 'MEMORY CUE'];

/** Colour of each pad mode in the modder. */
export const MODE_COLORS = {
  'HOT CUE': '#ff4d4d', 'PAD FX': '#a24dff', 'PAD FX2': '#c991ff', 'BEAT JUMP': '#3d7dff', 'BEAT LOOP': '#ff9a1f',
  SAMPLER: '#2fd27a', KEYBOARD: '#ffe23a', 'KEY SHIFT': '#ff3fa0', STEMS: '#25e6d6', SLICER: '#4fc3ff', 'MEMORY CUE': '#ff7a3d',
};

/**
 * Mode keys of a controller, left to right.
 * @param {object[]} entries mapping rows
 * @param {object} [plugin] plugin manifest ("modeKeys": {"style", "keys", "shiftTopRow"})
 * @returns {{style: 'buttons'|'pads', shiftTopRow: boolean, keys: {main: string, shift: string|null}[]}}
 */
export function modeKeysOf(entries = [], plugin = {}) {
  const own = plugin.modeKeys;
  if (Array.isArray(own?.keys)) {
    return {
      style: own.style === 'pads' ? 'pads' : 'buttons',
      shiftTopRow: !!own.shiftTopRow,
      keys: own.keys.map((k) => (Array.isArray(k) ? { main: k[0], shift: k[1] ?? null } : { main: k, shift: null })),
    };
  }
  const rows = [];
  for (const e of entries) {
    if (e.type !== 'Button' || !e.inputs?.length) continue;
    if (!MODE_FUNCTIONS.includes(e.name) && !/^PadMode\d$/.test(e.name)) continue;
    if (!rows.some((r) => r.name === e.name)) rows.push(e);
  }
  const note = (e) => e.inputs[0].data1;
  const isShift = (e) => /\+Shift$/.test(e.label ?? '') || note(e) >= 0x60;
  const base = (l) => String(l ?? '').replace(/\+Shift$/, '').replace(/Mode$/, '');
  const mains = rows.filter((e) => !isShift(e)).sort((a, b) => note(a) - note(b));
  const keys = mains.map((e) => ({ main: e.name, shift: null }));
  for (const e of rows.filter(isShift)) {
    const b = base(e.label);
    let k = b ? mains.findIndex((m) => base(m.label) === b) : -1;
    // rows without labels: the SHIFT note sits 0x4D / 0x4E above its button (Pioneer DDJ)
    if (k < 0) k = mains.findIndex((m) => [0x4d, 0x4e].includes(note(e) - note(m)));
    if (k >= 0 && !keys[k].shift) keys[k].shift = e.name;
  }
  return { style: 'buttons', shiftTopRow: false, keys };
}

/** Every key name (main and SHIFT). */
export function keyNames(mk) {
  return mk.keys.flatMap((k) => [k.main, k.shift]).filter(Boolean);
}
