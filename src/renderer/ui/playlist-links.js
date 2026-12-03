// Linked playlists, both ways: right-click a playlist of the collection ▸ "Link to a Spotify / Deezer
// playlist…", or 🔗 on a Spotify / Deezer playlist in the download window. Every track downloaded
// from the online playlist then joins the linked playlists of the collection.
import { errText, tx } from '../../shared/i18n.js';
import { addLink, linkedLists, linkedPlaylists, listSrc, pruneLinks, removeLink } from '../../shared/playlist-links.js';
import { h, modal, toast } from './dom.js';

/** The links, without those whose collection playlist was deleted. */
export function links(app) {
  const lib = app.library;
  const all = lib.settings.playlistLinks ?? [];
  const kept = pruneLinks(all, (id) => lib.findNode(id)?.node.type === 'playlist');
  if (kept.length !== all.length) lib.setSetting('playlistLinks', kept);
  return kept;
}

/** A track just downloaded from an online list: into every collection playlist linked to it. */
export function addToLinked(app, trackId, src) {
  const lib = app.library;
  let n = 0;
  for (const pid of linkedPlaylists(links(app), src)) {
    const node = lib.findNode(pid)?.node;
    if (node?.type === 'playlist' && !node.trackIds.includes(trackId)) { lib.addToPlaylist(pid, [trackId]); n++; }
  }
  return n;
}

/**
 * Link one online list to one collection playlist. The tracks already downloaded from that list
 * (its playlist "named after it") join at once, and the list is followed so its new tracks show
 * in New releases.
 */
export async function link(app, list, playlistId, { follow = true } = {}) {
  const lib = app.library;
  const src = list.src ?? listSrc(list.url, list.platform);
  if (!src) throw new Error(tx('This is not a Spotify or Deezer playlist link'));
  lib.setSetting('playlistLinks', addLink(links(app), { src, url: list.url ?? '', name: list.name ?? '', platform: list.platform ?? src.split(':')[0], playlistId }));
  const walk = (nodes) => nodes.flatMap((n) => (n.type === 'folder' ? walk(n.children ?? []) : [n]));
  const named = walk(lib.playlists).find((n) => n.src === src && n.type === 'playlist' && n.id !== playlistId);
  const target = lib.findNode(playlistId)?.node;
  const already = named ? named.trackIds.filter((id) => !target.trackIds.includes(id)) : [];
  if (already.length) lib.addToPlaylist(playlistId, already);
  const dl = app.downloads;
  if (follow && list.url && !dl.isFollowedList(list.url)) {
    try {
      const r = await dl.catalogRead(list.url);
      dl.followList({ platform: list.platform ?? src.split(':')[0], url: list.url, name: r.name || list.name, src, tracks: r.tracks ?? [] });
    } catch (err) { toast(tx`Linked, but the playlist could not be followed: ${errText(err)}`, 6000); }
  }
  return already.length;
}

export function unlink(app, src, playlistId) {
  app.library.setSetting('playlistLinks', removeLink(links(app), src, playlistId));
}

const platformName = (p) => (p === 'deezer' ? 'Deezer' : 'Spotify');

