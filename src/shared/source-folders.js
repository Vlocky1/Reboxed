// Downloaded lists land in a folder of their source: Spotify, Deezer, SoundCloud. Each list is a
// playlist marked with its src ("spotify:<id>", "deezer:<id>", "soundcloud:<url>"); its tracks also
// stay in the collection. YouTube has no folder: its downloads only go to the collection.

export const SOURCE_FOLDERS = { spotify: 'Spotify', deezer: 'Deezer', soundcloud: 'SoundCloud' };

/** 'spotify' | 'deezer' | 'soundcloud' for a list's src, null otherwise (YouTube, local lists). */
export function sourceOf(src) {
  const p = /^([a-z]+):/.exec(src ?? '')?.[1];
  return p && SOURCE_FOLDERS[p] ? p : null;
}

/** Lists Reboxed fills by itself, shown above the playlists: track requests, mashups and sets of Remashed, recordings. */
const OWN = ['requests', 'mashups', 'remashed', 'recordings'];
const ownRank = (n) => OWN.indexOf(n.src ?? (n.type === 'playlist' && n.name === 'Recordings' ? 'recordings' : ''));

/** The top level in two: {own: Reboxed's lists in their order, rest: the user's playlists}. */
export function splitOwn(nodes) {
  return { own: nodes.filter((n) => ownRank(n) >= 0).sort((a, b) => ownRank(a) - ownRank(b)), rest: nodes.filter((n) => ownRank(n) < 0) };
}

/** Every node of the tree, folders included. */
export function walkNodes(nodes) {
  return (nodes ?? []).flatMap((n) => [n, ...(n.type === 'folder' ? walkNodes(n.children) : [])]);
}

/** The top-level folder of a source: the one marked for it, or one already named like it; created on first use. */
export function sourceFolder(lib, source) {
  const name = SOURCE_FOLDERS[source];
  if (!name) return null;
  let f = lib.playlists.find((n) => n.type === 'folder' && n.src === `folder:${source}`)
    ?? lib.playlists.find((n) => n.type === 'folder' && !n.src && n.name.trim().toLowerCase() === name.toLowerCase());
  if (!f) f = lib.createNode('folder', name);
  if (f.src !== `folder:${source}`) { f.src = `folder:${source}`; lib.emit('playlists'); }
  return f;
}

/**
 * The playlist of a downloaded list (found anywhere in the tree, created in its source's folder).
 * A list playlist still at the top level moves into the folder.
 */
export function listPlaylist(lib, { name, src }) {
  const source = sourceOf(src);
  let pl = walkNodes(lib.playlists).find((n) => n.type === 'playlist' && n.src === src);
  if (!source) {
    if (!pl) { pl = lib.createNode('playlist', name); pl.src = src; }
    return pl;
  }
  const folder = sourceFolder(lib, source);
  if (!pl) { pl = lib.createNode('playlist', name, folder.id); pl.src = src; lib.emit('playlists'); }
  else if (lib.playlists.includes(pl)) lib.moveNode(pl.id, folder.id, 'inside');
  return pl;
}

/** Lists downloaded before the folders existed: the ones still at the top level go into their folder. Returns how many moved. */
export function tidySourceLists(lib) {
  const loose = lib.playlists.filter((n) => n.type === 'playlist' && sourceOf(n.src));
  for (const pl of loose) lib.moveNode(pl.id, sourceFolder(lib, sourceOf(pl.src)).id, 'inside');
  return loose.length;
}
