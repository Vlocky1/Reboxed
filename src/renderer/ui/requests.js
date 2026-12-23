// REQUESTS: the public asks for tracks on the website, here they are listed, downloaded and played.
import { errText, tx } from '../../shared/i18n.js';
import { qrCode } from '../../shared/qr.js';
import { confirmDialog, contextMenu, h, modal, promptText, toast } from './dom.js';
import { icon } from './icons.js';

/** What the tool calls: replaced by the self-test. */
export const requestsApi = { state: () => window.rb.requests.state(), start: () => window.rb.requests.start(), stop: () => window.rb.requests.stop(), set: (o) => window.rb.requests.set(o), send: (m) => window.rb.requests.send(m) };
const WHY = { lost: tx('No connection: trying again…'), soon: tx('The request site is not open yet.'), elsewhere: tx('The session was started on another computer.'), bad: tx('The room could not be opened.') };

export function qrImage(text, side) {
  const m = qrCode(text); const n = m.length + 8; const c = h('canvas.rq-qr', { width: n * 8, height: n * 8, style: { width: `${side}px`, height: `${side}px` } }); const g = c.getContext('2d');
  g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.fillStyle = '#000';
  m.forEach((row, y) => row.forEach((dark, x) => { if (dark) g.fillRect((x + 4) * 8, (y + 4) * 8, 8, 8); }));
  return c;
}

export class RequestsTool {
  constructor(app) {
    this.app = app; this.s = { on: false, live: false, list: [], guests: 0 }; this.jobs = new Map(); this.body = null;
    this.badge = h('span.dl-badge.new', { hidden: true }); this.seen = new Set();
    window.rb.requests?.onChange((s) => this.update(s));
    app.library.addEventListener('change', (e) => { if (this.body && ['track', 'tracks'].includes(e.detail.kind)) this.paintSoon(); });
    app.downloads.listeners.add(() => { if (this.body) this.paintSoon(); });
  }

  paintSoon() { this.soon ??= setTimeout(() => { this.soon = null; this.paint(); }, 200); }

  update(s) {
    this.s = s; if (this.body) s.list.forEach((i) => this.seen.add(i.key));
    const n = s.list.filter((i) => i.status === 'new' && !this.seen.has(i.key)).length;
    this.badge.textContent = String(n); this.badge.hidden = !n;
    this.app.requestsBtn?.classList.toggle('on', s.on); this.paintSoon();
  }

  async open() {
    this.update(await requestsApi.state());
    this.body = h('div.rq'); this.update(this.s); this.paint();
    await modal(tx('Track requests'), this.body, [{ label: tx('Close'), primary: true, value: true }]);
    this.body = null;
  }

  paint() {
    const { body, s } = this; if (!body || body.contains(document.activeElement) && document.activeElement.matches('input')) return;
    const at = body.querySelector('.rq-list')?.scrollTop ?? 0;
    body.replaceChildren(s.on ? this.room() : this.start(), s.on || s.list.length ? this.requests() : h('span', { hidden: true }));
    const list = body.querySelector('.rq-list'); if (list) list.scrollTop = at;
  }

  start() {
    const name = h('input.text', { value: this.s.name ?? '', maxLength: 40, placeholder: tx('Your DJ name, or the party'), spellcheck: false, onkeydown: (e) => { e.stopPropagation(); if (e.key === 'Enter') go.click(); } });
    const go = h('button.dbtn.dlc-primary.rq-go', { onclick: async () => { go.disabled = true; try { await requestsApi.set({ name: name.value }); name.blur(); this.update(await requestsApi.start()); } catch (err) { toast(errText(err)); } go.disabled = false; this.paint(); } }, icon('play'), tx('Start the session'));
    return h('div.rq-start', {}, h('p', {}, tx('The public scans a code, looks for a track and sends it to you. Until you start, the site says that no session is running.')),
      h('div.frow', {}, name, go), this.s.error ? h('p.rq-why', {}, WHY[this.s.error] ?? this.s.error) : null);
  }