/** From the collection: choose the online playlist(s) for this playlist. */
export async function openLinkFromPlaylist(app, node) {
  const dl = app.downloads;
  const body = h('div.plink');
  const render = (mine = null, status = '') => {
    const current = linkedLists(links(app), node.id);
    const followed = (dl.cfg.lists ?? []).filter((l) => listSrc(l.url, l.platform) || l.src);
    const isLinked = (src) => current.some((l) => l.src === src);
    const row = (l) => {
      const src = l.src ?? listSrc(l.url, l.platform);
      return h('div.plink-row', {},
        l.cover ? h('img.plink-cover', { src: l.cover, alt: '' }) : h('span.plink-cover'),
        h('span.plink-name', {}, l.name || l.url, h('small.dim', {}, ` · ${platformName(l.platform)}`)),
        isLinked(src)
          ? h('button.dbtn.small', { onclick: () => { unlink(app, src, node.id); render(mine); } }, tx('Unlink'))
          : h('button.dbtn.small.primary', { onclick: async () => { const n = await link(app, l, node.id); toast(n ? tx`Linked: ${n} track(s) already downloaded from it joined "${node.name}"` : tx`Linked to "${node.name}"`, 4000); render(mine); } }, tx('Link')));
    };
    const url = h('input.text', { placeholder: tx('Or paste a Spotify / Deezer playlist link'), spellcheck: false });
    const addUrl = async () => {
      const u = url.value.trim();
      if (!listSrc(u)) { toast(tx('This is not a Spotify or Deezer playlist link')); return; }
      render(mine, tx('Reading the playlist…'));
      try {
        const r = await dl.catalogRead(u);
        await link(app, { url: u, name: r.name, platform: /deezer|dzr\./i.test(u) ? 'deezer' : 'spotify' }, node.id);
        toast(tx`Linked to "${node.name}"`);
        render(mine);
      } catch (err) { render(mine, errText(err)); }
    };
    url.addEventListener('keydown', (e) => { if (e.key === 'Enter') addUrl(); });
    const extra = (mine ?? []).filter((p) => !followed.some((l) => l.url === p.url)).map((p) => ({ ...p, platform: 'spotify' }));
    body.replaceChildren(
      h('p.dim', {}, tx`Every track you download from the linked playlist(s) also goes into "${node.name}". The tracks already downloaded from it join now.`),
      current.length ? h('div', {}, h('h4', {}, tx('Linked')), ...current.map((l) => row({ ...l }))) : '',
      h('h4', {}, tx('Your followed playlists')),
      followed.length ? h('div', {}, ...followed.filter((l) => !isLinked(l.src ?? listSrc(l.url, l.platform))).map(row)) : h('p.dim', {}, tx('None yet (★ in the download window).')),
      mine ? h('div', {}, h('h4', {}, tx('My Spotify playlists')), ...extra.map(row)) : h('button.dbtn.small', {
        onclick: async () => {
          render(null, tx('Reading your Spotify playlists…'));
          try { render(await window.rb.spotify.myPlaylists()); } catch (err) { render(null, errText(err)); }
        },
      }, tx('Show my Spotify playlists')),
      h('div.frow', {}, url, h('button.dbtn.small', { onclick: addUrl }, tx('Link'))),
      status ? h('p.dim', {}, status) : '');
  };
  render();
  await modal(tx`Link "${node.name}" to a Spotify / Deezer playlist`, body, [{ label: tx('Close'), value: true, primary: true }]);
  app.browser?.renderTree?.();
}

/** From the download window: choose the collection playlist(s) for an online list. */
export async function openLinkFromList(app, list) {
  const lib = app.library;
  const src = list.src ?? listSrc(list.url, list.platform);
  if (!src) { toast(tx('This is not a Spotify or Deezer playlist link')); return; }
  const linkedNow = new Set(linkedPlaylists(links(app), src));
  const boxes = lib.playlistList().map((p) => ({ p, box: h('input', { type: 'checkbox', checked: linkedNow.has(p.id) }) }));
  const newName = h('input.text', { value: list.name ?? '', spellcheck: false });
  const newBox = h('input', { type: 'checkbox' });
  const body = h('div.plink', {},
    h('p.dim', {}, tx`Every track you download from "${list.name}" also goes into the playlists ticked here (both ways: the playlist shows it on its right-click).`),
    h('div.plink-list', {}, boxes.length ? boxes.map(({ p, box }) => h('label.plink-row', {}, box, h('span.plink-name', {}, p.label))) : h('p.dim', {}, tx('No playlist in your collection yet.'))),
    h('label.plink-row', {}, newBox, h('span', {}, tx('A new playlist: ')), newName));
  const ok = await modal(tx`Link "${list.name}" to playlists of your collection`, body, [{ label: tx('Save'), value: true, primary: true }, { label: tx('Cancel'), value: null }]);
  if (!ok) return;
  const want = new Set(boxes.filter((b) => b.box.checked).map((b) => b.p.id));
  if (newBox.checked && newName.value.trim()) want.add(lib.createNode('playlist', newName.value.trim()).id);
  let joined = 0;
  for (const id of want) if (!linkedNow.has(id)) joined += await link(app, { ...list, src }, id);
  for (const id of linkedNow) if (!want.has(id)) unlink(app, src, id);
  toast(want.size ? tx`"${list.name}" is linked to ${want.size} playlist(s)${joined ? tx`, ${joined} track(s) already downloaded joined` : ''}` : tx`"${list.name}" is no longer linked`, 4500);
  app.browser?.renderTree?.();
}

/** The 🔗 button of an online list in the download window (shows how many playlists it feeds). */
export function linkButton(app, list, after = () => {}) {
  const src = list.src ?? listSrc(list.url, list.platform);
  if (!src) return '';
  const n = linkedPlaylists(links(app), src).length;
  return h(`button.dbtn.small${n ? '.on' : ''}`, {
    title: n ? tx`Linked to ${n} playlist(s) of your collection: its downloads go there too. Click to change.` : tx('Link to playlists of your collection: every track downloaded from it goes there too'),
    onclick: async (e) => { e.stopPropagation(); await openLinkFromList(app, list); after(); },
  }, n ? `🔗 ${n}` : '🔗');
}
