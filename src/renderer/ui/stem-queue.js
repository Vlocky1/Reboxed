// The stem queue (click the STEMS status in the top bar): what is being separated, what waits, in
// which order. Waiting tracks can be sorted, dragged into another order, sent first or removed; the
// running one can be stopped. The window follows the queue live (app.stemQueueView). On top, the stems
// of the whole list in the background (app.stemBatch): started, paused and stopped from here.
import { h, fmtTime, modal, put } from './dom.js';
import { icon } from './icons.js';
import { tx } from '../../shared/i18n.js';
import { ENGINE_NAMES } from '../../shared/stem-engines.js';
import { longTime } from '../../shared/stem-batch.js';

const SORTS = {
  added: [tx('Order asked'), (a, b) => a.job.added - b.job.added],
  title: [tx('Title'), (a, b) => (a.t.title ?? '').localeCompare(b.t.title ?? '')],
  artist: [tx('Artist'), (a, b) => (a.t.artist ?? '').localeCompare(b.t.artist ?? '') || (a.t.title ?? '').localeCompare(b.t.title ?? '')],
  bpm: ['BPM', (a, b) => (a.t.bpm ?? 0) - (b.t.bpm ?? 0)],
  short: [tx('Shortest first'), (a, b) => (a.t.duration ?? 0) - (b.t.duration ?? 0)],
  hq: [tx('FAST before HQ'), (a, b) => (a.job.quality === 'hq') - (b.job.quality === 'hq')],
};

const gb = (bytes) => (bytes / 1e9 < 10 ? (bytes / 1e9).toFixed(1) : String(Math.round(bytes / 1e9)));

/**
 * Before the stems of a whole list: how many tracks, with which method, how long, how big.
 * @param {string[]|null} ids track ids in the order of the list; null: the whole collection
 */
export async function askStemBatch(app, ids = null) {
  const { stemBatch, library } = app;
  const plan = await stemBatch.plan(ids);
  const n = plan.todo.length;
  const done = library.all().some((t) => t.stems);
  const out = [
    plan.missing ? tx`${plan.missing} file(s) not found` : '',
    plan.long ? tx`${plan.long} mix(es) over 20 minutes` : '',
  ].filter(Boolean).join(' · ');
  const tight = plan.free !== null && plan.free < plan.bytes + 1e9;
  const wait = h('input', { type: 'checkbox', checked: !!library.settings.stemsWaitDecks, onchange: (e) => library.setSetting('stemsWaitDecks', e.target.checked) });
  const where = ids ? tx`This list (${plan.total} tracks)` : tx`The whole collection (${plan.total} tracks)`;
  const body = (close) => h('div.stem-ask', {},
    h('p', {}, n ? tx`${n} track(s) to do, one after the other, in the background. You can go on mixing: a deck that asks for its stems goes first.`
      : plan.missing && plan.missing === plan.total ? tx('The files of these tracks are not found (drive unplugged?).')
        : tx('Every track here has its stems. Those made before 1.58.2 can be checked, and made again when they have a fault.')),
    h('div.form-grid', {},
      h('label', {}, tx('Tracks')), h('span', {}, where),
      h('label', {}, tx('Method')), h('span', {}, h('b', {}, plan.quality.toUpperCase()), ` · ${ENGINE_NAMES[plan.engine] ?? plan.engine} `,
        h('button.dbtn.small', { onclick: () => { close(null); app.openSettings('stems'); } }, tx('Change…'))),
      ...(n ? [
        h('label', {}, tx('Time')), h('span', {}, plan.speed ? tx`about ${longTime(plan.seconds / plan.speed)}` : tx('shown after the first track')),
        h('label', {}, tx('Room')), h(`span${tight ? '.warn' : ''}`, {}, plan.free === null ? tx`about ${gb(plan.bytes)} GB` : tx`about ${gb(plan.bytes)} GB, ${gb(plan.free)} GB free`,
          tight ? h('small', {}, tx('Not enough for all of them: it stops before the drive is full.')) : null)] : []),
      ...(out ? [h('label', {}, tx('Left out')), h('span', {}, out)] : []),
      h('label', {}, ''), h('label.check', {}, wait, tx('Wait while a deck plays'))));
  const can = n || (done && plan.missing < plan.total);
  const go = await modal(tx('Analyze the stems'), body, [
    ...(can ? [{ label: n ? tx('Start') : tx('Check them'), value: true, primary: true }] : []), { label: tx('Cancel'), value: null }]);
  if (go) stemBatch.start(ids);
}