  room() {
    const s = this.s; const big = () => modal(s.name || tx('Track requests'), h('div.rq-big', {}, qrImage(s.link, Math.min(innerHeight - 260, 620)), h('p', {}, s.page), h('p', {}, tx`Room ${s.code} · password ${s.password}`)), [{ label: tx('Close'), primary: true, value: true }]);
    return h('div.rq-room', {},
      h('button.rq-qrbtn', { title: tx('Show it large'), onclick: big }, qrImage(s.link, 148)),
      h('div.rq-info', {},
        h('div', {}, h(`i.rq-dot${s.live ? '.live' : ''}`), s.live ? tx`Session running · ${s.guests} visitor(s)` : WHY[s.error] ?? tx('Opening the room…')),
        h('dl', {}, h('dt', {}, tx('Site')), h('dd', {}, s.page), h('dt', {}, tx('Room code')), h('dd.rq-code', {}, s.code), h('dt', {}, tx('Password')), h('dd.rq-code', {}, s.password)),
        h('div.frow', {},
          h('button.dbtn.small', { onclick: () => navigator.clipboard.writeText(s.link).then(() => toast(tx('Link copied'))) }, tx('Copy the link')),
          h('button.dbtn.small', { onclick: async () => { const p = await promptText(tx('Password (4 to 20 letters or digits)'), s.password); if (p === null) return; if (!/^[A-Za-z0-9]{4,20}$/.test(p)) { toast(tx('4 to 20 letters or digits, without accents')); return; } this.update(await requestsApi.set({ password: p })); } }, tx('Change the password')),
          h('button.dbtn.small', { onclick: async () => this.update(await requestsApi.stop()) }, tx('End the session')))));
  }

  /** As the downloads take a catalogue track; kept, with what was found for it. */
  track(i) { let t = this.jobs.get(i.key); if (!t) { t = { title: i.title, artist: i.artist, duration: i.duration, album: i.album, cover: i.cover, coverLarge: i.cover, status: 'waiting' }; this.jobs.set(i.key, t); } t.own = undefined; return t; }

  async download(i) { const t = this.track(i); if (['searching'].includes(t.status)) return; const d = this.app.downloads; await d.findOne(t, { name: tx('Requests'), src: 'requests' }, { addToPlaylist: true }); if (t.status === 'none') toast(tx`Not found: ${t.artist} – ${t.title}`); if (t.status === 'error') toast(t.error); this.paintSoon(); }

  action(i) {
    const d = this.app.downloads; const t = this.track(i); const own = d.ownedCatalog(t); const job = t.match && d.jobs.get(t.match.id);
    if (own?.sure) return h('button.dbtn.small', { title: d.ownedLabel(own, i.duration), onclick: () => { this.app.browser.showTrack(own.id); document.querySelector('.overlay:has(.rq) .dialog-buttons button')?.click(); } }, tx('In your collection'));
    if (t.status === 'searching') return h('span.dim', {}, tx('Searching…'));
    if (job && ['queued', 'starting', 'downloading', 'converting'].includes(job.state)) return h('span.dim', {}, `${Math.round(job.pct ?? 0)} %`);
    return h('button.dbtn.small.dlc-get', { onclick: () => this.download(i) }, icon('download'), tx('Download'));
  }

  requests() {
    const s = this.s; const rank = { new: 0, yes: 0, played: 1 }; const list = [...s.list].sort((a, b) => rank[a.status] - rank[b.status] || b.votes - a.votes || a.at - b.at);
    const send = (m) => { if (s.on) requestsApi.send(m); else if (m.t === 'remove') { this.update({ ...s, list: s.list.filter((x) => x.key !== m.key) }); } };
    return h('div.rq-list', {}, list.length ? list.map((i) => h(`div.rq-row${i.status === 'played' ? '.played' : ''}`, {},
      h('b.rq-votes', { title: tx('Votes') }, String(i.votes)), i.cover ? h('img', { src: i.cover, alt: '', loading: 'lazy' }) : h('span.rq-nocover'),
      h('div.rq-name', {}, h('b', {}, i.title), h('small', {}, i.artist)), this.action(i),
      s.on ? h('button.dbtn.small', { title: tx('More'), onclick: (e) => { const r = e.currentTarget.getBoundingClientRect(); contextMenu(r.left, r.bottom, [
        { label: tx('Played'), checked: i.status === 'played', action: () => send({ t: 'status', key: i.key, status: i.status === 'played' ? 'new' : 'played' }) },
        { label: tx('Remove'), action: () => send({ t: 'remove', key: i.key }) }, '-',
        { label: tx('Block who asked'), hint: tx('Their requests go away and they can send no more in this session'), action: async () => { if (await confirmDialog(tx('Block who asked'), tx('Their requests go away and they can send no more in this session'))) send({ t: 'block', key: i.key }); } }]); } }, '⋯')
        : h('button.dbtn.small', { title: tx('Remove'), onclick: () => send({ t: 'remove', key: i.key }) }, '×'))) : h('p.dim', {}, tx('No request yet. Show the code to the public.')));
  }
}
