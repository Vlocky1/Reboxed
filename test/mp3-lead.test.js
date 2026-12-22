import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { clockPatch, exportLead, fromTheirClock, gridMadeHere, id3Size, mp3Lead, onTheirClock, toTheirClock } from '../src/shared/mp3-lead.js';
import { clocksOf, leadOf, onTheirClocks } from '../src/main/mp3-leads.js';
import { phrasesOnGrid, toBeatgrid } from '../src/shared/beatgrid.js';
import { Library } from '../src/renderer/library.js';
import { exportRekordboxXml, importRekordboxXml } from '../src/shared/rekordbox-xml.js';
import { waveformOf } from '../src/main/cdj-export.js';

/** First frame of an MP3 with the encoder's note. rate: 44100 | 48000 (MPEG 1), 22050 (MPEG 2). */
function frame({ encoder = 'Lavc61.3', delay = 576, padding = 1200, rate = 44100, mono = false, tag = 'Info', flags = 15 } = {}) {
  const b = new Uint8Array(700);
  const mpeg1 = rate >= 32000;
  b[0] = 0xff; b[1] = mpeg1 ? 0xfb : 0xf3;
  b[2] = 0x90 | ({ 44100: 0, 48000: 1, 32000: 2, 22050: 0, 24000: 1 }[rate] << 2); b[3] = mono ? 0xc0 : 0;
  const at = 4 + (mpeg1 ? (mono ? 17 : 32) : mono ? 9 : 17);
  const put = (p, s) => { for (let i = 0; i < s.length; i++) b[p + i] = s.charCodeAt(i); };
  put(at, tag); b[at + 7] = flags;
  const enc = at + 8 + (flags & 1 ? 4 : 0) + (flags & 2 ? 4 : 0) + (flags & 4 ? 100 : 0) + (flags & 8 ? 4 : 0);
  put(enc, encoder);
  b[enc + 21] = delay >> 4; b[enc + 22] = ((delay & 15) << 4) | (padding >> 8); b[enc + 23] = padding & 255;
  return b;
}
const near = (a, b, d = 1e-6) => assert.ok(Math.abs(a - b) < d, `${a} against ${b}`);

test('MP3: the silence noted by the encoder, by family of encoder and rate', () => {
  near(mp3Lead(frame()), 1105 / 44100);
  near(mp3Lead(frame({ rate: 48000, tag: 'Xing' })), 1105 / 48000);
  near(mp3Lead(frame({ encoder: 'Lavf58.76', mono: true, rate: 22050 })), 1105 / 22050);
  near(mp3Lead(frame({ encoder: 'LAME3.100', rate: 48000 })), 1105 / 48000);
  near(mp3Lead(frame({ encoder: 'LAME3.100' })), (1105 + 1152) / 44100);
  near(mp3Lead(frame({ flags: 1, delay: 1105 })), (1105 + 529) / 44100);
  assert.equal(mp3Lead(frame({ encoder: 'GOGO3.13' })), 0);
  assert.equal(mp3Lead(frame({ tag: 'VBRI' })), 0);
  assert.equal(mp3Lead(new Uint8Array(500)), 0);
  assert.equal(mp3Lead(frame().subarray(0, 40)), 0, 'a file cut short');
});