/** The run over the whole list: where it is, pause, stop. */
function batchBar(app) {
  const { stemBatch } = app;
  const text = h('span.sb-text');
  const bar = h('i');
  const hold = h('button.dbtn.small', { onclick: () => (stemBatch.job?.paused ? stemBatch.resume() : stemBatch.pause()) });
  const stop = h('button.dbtn.small', { title: tx('Forget the rest: the stems already made stay'), onclick: () => stemBatch.stop() }, tx('Stop'));
  const start = h('button.dbtn.small', { onclick: () => askStemBatch(app, null) }, tx('Analyze the whole collection…'));
  const el = h('div.sb', {}, icon('wave'), text, h('span.sb-bar', {}, bar), hold, stop, start);
  const render = () => {
    const s = stemBatch.state();
    el.classList.toggle('idle', !s);
    for (const b of [hold, stop]) b.hidden = !s;
    start.hidden = !!s;
    if (!s) { put(text, tx('The stems of the whole collection can be made in the background')); return; }
    put(hold, s.paused ? tx('Go on') : tx('Pause'));
    bar.style.transform = `scaleX(${s.total ? s.made / s.total : 0})`;
    const how = s.why ?? (s.paused ? tx('Paused') : s.waits ? tx('Waiting: a deck plays') : s.eta !== null ? tx`about ${longTime(s.eta)} left` : '');
    put(text, [tx`${s.made} of ${s.total} tracks`, how, s.failed ? tx`${s.failed} could not be separated` : ''].filter(Boolean).join(' · '));
  };
  return { el, render };
}

