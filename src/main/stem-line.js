// Who has the stem engine. One job works at a time: first a deck that asks for its stems, then what was
// asked by hand, then the background (the whole collection). When someone more pressed arrives, the job
// at work stands aside at its next step and goes on after: nothing is done twice. Only one job stands
// aside at a time (each holds a whole track in memory).
// A job: {id, urgent?, background?, canHold?, ...}; the line adds `sent` (the engine has it), `holding`.

const rank = (j) => (j.urgent ? 0 : j.background ? 2 : 1);

export class StemLine {
  /** @param {{start: (job: object) => void, hold: (job: object) => void, go: (job: object) => void}} engine */
  constructor(engine) {
    this.engine = engine;
    this.queue = [];
    this.current = null;
    this.aside = null;
    this.hushed = false; // the background waits
  }

  get size() { return this.queue.length + (this.current ? 1 : 0) + (this.aside ? 1 : 0); }

  find(id) { return [this.current, this.aside, ...this.queue].find((j) => j?.id === id) ?? null; }

  /** first: before the jobs of the same rank (a deck asking, a job whose process died). */
  add(job, { first = !!job.urgent } = {}) {
    const at = this.queue.findIndex((j) => (first ? rank(j) >= rank(job) : rank(j) > rank(job)));
    this.queue.splice(at < 0 ? this.queue.length : at, 0, job);
    this.pump();
  }

  /** The background stands aside at once (true), or takes its turn again (false). */
  hush(on) { this.hushed = !!on; this.pump(); }

  waits(job) { return !!job.background && this.hushed; }

  pump() {
    const at = this.queue.findIndex((j) => !this.waits(j));
    const next = this.queue[at] ?? null;
    const run = this.current;
    if (run) {
      if (!run.canHold || !run.sent || run.holding || this.aside) return;
      if (this.waits(run) || (next && rank(next) < rank(run))) { run.holding = true; this.engine.hold(run); }
      return;
    }
    const back = this.aside && !this.waits(this.aside) ? this.aside : null;
    if (back && (!next || rank(next) >= rank(back))) {
      this.aside = null;
      this.current = back;
      back.holding = false;
      this.engine.go(back);
      return;
    }
    if (!next) return;
    this.queue.splice(at, 1);
    Object.assign(next, { sent: false, holding: false });
    this.current = next; // taken at once: whatever start() waits for, no other job starts meanwhile
    this.engine.start(next);
  }

  /** The engine has the job: it can stand aside from now on. */
  sent(job) { if (this.current === job) { job.sent = true; this.pump(); } }

  /** The job stopped between two steps, as asked. */
  held(job) {
    if (this.current !== job || !job.holding) return;
    this.current = null;
    this.aside = job;
    this.pump();
  }

  /** Take a job out, wherever it is; the next one starts. */
  out(job) {
    if (this.current === job) this.current = null;
    else if (this.aside === job) this.aside = null;
    else this.queue = this.queue.filter((j) => j !== job);
    this.pump();
  }
}
