// The cover in the track information: shown, changed by hand (a picture of the computer, pasted or
// dropped), looked for online, or taken off. Kept when the window is saved.
import { errText, tx } from '../../shared/i18n.js';
import { mediaUrl } from '../analysis/analyzer.js';
import { h } from './dom.js';
import { coversApi } from './covers.js';

const SIDE = 600;
/** Any picture the app can open -> a square-ish JPEG, as bytes. */
export async function pictureBytes(file) {
  const img = await createImageBitmap(file); const k = Math.min(1, SIDE / Math.max(img.width, img.height));
  const c = new OffscreenCanvas(Math.max(1, Math.round(img.width * k)), Math.max(1, Math.round(img.height * k)));
  const g = c.getContext('2d'); g.fillStyle = '#000'; g.fillRect(0, 0, c.width, c.height); g.drawImage(img, 0, 0, c.width, c.height); img.close();
  return new Uint8Array(await (await c.convertToBlob({ type: 'image/jpeg', quality: 0.9 })).arrayBuffer());
}

/**
 * `cover.artwork` is what to keep: null = as it was, '' = none, an address, or the bytes of a picture.
 * @returns {{el: HTMLElement, cover: {artwork: any}}}
 */
export function coverPanel(t, words) {
  let value = null; let shown = null;
  const pic = h('div.cov-pic'); const status = h('small.ti-hint'); const found = h('div.cov-found', { hidden: true });
  const file = h('input', { type: 'file', accept: 'image/*', hidden: true, onchange: () => { if (file.files[0]) use(file.files[0]); file.value = ''; } });
  const remove = h('button.dbtn.small', { type: 'button', onclick: () => set('') }, tx('Remove'));
  const paint = () => {
    const src = value === null ? (t.artwork ? mediaUrl(t.artwork) : '') : value === '' ? '' : typeof value === 'string' ? value : shown;
    pic.replaceChildren(src ? h('img', { src, alt: '' }) : h('span.dim', {}, tx('No cover'))); remove.disabled = !src;
    status.textContent = value === null ? tx('You can also drop or paste (Ctrl+V) a picture here.') : tx('Press Save to keep it.');
  };
  const set = (v) => { if (shown) URL.revokeObjectURL(shown); shown = v instanceof Uint8Array ? URL.createObjectURL(new Blob([v], { type: 'image/jpeg' })) : null; value = v; paint(); };
  const use = async (f) => { try { set(await pictureBytes(f)); } catch { status.textContent = tx('This file is not a picture that can be read.'); } };
  const pictureIn = (data) => [...(data?.files ?? [])].find((f) => f.type.startsWith('image/'));
  let seq = 0;
  const search = async () => {
    const me = ++seq; const q = words(); found.hidden = false; found.replaceChildren(h('span.dim', {}, tx('Searching the covers…')));
    const sources = ['deezer', 'itunes', ...(await coversApi.spotify() ? ['spotify'] : [])]; const seen = new Set(); const imgs = []; const faults = [];
    await Promise.all(sources.map(async (s) => {
      try {
        for (const c of (await coversApi.lookup(q, s)).candidates ?? []) {
          if (!c.artworkUrl || seen.has(c.artworkUrl)) continue; seen.add(c.artworkUrl);
          imgs.push(h('button', { type: 'button', title: `${c.artist} — ${c.title} · ${c.album} (${coversApi.names[s]})`, onclick: () => set(c.artworkUrl) }, h('img', { src: c.thumbUrl || c.artworkUrl, alt: '' })));
        }
      } catch (err) { faults.push(`${coversApi.names[s]}: ${errText(err)}`); }
      if (me === seq && imgs.length) found.replaceChildren(...imgs);
    }));
    if (me === seq && !imgs.length) found.replaceChildren(h('span.dim', {}, faults[0] ?? tx('No cover found. Check the title and the artist, or choose a picture.')));
  };
  const el = h('div.cov', { tabIndex: 0, ondragover: (e) => { e.preventDefault(); e.stopPropagation(); }, ondrop: (e) => { e.preventDefault(); e.stopPropagation(); const f = pictureIn(e.dataTransfer); if (f) use(f); },
  }, pic, h('div.cov-side', {}, h('div.frow', {},
    h('button.dbtn.small', { type: 'button', onclick: () => file.click() }, tx('Choose a picture…')),
    h('button.dbtn.small', { type: 'button', onclick: search }, tx('Search a cover')), remove), status, found), file);
  const onPaste = (e) => { if (!el.isConnected) { document.removeEventListener('paste', onPaste); return; } const f = pictureIn(e.clipboardData); if (f) { e.preventDefault(); use(f); } };
  document.addEventListener('paste', onPaste);
  paint();
  return { el, cover: { get artwork() { return value; }, set artwork(v) { set(v); } } };
}
