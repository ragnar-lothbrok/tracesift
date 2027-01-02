// The river: the whole file from its first line to its last, left to right.
// The lines the filters keep settle on the bed as gold, where they sit in the
// file. The pan marks the part the table is showing. Click to go somewhere else.
import { count } from './format.js';
import { svg } from './charts.js';
import { heaps } from './stats.js';

const H = 84, BED = 70, GRAIN = 7;

export class River {
  constructor(box, onJump) {
    Object.assign(this, { box, onJump, total: 0, kept: 0, bins: null, first: 0, shown: 0 });
    box.addEventListener('click', (e) => {
      const r = box.getBoundingClientRect();
      this.#jump(Math.max(0, Math.min(0.9999, (e.clientX - r.left) / r.width)));
    });
    box.addEventListener('keydown', (e) => {
      const step = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1 }[e.key];
      if (e.key === 'Home') this.onJump(0);
      else if (e.key === 'End') this.onJump(this.kept - 1);
      else if (step) this.#step(step);
      else return;
      e.preventDefault();
    });
  }

  show({ total, kept, bins, sorted = false }) {
    Object.assign(this, { total, kept, bins, sorted });
    this.before = null;
    if (bins) { let sum = 0; this.before = bins.map((v) => { const b = sum; sum += v; return b; }); }
    this.draw();
  }

  // The first kept line at or after this part of the file.
  #jump(part) {
    if (!this.kept) return;
    this.onJump(this.bins ? Math.min(this.kept - 1, this.before[Math.floor(part * this.bins.length)]) : Math.floor(part * this.total));
  }

  // With the keys, go to the next heap of gold rather than through bare bed.
  #step(way) {
    if (!this.kept) return;
    if (!this.bins) return this.onJump(Math.max(0, Math.min(this.total - 1, this.first + way * Math.ceil(this.total / 40))));
    let b = this.#binOf(this.first) + way;
    while (b >= 0 && b < this.bins.length && !this.bins[b]) b += way;
    if (b >= 0 && b < this.bins.length) this.onJump(this.before[b]);
  }

  #binOf(row) {
    let b = 0;
    while (b < this.bins.length - 1 && this.before[b] + this.bins[b] <= row) b++;
    return b;
  }
  #place(row) { // where a kept line sits in the file, from 0 to 1
    return this.bins ? (this.#binOf(row) + 0.5) / this.bins.length : row / Math.max(1, this.total);
  }

  view(first, shown) {
    Object.assign(this, { first, shown });
    this.#movePan();
  }

  #movePan() {
    if (!this.pan) return;
    const W = this.width, last = Math.min(this.kept - 1, this.first + this.shown - 1);
    // In another order the rows in view come from all over the file.
    this.pan.style.display = this.kept && !this.sorted ? '' : 'none';
    if (!this.kept || this.sorted) return;
    const a = this.#place(this.first) * W, b = this.#place(Math.max(this.first, last)) * W;
    const w = Math.max(26, b - a + 10), x = Math.max(1, Math.min(W - w - 1, (a + b) / 2 - w / 2));
    this.pan.setAttribute('d', `M${x} 8v${BED - 8}q0 9 9 9h${w - 18}q9 0 9 -9v${-(BED - 8)}`);
    const at = Math.round((this.#place(this.first)) * 100);
    this.box.setAttribute('aria-valuenow', at);
    this.box.setAttribute('aria-valuetext', `${at}% of the way through the file`);
  }

  draw() {
    const W = this.width = Math.max(200, this.box.clientWidth);
    const root = svg('svg', { viewBox: `0 0 ${W} ${H}`, width: W, height: H, 'aria-hidden': 'true' });
    // Running water. It carries no data.
    for (const [y, k] of [[16, 0], [30, 30], [44, 12]]) {
      let d = `M${-k - 80} ${y}`; // starts early, so it can flow to the right
      for (let x = -k - 80; x < W; x += 80) d += 'q20 -5 40 0t40 0';
      root.append(svg('path', { class: 'water', d }));
    }
    root.append(svg('line', { class: 'bed', x1: 0, x2: W, y1: BED + 1, y2: BED + 1 }));
    this.unit = 0;
    if (this.bins && this.kept) {
      const h = heaps(this.bins, Math.floor(W / GRAIN)), slot = W / h.grains.length;
      let d = '';
      h.grains.forEach((n, i) => {
        for (let k = 0; k < n; k++) d += `M${(i * slot + slot / 2 - 3.1).toFixed(1)} ${BED - 3.2 - k * (GRAIN - 1)}a3.1 3.1 0 1 0 6.2 0a3.1 3.1 0 1 0 -6.2 0`;
      });
      root.append(svg('path', { class: 'gold', d }));
      this.unit = h.unit;
    }
    this.pan = svg('path', { class: 'pan' });
    root.append(this.pan);
    this.box.replaceChildren(root);
    this.#movePan();
  }

  get note() {
    if (!this.total) return '';
    if (!this.bins && !this.sorted) return 'Nothing panned yet. Search, or switch a level off, and the lines you keep settle here as gold.';
    if (!this.kept) return 'No gold in this pan.';
    if (this.sorted) return 'The table is sorted. Click the river to go back to the order of the file';
    return this.unit === 1 ? 'Each grain is one line, where it sits in the file' : `Each grain is up to ${count(this.unit)} lines, where they sit in the file`;
  }
}
