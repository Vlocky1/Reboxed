// The stem queue (click the STEMS status in the top bar): what is being separated, what waits, in
// which order. Waiting tracks can be sorted, dragged into another order, sent first or removed; the
// running one can be stopped. The window follows the queue live (app.stemQueueView).
import { h, fmtTime, modal } from './dom.js';
import { tx } from '../../shared/i18n.js';

const SORTS = {
  added: [tx('Order asked'), (a, b) => a.job.added - b.job.added],
  title: [tx('Title'), (a, b) => (a.t.title ?? '').localeCompare(b.t.title ?? '')],
  artist: [tx('Artist'), (a, b) => (a.t.artist ?? '').localeCompare(b.t.artist ?? '') || (a.t.title ?? '').localeCompare(b.t.title ?? '')],
  bpm: ['BPM', (a, b) => (a.t.bpm ?? 0) - (b.t.bpm ?? 0)],
  short: [tx('Shortest first'), (a, b) => (a.t.duration ?? 0) - (b.t.duration ?? 0)],
  hq: [tx('FAST before HQ'), (a, b) => (a.job.quality === 'hq') - (b.job.quality === 'hq')],
};

export function openStemQueue(app) {
  if (app.stemQueueView) return;
  const list = h('div.sq-list');
  const sort = h('select', { title: tx('Sort the waiting tracks once (you can still drag them after)') },
    h('option', { value: '' }, tx('Sort by…')), ...Object.entries(SORTS).map(([k, [label]]) => h('option', { value: k }, label)));
  sort.onchange = () => {
    const by = SORTS[sort.value]?.[1];
    sort.value = '';
    if (!by) return;
    const items = app.stemOrder.map((id) => ({ id, t: app.library.get(id) ?? {}, job: app.stemJobs.get(id) ?? { added: 0 } }));
    app.reorderStems(items.sort(by).map((x) => x.id));
  };
  const clear = h('button.dbtn', { title: tx('Remove every waiting track (the one running goes on)'), onclick: () => [...app.stemOrder].forEach((id) => app.removeStemJob(id)) }, tx('Clear the queue'));
  const head = h('div.sq-head', {}, sort, h('span.grow'), clear);
  let dragged = null;

  const row = (id, job, place) => {
    const t = app.library.get(id) ?? { title: id };
    const pct = job.total > 1 ? Math.round((job.done / job.total) * 100) : 0;
    const waiting = place >= 0;
    const what = job.state === 'running' ? (job.saving ? tx`Saving ${pct}%` : `${pct}%`) : job.state === 'queued' ? '' : tx('next');
    const el = h(`div.sq-row${job.state === 'running' ? '.run' : ''}${waiting ? '.wait' : ''}`, {
      draggable: waiting, dataset: { id },
      title: waiting ? tx('Drag to change the order') : '',
      style: job.state === 'running' ? { '--p': `${pct}%` } : {},
    },
      h('span.sq-n', {}, waiting ? String(place + 1) : job.state === 'running' ? '▶' : '•'),
      h('span.sq-q', {}, job.quality.toUpperCase()),
      h('span.sq-t', {}, h('b', {}, t.title ?? ''), t.artist ? h('small', {}, ` · ${t.artist}`) : ''),
      h('span.sq-d', {}, t.duration ? fmtTime(t.duration) : ''),
      h('span.sq-s', {}, what),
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
    }
    return el;
  };

  const view = {
    render() {
      if (dragged) return; // not while a row is held
      const busy = [...app.stemJobs.entries()].filter(([id]) => !app.stemOrder.includes(id))
        .sort(([, a], [, b]) => (b.state === 'running') - (a.state === 'running'));
      const rows = [...busy.map(([id, job]) => row(id, job, -1)), ...app.stemOrder.map((id, i) => row(id, app.stemJobs.get(id), i)).filter(Boolean)];
      list.replaceChildren(...(rows.length ? rows : [h('p.dim', {}, tx('Nothing to separate. Right-click tracks › Separate stems, or STEMS on a deck.'))]));
      clear.disabled = !app.stemOrder.length;
      sort.disabled = app.stemOrder.length < 2;
    },
  };
  app.stemQueueView = view;
  view.render();
  modal(tx('Stem queue'), h('div.stem-queue', {}, head, list,
    h('p.dim.sq-help', {}, tx('A deck asking for stems goes first. The next track is already being prepared: it keeps its place.'))), [{ label: tx('Close'), value: null, primary: true }])
    .then(() => { app.stemQueueView = null; });
}
