// The list of effects shown over the page while a controller's button goes through it: where the choice
// is, what comes before and after. One list at a time; it leaves by itself after the last press.
import { h } from './dom.js';

const STAYS_MS = 2500;
let box = null;
let timer = 0;

/**
 * @param {string} title 'BEAT FX', 'COLOR FX'
 * @param {string[]} ids every effect, in the order the button follows
 * @param {string} current the one chosen now
 * @param {string} [hint] one line under the list
 */
export function showFxList(title, ids, current, hint = '') {
  box?.remove();
  box = h('div.fx-list', { role: 'status' },
    h('div.fx-list-head', {}, h('span', {}, title), h('span.fx-list-pos', {}, `${ids.indexOf(current) + 1} / ${ids.length}`)),
    h('div.fx-list-rows', {}, ids.map((id) => h(`div.fx-list-row${id === current ? '.on' : ''}`, {}, id))),
    hint ? h('div.fx-list-hint', {}, hint) : null);
  document.body.append(box);
  clearTimeout(timer);
  timer = setTimeout(() => { box?.remove(); box = null; }, STAYS_MS);
}
