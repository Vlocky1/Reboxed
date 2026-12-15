// The launch intro: shown as soon as Reboxed starts (in place of "Loading…"). The logo draws itself, the intro
// stays until the app is ready (at least 1.75 s), then the interface slides into place. A click skips it.
// Only Preferences > Appearance > Launch animation turns it off; the choice is also kept in localStorage
// so it is known before the library loads.
import { h } from './dom.js';

const KEY = 'reboxed.intro';
export const introWanted = () => localStorage.getItem(KEY) !== '0';
export const rememberIntro = (on) => localStorage.setItem(KEY, on ? '1' : '0');

export function playIntro({ ready = Promise.resolve(), minMs = 1750 } = {}) {
  if (document.querySelector('.intro')) return null;
  const el = h('div.intro', { 'aria-hidden': 'true' },
    h('div.intro-glow'),
    h('div.intro-stage', {},
      h('div.intro-ring'), h('div.intro-ring.r2'),
      h('img.intro-logo', { src: 'assets/logo-anim.svg', alt: '' })),
    h('div.intro-word', {}, 're', h('b', {}, 'box'), 'ed'),
    h('div.intro-bar', {}, h('i')));
  const timers = [];
  let done = false;
  const end = () => {
    if (done) return;
    done = true;
    timers.forEach(clearTimeout);
    el.classList.add('out');
    document.body.classList.add('intro-reveal');
    setTimeout(() => el.remove(), 450);
    setTimeout(() => document.body.classList.remove('intro-reveal'), 1300);
  };
  el.end = end;
  el.addEventListener('pointerdown', end, { once: true });
  document.body.append(el);
  const min = new Promise((r) => timers.push(setTimeout(r, minMs)));
  timers.push(setTimeout(() => el.classList.add('wait'), minMs)); // still loading: the bar breathes
  Promise.all([min, Promise.resolve(ready).catch(() => {})]).then(end);
  return el;
}