test('MP3: found after its ID3 tag, also a large one; other files are on the same clock; a missing file is unknown', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'reboxed-lead-'));
  try {
    const tag = (size) => { const h = Buffer.alloc(10 + size, 65); h.write('ID3'); h[3] = 3; h[4] = 0; h[5] = 0; for (let i = 0; i < 4; i++) h[6 + i] = (size >> (7 * (3 - i))) & 127; return h; };
    assert.equal(id3Size(tag(300000)), 300010);
    await writeFile(join(dir, 'a.mp3'), Buffer.concat([tag(300000), frame()]));
    await writeFile(join(dir, 'b.MP3'), Buffer.concat([tag(20), tag(5000), frame({ encoder: 'LAME3.99r' })]));
    await writeFile(join(dir, 'c.wav'), Buffer.concat([tag(20), frame()]));
    near(await leadOf(join(dir, 'a.mp3')), 1105 / 44100);
    near(await leadOf(join(dir, 'b.MP3')), 2257 / 44100);
    assert.equal(await leadOf(join(dir, 'c.wav')), 0);
    assert.equal(await leadOf(join(dir, 'none.mp3')), null);
    const [a, gone] = await onTheirClocks([{ id: 'a', path: join(dir, 'a.mp3'), beatgrid: { bpm: 120, firstBeat: 0.1, beat: 1 }, cues: [{ kind: 'hot', slot: 0, start: 2 }] }, { id: 'g', path: join(dir, 'none.mp3'), source: 'rekordbox', rbLead: 0.02, beatgrid: { bpm: 120, firstBeat: 0.1, beat: 1 } }]);
    assert.deepEqual([a.beatgrid.firstBeat, a.cues[0].start], [0.125, 2.025]);
    assert.equal(gone.beatgrid.firstBeat, 0.12, 'file away: what the track remembers');
    const clocks = await clocksOf([{ id: 'x', path: join(dir, 'a.mp3'), beatgrid: { bpm: 120, firstBeat: 0.1, beat: 1 } }, { id: 'y', path: join(dir, 'none.mp3') }], async (id) => (id === 'x' ? { bpmConfidence: 0.8 } : null));
    assert.deepEqual(clocks.map((c) => c.ownGrid), [true, false]);
    assert.equal(clocks[1].lead, null);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

const LEAD = 1105 / 44100;
const imported = (o = {}) => ({ id: 't', source: 'rekordbox', path: 'D:\\a.mp3', beatgrid: { bpm: 128, firstBeat: 0.525, beat: 1 }, cues: [], ...o });

test('an imported track put right: grid, imported cues and cues on its lines; not a cue placed by ear', () => {
  const t = imported({ cues: [{ kind: 'hot', slot: 0, start: 30.525 }, { kind: 'hot', slot: 1, start: 0.525 + 64 * (60 / 128) + 1e-9, end: 0.525 + 80 * (60 / 128) }, { kind: 'memory', start: 12.3456789 }, { kind: 'memory', start: 0.01 }], bar1: 0.525 });
  assert.equal(onTheirClock(t), true);
  const p = clockPatch(t, LEAD);
  assert.equal(p.beatgrid.firstBeat, 0.5);
  assert.deepEqual(p.cues.map((c) => c.start), [30.5, 30.5, 12.3456789, 0]);
  assert.equal(p.cues[1].end, 38);
  assert.equal(p.bar1, 0.5);
  const done = { ...t, ...p };
  assert.equal(onTheirClock(done), false, 'once only');
  assert.deepEqual(clockPatch(t, 0), { rbLead: 0 });
  // a grid made or moved here is right already; its imported cues are not
  const own = clockPatch(t, LEAD, { ownGrid: true });
  assert.equal(own.beatgrid, undefined);
  assert.equal(own.bar1, undefined);
  assert.equal(own.cues[0].start, 30.5);
  assert.equal(onTheirClock({ source: 'rekordbox', cues: [] }), false, 'nothing to move');
  assert.equal(onTheirClock({ ...t, source: undefined }), false);
});

test('who made the grid: its analysis tells', () => {
  const g = { bpm: 150, firstBeat: 0.31, beat: 1 };
  assert.equal(gridMadeHere(g, null), false, 'never analysed: as imported');
  assert.equal(gridMadeHere(g, { bpmConfidence: 1, beatgrid: g }), false);
  assert.equal(gridMadeHere(g, { bpmConfidence: 0.7, beatgrid: g }), true);
  assert.equal(gridMadeHere({ ...g, firstBeat: 0.287 }, { bpmConfidence: 1, beatgrid: g }), true, 'nudged by hand');
  assert.equal(gridMadeHere({ ...g, bpm: 75 }, { bpmConfidence: 1, beatgrid: g }), false, '÷2: the beats did not move');
  assert.equal(gridMadeHere({ ...g, bpm: 300 }, { bpmConfidence: 1, beatgrid: g }), false);
  assert.equal(gridMadeHere({ ...g, beat: 3 }, { bpmConfidence: 1, beatgrid: g }), false, 'another first bar');
  assert.equal(gridMadeHere({ ...g, bpm: 152 }, { bpmConfidence: 1, beatgrid: g }), true);
});

test('import: on the clock of the sound; a file away waits; export gives the times back', () => {
  const xml = (v = '7.2.18', name = 'rekordbox') => `<?xml version="1.0" encoding="UTF-8"?><DJ_PLAYLISTS Version="1.0.0"><PRODUCT Name="${name}" Version="${v}" Company="x"/><COLLECTION Entries="1"><TRACK TrackID="1" Name="A" TotalTime="200" Location="file://localhost/D:/a.mp3"><TEMPO Inizio="0.525" Bpm="128.00" Metro="4/4" Battito="1"/><POSITION_MARK Name="Drop" Type="0" Start="60.525" Num="0"/></TRACK></COLLECTION><PLAYLISTS><NODE Type="0" Name="ROOT" Count="0"/></PLAYLISTS></DJ_PLAYLISTS>`;
  const make = (tracks = []) => { const lib = new Library({ tracks, playlists: [] }); lib.scheduleSave = () => {}; return lib; };
  const lib = make();
  lib.importRekordbox(importRekordboxXml(xml()), { leads: new Map([['d:\\a.mp3', LEAD]]) });
  const [t] = lib.all();
  assert.deepEqual([t.beatgrid.firstBeat, t.cues[0].start, t.rbLead], [0.5, 60.5, LEAD]);
  const back = importRekordboxXml(exportRekordboxXml({ tracks: [toTheirClock(t, exportLead(t, LEAD))], playlists: [] }, { productVersion: '1.58.2' }));
  assert.deepEqual([back.tracks[0].beatgrid.firstBeat, back.tracks[0].cues[0].start, back.product, back.version], [0.525, 60.525, 'Reboxed', '1.58.2']);
  // brought in again: the same times, not moved twice
  lib.importRekordbox(back, { leads: new Map([['d:\\a.mp3', LEAD]]) });
  assert.equal(lib.all()[0].beatgrid.firstBeat, 0.5);
  // the drive is away on the next import: what the track remembers
  lib.importRekordbox(importRekordboxXml(xml()), { leads: new Map() });
  assert.deepEqual([lib.all()[0].beatgrid.firstBeat, lib.all()[0].rbLead], [0.5, LEAD]);
  // never seen with its file: waits, exported as it came
  const away = make();
  away.importRekordbox(importRekordboxXml(xml()), { leads: new Map() });
  assert.equal(onTheirClock(away.all()[0]), true);
  assert.equal(exportLead(away.all()[0], null), 0);
  // a track analysed here, only its playlists taken: its own grid and cues stay
  const mine = make([{ id: 'm', path: 'D:\\a.mp3', title: 'A', beatgrid: { bpm: 128, firstBeat: 0.5, beat: 1 }, cues: [{ kind: 'hot', slot: 0, start: 1.5 }] }]);
  mine.importRekordbox(importRekordboxXml(xml()), { leads: new Map([['d:\\a.mp3', LEAD]]), metadata: 'fill', cues: 'keep' });
  assert.deepEqual([mine.get('m').beatgrid.firstBeat, mine.get('m').cues[0].start, onTheirClock(mine.get('m'))], [0.5, 1.5, false]);
  assert.deepEqual(fromTheirClock({ beatgrid: null, cues: undefined }, LEAD), { beatgrid: null, cues: undefined });
});

test('.rbxd: the clock goes with the grid it belongs to', () => {
  const lib = new Library({ tracks: [{ id: 'a', path: 'D:\\a.mp3', source: 'rekordbox', beatgrid: { bpm: 128, firstBeat: 0.525, beat: 1 }, cues: [] }], playlists: [] });
  lib.scheduleSave = () => {};
  const file = { tracks: [{ id: 'x', path: 'E:\\a.mp3', source: 'rekordbox', rbLead: LEAD, beatgrid: { bpm: 128, firstBeat: 0.5, beat: 1 }, cues: [] }], playlists: [] };
  const o = { ids: new Map([['x', 'a']]), music: new Map([['x', 'D:\\a.mp3']]) };
  lib.importRbxd(file, { ...o, keep: 'mine' });
  assert.deepEqual([lib.get('a').beatgrid.firstBeat, onTheirClock(lib.get('a'))], [0.525, true]);
  lib.importRbxd(file, { ...o, keep: 'file' });
  assert.deepEqual([lib.get('a').beatgrid.firstBeat, onTheirClock(lib.get('a'))], [0.5, false]);
});

test('phrases follow a grid put right; the waveform of the players starts later', () => {
  const g = { bpm: 150, firstBeat: 0.31, beat: 1 };
  const bar = 1.6;
  const phrases = [{ start: 0.335, end: 0.335 + 8 * bar, label: 'INTRO' }, { start: 0.335 + 8 * bar, end: 0.31 + 16 * bar + 0.4, label: 'UP' }];
  const out = phrasesOnGrid(phrases, g);
  assert.deepEqual(out.map((p) => p.start), [0.31, 13.11]);
  assert.equal(out[1].end, phrases[1].end, 'far from a line: left where it is');
  assert.ok(toBeatgrid(g).isDownbeat(Math.round(toBeatgrid(g).indexAt(out[1].start))));
  assert.deepEqual(phrasesOnGrid(null, g), []);
  const band = Buffer.from([9, 8, 7]).toString('base64');
  const a = { waveform: { pps: 150, low: band, mid: band, high: band } };
  assert.deepEqual([...waveformOf(a, LEAD).low], [0, 0, 0, 0, 9, 8, 7]);
  assert.deepEqual([...waveformOf(a).low], [9, 8, 7]);
});
