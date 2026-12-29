// The top bar always holds on one line: when it is short of room it gives up, in order, the title of
// the track at the stems, the words of the buttons, then the meters.
const STEPS = ['', 'fit-1', 'fit-2', 'fit-3'];

/** @param {HTMLElement} bar */
export function fitBar(bar) {
  let asked = 0; let last = '';
  const parts = [...bar.children];
  // summed by hand: the light that runs under the bar counts in its scrollWidth
  const roomy = () => {
    const cs = getComputedStyle(bar);
    return parts.reduce((n, p) => n + p.offsetWidth, 0) + parseFloat(cs.columnGap) * (parts.length - 1) + parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight) <= bar.clientWidth;
  };
  const fit = () => {
    asked = 0;
    if (!bar.clientWidth) return;
    for (const step of STEPS) {
      bar.classList.remove(...STEPS.filter(Boolean));
      if (step) bar.classList.add(step);
      last = step;
      if (roomy()) break;
    }
  };
  const ask = () => { asked ||= requestAnimationFrame(fit); };
  const watch = new ResizeObserver(ask);
  watch.observe(bar); parts.forEach((p) => watch.observe(p));
  document.fonts?.ready.then(ask);
  return { fit, get step() { return last; } };
}
