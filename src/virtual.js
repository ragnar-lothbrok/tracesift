// A list that only creates the rows on screen.
//
// Browsers stop growing an element at roughly 17 to 33 million pixels, which is
// far less than millions of rows need. Past MAX_HEIGHT the scrollbar covers the
// list proportionally, while small movements (wheel, touch, keys) still move by
// their true distance.

const MAX_HEIGHT = 8e6, PAGE = 100, KEEP_PAGES = 40;

export class VirtualList {
  constructor(scroller, spacer, win, { rowHeight, fetch, render, onOpen, onError, onView }) {
    Object.assign(this, { scroller, spacer, win, rowHeight, fetch, render, onOpen, onError, onView });
    this.count = 0;
    this.version = 0;
    this.pages = new Map();
    this.top = 0; // true distance scrolled, in pixels
    this.lastScroll = 0;
    this.current = 0;
    scroller.addEventListener('scroll', () => this.#onScroll());
    scroller.addEventListener('keydown', (e) => this.#onKey(e));
    win.addEventListener('click', (e) => {
      const r = e.target.closest('.row');
      if (r) { this.current = Number(r.dataset.i); this.draw(); this.#open(); }
    });
    new ResizeObserver(() => this.draw()).observe(scroller);
  }

  reset(count) {
    this.count = count;
    this.version++;
    this.pages.clear();
    this.top = this.lastScroll = this.current = 0;
    this.spacer.style.height = `${Math.max(1, Math.min(MAX_HEIGHT, count * this.rowHeight))}px`;
    this.scroller.scrollTop = 0;
    this.draw();
  }

  // More rows at the end of the same list. A reader at the end stays there.
  grow(count) {
    const atEnd = this.top >= this.maxTop - this.rowHeight && this.count * this.rowHeight > this.scroller.clientHeight;
    this.count = count;
    this.version++;
    this.pages.clear();
    this.spacer.style.height = `${Math.max(1, Math.min(MAX_HEIGHT, count * this.rowHeight))}px`;
    if (atEnd) this.#goto(this.maxTop); else this.draw();
  }

  get maxTop() { return Math.max(0, this.count * this.rowHeight - this.scroller.clientHeight); }
  get maxScroll() { return Math.max(0, this.scroller.scrollHeight - this.scroller.clientHeight); }

  #onScroll() {
    const at = this.scroller.scrollTop, moved = at - this.lastScroll;
    if (moved === 0) return;
    this.lastScroll = at;
    if (this.maxTop <= this.maxScroll + 1) this.top = at;
    else if (at <= 0) this.top = 0;
    else if (at >= this.maxScroll - 1) this.top = this.maxTop;
    else if (Math.abs(moved) < this.scroller.clientHeight) this.top += moved;
    else this.top = (at / this.maxScroll) * this.maxTop;
    this.top = Math.max(0, Math.min(this.maxTop, this.top));
    this.draw();
  }

  // Moves the list and puts the scrollbar where it belongs.
  #goto(top) {
    this.top = Math.max(0, Math.min(this.maxTop, top));
    this.scroller.scrollTop = this.maxTop <= this.maxScroll + 1 ? this.top : (this.top / this.maxTop) * this.maxScroll;
    this.lastScroll = this.scroller.scrollTop;
    this.draw();
  }

  // Brings one row to the top of the view and makes it the current one.
  jump(i) {
    this.current = Math.max(0, Math.min(this.count - 1, i));
    this.#goto(this.current * this.rowHeight);
  }

  #onKey(e) {
    const page = Math.floor(this.scroller.clientHeight / this.rowHeight) - 1;
    const step = { ArrowDown: 1, ArrowUp: -1, PageDown: page, PageUp: -page, Home: -this.count, End: this.count }[e.key];
    if (e.key === 'Enter') return this.#open();
    if (step === undefined || !this.count) return;
    e.preventDefault();
    this.current = Math.max(0, Math.min(this.count - 1, this.current + step));
    const y = this.current * this.rowHeight, h = this.scroller.clientHeight;
    if (y < this.top) this.#goto(y);
    else if (y + this.rowHeight > this.top + h) this.#goto(y + this.rowHeight - h);
    else this.draw();
  }

  #open() {
    const r = this.pages.get(Math.floor(this.current / PAGE))?.[this.current % PAGE];
    if (r) this.onOpen(r);
  }

  async #load(p) {
    const version = this.version;
    this.pages.set(p, null);
    try {
      const rows = await this.fetch(p * PAGE, (p + 1) * PAGE);
      if (version !== this.version) return;
      this.pages.set(p, rows);
      for (const k of this.pages.keys()) {
        if (this.pages.size <= KEEP_PAGES) break;
        if (Math.abs(k - p) > 2 && this.pages.get(k)) this.pages.delete(k);
      }
      this.draw();
    } catch (e) {
      if (version === this.version) this.onError(e);
    }
  }

  draw() {
    const h = this.scroller.clientHeight;
    if (h === 0) return;
    this.win.style.height = `${h}px`;
    const first = Math.floor(this.top / this.rowHeight), n = Math.min(this.count - first, Math.ceil(h / this.rowHeight) + 1);
    const rows = [];
    for (let i = first; i < first + n; i++) {
      const p = Math.floor(i / PAGE), page = this.pages.get(p);
      if (page === undefined) this.#load(p);
      const r = document.createElement('div');
      r.className = i === this.current ? 'row current' : 'row';
      r.dataset.i = i;
      r.setAttribute('role', 'option');
      r.setAttribute('aria-selected', i === this.current);
      if (page?.[i % PAGE]) r.append(...this.render(page[i % PAGE]));
      r.style.transform = `translateY(${first * this.rowHeight - this.top}px)`;
      rows.push(r);
    }
    this.win.replaceChildren(...rows);
    this.onView?.(first, Math.max(0, n));
  }
}
