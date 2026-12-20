// Reboxed's own collection file (.rbxd): every track with all that Reboxed knows about it (edited
// titles, cues, grids, tags, ratings…), its analysis and cover, the playlists, and where the music and
// the stems are. Another Reboxed reads it and needs no new analysis. Pure helpers, shared by the
// export and the import; the file itself is written and read by main/rbxd.js.

export const RBXD_VERSION = 1;
/** Folders made next to the file for the music / stems that were not on that drive yet. */
export const RBXD_MUSIC = 'Reboxed Music';
export const RBXD_STEMS = 'Reboxed Stems';

const isDrive = (p) => /^[A-Za-z]:[\\/]/.test(p);
export const keyOf = (p) => (isDrive(p) ? p.replace(/\//g, '\\').toLowerCase() : p);
export const driveOf = (p) => (isDrive(p) ? p.slice(0, 2).toUpperCase() : '');
export const dirOf = (p) => p.replace(/[\\/][^\\/]*$/, '');
export const baseOf = (p) => p.split(/[\\/]/).pop();
export const stemName = (p) => baseOf(p).replace(/\.[^.]+$/, '');

export const countPlaylists = (nodes) => nodes.reduce((n, x) => n + (x.type === 'folder' ? countPlaylists(x.children ?? []) : 1), 0);

/**
 * What to put in the file. selected: ids of playlists (null = the whole collection, with the
 * intelligent playlists, the histories and the Tag List). With a selection, an intelligent playlist
 * becomes a plain one of its current tracks (its rules would pick other tracks over there).
 */
export function collectForRbxd(lib, selected = null) {
  if (!selected) return { tracks: lib.all(), playlists: lib.playlists, histories: lib.histories ?? [], tagList: lib.tagList ?? [] };
  const keep = (nodes) => nodes.flatMap((n) => {
    if (n.type === 'folder') { const children = keep(n.children); return children.length ? [{ ...n, children }] : []; }
    if (!selected.has(n.id)) return [];
    if (n.type === 'smart') return [{ id: n.id, type: 'playlist', name: n.name, trackIds: lib.rowsFor(n.id).map((r) => r.track.id) }];
    return [n];
  });
  const playlists = keep(lib.playlists);
  const ids = new Set();
  const walk = (nodes) => nodes.forEach((n) => (n.type === 'folder' ? walk(n.children) : n.trackIds.forEach((id) => ids.add(id))));
  walk(playlists);
  return { tracks: [...ids].map((id) => lib.get(id)).filter(Boolean), playlists, histories: [], tagList: [] };
}

/** Is this file already on the drive the .rbxd goes to? Then it is never copied. */
export const onSameDrive = (path, file) => !!driveOf(file) && driveOf(path) === driveOf(file);

/** The file among `found` ({path, size}[]) that is this track: same size, or the only one when no size is known. */
export function sameFile(track, found = []) {
  if (track.fileSize) return found.find((f) => f.size === track.fileSize)?.path ?? null;
  return found.length === 1 ? found[0].path : null;
}

/**
 * Where something written in the file as `path` may be now, best first: in the folder of the .rbxd
 * (moved along with it), on the drive of the .rbxd (a USB drive that got another letter), as written.
 * @param {string} path as written @param {string} from the .rbxd when it was exported @param {string} now where it is now
 */
export function pathCandidates(path, from, now) {
  const out = [];
  const oldDir = dirOf(from);
  if (keyOf(path).startsWith(`${keyOf(oldDir)}\\`)) out.push(dirOf(now) + path.slice(oldDir.length));
  if (driveOf(path) && driveOf(path) === driveOf(from) && driveOf(now)) out.push(driveOf(now) + path.slice(2));
  out.push(path);
  return [...new Map(out.map((p) => [keyOf(p), p])).values()];
}

/**
 * Candidates of every track: first the file this collection already plays for it (same track, or same
 * file name and size), then the places the .rbxd gives. Order = preference: nothing is copied when
 * the music is already here.
 * @returns {Map<string, string[]>} track id -> paths to check
 */
export function trackCandidates(manifest, now, mine = []) {
  const byId = new Map(mine.map((t) => [t.id, t]));
  const byFile = new Map();
  for (const t of mine) if (t.fileSize) byFile.set(`${baseOf(t.path).toLowerCase()}|${t.fileSize}`, t);
  const out = new Map();
  for (const t of manifest.tracks) {
    const here = byId.get(t.id) ?? (t.fileSize ? byFile.get(`${baseOf(t.path).toLowerCase()}|${t.fileSize}`) : null);
    out.set(t.id, [...new Set([...(here ? [here.path] : []), ...pathCandidates(t.path, manifest.file, now)])]);
  }
  return out;
}

/** First candidate that exists. exists: flags in the order of the flattened candidates. */
export function pickExisting(candidates, exists) {
  const found = new Map(); let k = 0;
  for (const [id, paths] of candidates) for (const p of paths) if (exists[k++] && !found.has(id)) found.set(id, p);
  return found;
}

/** Folders holding the most files, for "the music is here": [{dir, count}]. */
export function topFolders(paths, max = 5) {
  const n = new Map();
  for (const p of paths) { const d = dirOf(p); const e = n.get(keyOf(d)) ?? { dir: d, count: 0 }; e.count++; n.set(keyOf(d), e); }
  // many folders (one per artist…): say their common parent instead
  let list = [...n.values()];
  while (list.length > max) {
    const depth = Math.max(...list.map((e) => e.dir.split('\\').length));
    if (depth <= 1) break;
    const up = new Map();
    for (const e of list) {
      const dir = e.dir.split('\\').length === depth ? e.dir.split('\\').slice(0, -1).join('\\') : e.dir;
      const u = up.get(keyOf(dir)) ?? { dir, count: 0 }; u.count += e.count; up.set(keyOf(dir), u);
    }
    list = [...up.values()];
  }
  return list.map((e) => ({ ...e, dir: /^[A-Za-z]:$/.test(e.dir) ? `${e.dir}\\` : e.dir })).sort((a, b) => b.count - a.count);
}

/** Track ids of the file -> ids in this collection (the same track, the same file, else its own id). */
export function mapIds(manifest, found, lib) {
  return new Map(manifest.tracks.map((t) => {
    if (lib.get(t.id)) return [t.id, t.id];
    const path = found.get(t.id) ?? t.path;
    return [t.id, lib.idForPath(path) ?? t.id];
  }));
}

/** A playlist tree with its track ids replaced (the saved AI transitions too: "a>b"). */
export function remapNodes(nodes, ids) {
  const to = (id) => ids.get(id) ?? null;
  return nodes.map((n) => {
    if (n.type === 'folder') return { ...n, children: remapNodes(n.children ?? [], ids) };
    if (!n.trackIds) return { ...n };
    const out = { ...n, trackIds: n.trackIds.map(to).filter(Boolean) };
    if (n.mix?.transitions) {
      out.mix = { ...n.mix, transitions: Object.fromEntries(Object.entries(n.mix.transitions).map(([k, v]) => {
        const [a, b] = k.split('>'); return [`${to(a)}>${to(b)}`, v];
      })) };
    }
    return out;
  });
}

/**
 * Playlists of the file into this tree: the same playlist (same id) is replaced, a folder of the same
 * name is completed, the rest is added. Importing the same file twice doubles nothing.
 */
export function mergeNodes(mine, theirs) {
  const dropIds = new Set();
  const collect = (nodes) => nodes.forEach((n) => { if (n.type === 'folder') collect(n.children); else dropIds.add(n.id); });
  collect(theirs);
  const places = new Set();
  const replace = (nodes) => nodes.map((n) => {
    if (n.type === 'folder') return { ...n, children: replace(n.children) };
    if (!dropIds.has(n.id)) return n;
    places.add(n.id);
    let hit = null;
    const find = (list) => list.forEach((x) => { if (x.type === 'folder') find(x.children); else if (x.id === n.id) hit = x; });
    find(theirs);
    return { ...hit };
  });
  const out = replace(mine);
  const add = (into, nodes) => {
    for (const n of nodes) {
      if (n.type !== 'folder') { if (!places.has(n.id)) into.push(n); continue; }
      const f = into.find((x) => x.type === 'folder' && (x.id === n.id || x.name === n.name));
      if (f) { add(f.children, n.children); continue; }
      const fresh = { ...n, children: [] };
      add(fresh.children, n.children);
      if (fresh.children.length || !n.children.length) into.push(fresh);
    }
  };
  add(out, theirs);
  return out;
}

/** Throws when the content of a file is not what Reboxed writes (nothing is imported then). */
export function checkManifest(m) {
  if (!m || m.format !== 'rbxd' || !Array.isArray(m.tracks) || !Array.isArray(m.playlists)) throw new Error('This is not a Reboxed collection file');
  if (m.v > RBXD_VERSION) throw new Error('This file was made by a newer Reboxed: update Reboxed first');
  const str = (x) => typeof x === 'string' && x.length > 0;
  if (!str(m.file) || !m.tracks.every((t) => t && str(t.id) && str(t.path))) throw new Error('This Reboxed collection file is damaged');
  const ok = (nodes) => Array.isArray(nodes) && nodes.every((n) => n && str(n.id) && typeof n.name === 'string'
    && (n.type === 'folder' ? ok(n.children) : n.type === 'smart' || (n.type === 'playlist' && Array.isArray(n.trackIds))));
  if (!ok(m.playlists)) throw new Error('This Reboxed collection file is damaged');
  return m;
}
