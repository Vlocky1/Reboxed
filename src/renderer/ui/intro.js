// The launch intro: the logo lights up, then the interface slides into place (about 1.5 s, a click skips it).
// Only with Preferences > Appearance > Animations = Full.
import { h } from './dom.js';

export function playIntro() {
  if (document.querySelector('.intro')) return null;
  const el = h('div.intro', { 'aria-hidden': 'true' },
    h('div.intro-glow'),
    h('div.intro-stage', {},
      h('div.intro-ring'), h('div.intro-ring.r2'),
      h('img.intro-logo', { src: 'assets/logo.svg', alt: '' })),
    h('div.intro-word', {}, 're', h('b', {}, 'box'), 'ed'),
    h('div.intro-bar', {}, h('i')));
  const timers = [];
  const end = () => {
    timers.forEach(clearTimeout);
    el.classList.add('out');
    document.body.classList.add('intro-reveal');
    setTimeout(() => el.remove(), 450);
    setTimeout(() => document.body.classList.remove('intro-reveal'), 1300);
  };
  el.addEventListener('pointerdown', end, { once: true });
  document.body.append(el);
  timers.push(setTimeout(end, 1150));
  return el;
}
