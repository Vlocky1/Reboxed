// The bell of the top bar: what happened while the DJ was busy (an update, new releases, a long job
// that ended). Never a window that opens by itself: a faint blue halo, and the list on a click.
import { tx } from '../../shared/i18n.js';
import { h, openWiki } from './dom.js';
import { icon } from './icons.js';

const KEPT = 30;
const STORE = 'reboxed.notices';
/** Subjects that stay true for days: said again only when the words change. */
const STANDING = new Set(['update', 'feeds', 'beta']);

/** What a click on a notice opens. Kept by name: the list outlives the session. */
const GOES = {
  update: (app) => app.updatePill.click(),
  feeds: (app) => app.downloads.open('feeds'),
  downloads: (app) => app.downloads.open('search'),
  fake320: (app) => app.browser.select('fake320'),
  stems: (app) => app.stemStatus.click(),
  about: (app) => app.openSettings('about'),
  wiki: () => openWiki(),
};

/** A new notice on top; the same subject (key) said again takes the place of the old one. Pure. */
export function addNotice(list, { key, text, go = null, at }) {
  const before = list.find((n) => n.key === key);
  if (before?.text === text && (STANDING.has(key) || !before.read)) return list; // already said
  return [{ key, text, go, at, read: false }, ...list.filter((n) => n.key !== key)].slice(0, KEPT);
}

const when = (at) => {
  const d = new Date(at);
  return d.toDateString() === new Date().toDateString() ? d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : d.toLocaleDateString([], { day: 'numeric', month: 'short' });
};

export class Notices {
  constructor(app) {
    this.app = app;
    try { this.list = JSON.parse(localStorage.getItem(STORE) ?? '[]').filter((n) => n?.key && n.text); } catch { this.list = []; }
    this.btn = h('button.lbtn.bell', { title: tx('Notifications'), 'aria-label': tx('Notifications'), onclick: () => this.toggle() }, icon('bell'));
    this.paint();
  }

  get unread() { return this.list.filter((n) => !n.read).length; }

  /** @param {string} key subject @param {string} text @param {keyof GOES | null} go what a click opens */
  add(key, text, go = null) {
    const next = addNotice(this.list, { key, text, go, at: Date.now() });
    if (next === this.list) return;
    this.list = next;
    if (this.panel) this.read();
    this.keep();
  }

  /** No longer true (updated since, releases seen). */
  drop(key) {
    if (!this.list.some((n) => n.key === key)) return;
    this.list = this.list.filter((n) => n.key !== key);
    this.keep();
  }

  read() { this.list.forEach((n) => { n.read = true; }); }

  keep() { try { localStorage.setItem(STORE, JSON.stringify(this.list)); } catch { /* no room: this session only */ } this.paint(); }

  paint() {
    this.btn.classList.toggle('unread', this.unread > 0);
    this.btn.title = this.unread ? tx`Notifications (${this.unread} new)` : tx('Notifications');
    if (this.panel) this.fill();
  }

  toggle() { if (this.panel) this.close(); else this.open(); }

  open() {
    const fresh = new Set(this.list.filter((n) => !n.read));
    this.fresh = fresh;
    this.panel = h('div.bell-panel', { role: 'dialog', 'aria-label': tx('Notifications') });
    document.body.append(this.panel);
    this.read(); this.keep();
    const r = this.btn.getBoundingClientRect();
    this.panel.style.top = `${r.bottom + 6}px`;
    this.panel.style.right = `${Math.max(6, innerWidth - r.right - 60)}px`;
    this.away = (e) => { if (e.type === 'keydown' ? e.key === 'Escape' : !this.panel.contains(e.target) && !this.btn.contains(e.target)) this.close(); };
    addEventListener('pointerdown', this.away, true); addEventListener('keydown', this.away, true);
  }

  close() {
    this.panel?.remove(); this.panel = null; this.fresh = null;
    removeEventListener('pointerdown', this.away, true); removeEventListener('keydown', this.away, true);
  }

  fill() {
    const row = (n) => h(`button.bell-row${this.fresh?.has(n) ? '.fresh' : ''}`, { onclick: () => { this.close(); GOES[n.go]?.(this.app); } }, h('span.bell-text', {}, n.text), h('span.bell-when', {}, when(n.at)));
    this.panel.replaceChildren(
      h('div.bell-head', {}, h('b', {}, tx('Notifications')), this.list.length ? h('button.dbtn.small', { onclick: () => { this.list = []; this.keep(); } }, tx('Clear')) : ''),
      h('div.bell-list', {}, this.list.length ? this.list.map(row) : h('p.dim', {}, tx('Nothing new.'))));
  }
}