export function openStemQueue(app) {
  if (app.stemQueueView) return;
  const list = h('div.sq-list');
  const batch = batchBar(app);
  const sort = h('select', { title: tx('Sort the waiting tracks once (you can still drag them after)') },
    h('option', { value: '' }, tx('Sort by…')), ...Object.entries(SORTS).map(([k, [label]]) => h('option', { value: k }, label)));
  sort.onchange = () => {
    const by = SORTS[sort.value]?.[1];
    sort.value = '';
    if (!by) return;
    const items = app.stemOrder.map((id) => ({ id, t: app.library.get(id) ?? {}, job: app.stemJobs.get(id) ?? { added: 0 } }));
    app.reorderStems(items.sort(by).map((x) => x.id));
  };
  const clear = h('button.dbtn', { title: tx('Remove every waiting track (the one running goes on)'), onclick: () => app.clearStemQueue() }, tx('Clear the queue'));
  const head = h('div.sq-head', {}, sort, h('span.grow'), clear);
  let dragged = null;
  let shown = null;      // what the rows show, their progress aside
  const live = new Map(); // track id -> {el, what}: the rows whose progress moves

  const progress = (id, job) => {
    const row = live.get(id);
    if (!row) return;
    const pct = job.total > 1 ? Math.round((job.done / job.total) * 100) : 0;
    put(row.what, job.state === 'running' ? (job.background && app.stemBatch.hushed ? tx('Paused') : job.saving ? tx`Saving ${pct}%` : `${pct}%`) : job.state === 'queued' ? '' : tx('next'));
    if (job.state === 'running') row.el.style.setProperty('--p', `${pct}%`);
  };

  const row = (id, job, place) => {
    const t = app.library.get(id) ?? { title: id };
    const waiting = place >= 0;
    const what = h('span.sq-s');
    const el = h(`div.sq-row${job.state === 'running' ? '.run' : ''}${waiting ? '.wait' : ''}`, {
      draggable: waiting, dataset: { id },
      title: waiting ? tx('Drag to change the order') : '',
    },
      h('span.sq-n', {}, waiting ? String(place + 1) : job.state === 'running' ? '▶' : '•'),
      h('span.sq-q', {}, job.quality.toUpperCase()),
      h('span.sq-t', {}, h('b', {}, t.title ?? ''), t.artist ? h('small', {}, ` · ${t.artist}`) : ''),
      h('span.sq-d', {}, t.duration ? fmtTime(t.duration) : ''),
      what,
      waiting && place > 0 ? h('button.dbtn.small', { title: tx('Do it next'), onclick: () => app.reorderStems([id]) }, '⤒') : h('span.sq-gap'),
      h('button.dbtn.small', { title: job.state === 'running' ? tx('Stop this separation') : tx('Remove from the queue'), onclick: () => app.removeStemJob(id) }, '✕'));
    if (waiting) {
      el.addEventListener('dragstart', (e) => { dragged = id; e.dataTransfer.effectAllowed = 'move'; el.classList.add('dragging'); });
      el.addEventListener('dragend', () => { dragged = null; el.classList.remove('dragging'); });
      el.addEventListener('dragover', (e) => { if (dragged && dragged !== id) { e.preventDefault(); el.classList.toggle('above', e.offsetY < el.offsetHeight / 2); el.classList.toggle('below', e.offsetY >= el.offsetHeight / 2); } });
      el.addEventListener('dragleave', () => el.classList.remove('above', 'below'));
      el.addEventListener('drop', (e) => {
        e.preventDefault();
        const after = el.classList.contains('below');
        el.classList.remove('above', 'below');
        if (!dragged || dragged === id) return;
        const order = app.stemOrder.filter((x) => x !== dragged);
        order.splice(order.indexOf(id) + (after ? 1 : 0), 0, dragged);
        app.reorderStems(order);
      });
    } else live.set(id, { el, what });
    return el;
  };

  const view = {
    render() {
      if (dragged) return; // not while a row is held
      const waiting = new Set(app.stemOrder);
      const busy = [...app.stemJobs.entries()].filter(([id]) => !waiting.has(id))
        .sort(([, a], [, b]) => (b.state === 'running') - (a.state === 'running'));
      // the rows are made again when the queue changes; a progress (8 times a second) is written in its row
      const now = JSON.stringify([busy.map(([id, j]) => [id, j.quality, j.state]), app.stemOrder.map((id) => [id, app.stemJobs.get(id)?.quality])]);
      if (now !== shown) {
        shown = now;
        live.clear();
        const rows = [...busy.map(([id, job]) => row(id, job, -1)), ...app.stemOrder.filter((id) => app.stemJobs.has(id)).map((id, i) => row(id, app.stemJobs.get(id), i))];
        list.replaceChildren(...(rows.length ? rows : [h('p.dim', {}, tx('Nothing to separate. Right-click tracks › Separate stems, or STEMS on a deck.'))]));
        clear.disabled = !app.stemOrder.length;
        sort.disabled = app.stemOrder.length < 2;
      }
      for (const [id, job] of busy) progress(id, job);
    },
    renderBatch: () => { batch.render(); view.render(); },
  };
  app.stemQueueView = view;
  view.renderBatch();
  modal(tx('Stem queue'), h('div.stem-queue', {}, batch.el, head, list,
    h('p.dim.sq-help', {}, tx('A deck asking for stems goes first. The next track is already being prepared: it keeps its place.'))), [{ label: tx('Close'), value: null, primary: true }])
    .then(() => { app.stemQueueView = null; });
}
