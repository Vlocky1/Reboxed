// Linked playlists: a Spotify / Deezer playlist linked to playlists of the collection. A track
// downloaded from the online playlist goes into every collection playlist linked to it.
// settings.playlistLinks = [{src, url, name, platform, playlistId}] (one entry per pair).

/** The id of an online list: "spotify:<id>" / "deezer:<id>", as the download window names it. */
export function listSrc(url, platform = null) {
  const p = platform ?? (/deezer|dzr\./i.test(url ?? '') ? 'deezer' : 'spotify');
  const m = /(playlist|album)[/:]([A-Za-z0-9]+)/.exec(url ?? '');
  return m ? `${p}:${m[2]}` : null;
}

/** Links with this pair added (the online list's name and link kept up to date). */
export function addLink(links, { src, url = '', name = '', platform = 'spotify', playlistId }) {
  if (!src || !playlistId) return links ?? [];
  const rest = (links ?? []).filter((l) => !(l.src === src && l.playlistId === playlistId));
  return [...rest, { src, url, name, platform, playlistId }];
}

export function removeLink(links, src, playlistId) {
  return (links ?? []).filter((l) => !(l.src === src && l.playlistId === playlistId));
}

/** Collection playlists linked to an online list. */
export function linkedPlaylists(links, src) {
  return src ? [...new Set((links ?? []).filter((l) => l.src === src).map((l) => l.playlistId))] : [];
}

/** Online lists linked to a collection playlist. */
export function linkedLists(links, playlistId) {
  return (links ?? []).filter((l) => l.playlistId === playlistId);
}

/** Links whose collection playlist still exists (a deleted playlist drops its links). */
export function pruneLinks(links, exists) {
  return (links ?? []).filter((l) => exists(l.playlistId));
}
