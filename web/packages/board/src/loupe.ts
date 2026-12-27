// The magnifier under a dragging finger (WEB DEVIATION, .llm/web-deviations.md "Phone layout"): a finger hides the
// model it moves and the inch around it. While a touch drags or sets down a model, a round lens beside the finger
// shows that place enlarged: the ghost, its colour, the ruler. A copy of the board's drawing taken when the drag
// starts; after that only the layers the board adds or removes (ghost, ruler, rings) are copied over, so a move costs
// the lens a viewBox and a few nodes.

/** The lens's diameter and its distance from the finger (CSS px). */
export const LENS_PX = 132;
export const LENS_GAP_PX = 34;
/** The lens's scale: this many CSS px per board px (a 32 mm base is then about 45 px wide), never under 1.3x the board's. */
export const LENS_SCALE = 0.9;

export const lensScale = (boardScale: number): number => Math.max(LENS_SCALE, boardScale * 1.3);

/** The lens's top-left corner: above the finger; beside it, towards the middle of the screen, where there is no room above. */
export function lensPlace(x: number, y: number, vw: number, vh: number, size = LENS_PX, gap = LENS_GAP_PX): { left: number; top: number } {
  const clamp = (v: number, max: number): number => Math.max(4, Math.min(max - size - 4, v));
  if (y - gap - size >= 4) return { left: clamp(x - size / 2, vw), top: y - gap - size };
  const left = x < vw / 2 ? x + gap : x - gap - size;
  return { left: clamp(left, vw), top: clamp(y - size / 2, vh) };
}

export class TouchLens {
  #el: HTMLElement | null = null;
  #svg: SVGSVGElement | null = null;
  #note: HTMLElement | null = null;
  #from: SVGSVGElement | null = null;
  #copies = new Map<Node, Node>();
  #watch: MutationObserver | null = null;

  get shown(): boolean {
    return this.#el !== null;
  }

  /** Show the view point (vx, vy) of `svg` for a finger at (x, y); `root` is where the board adds its layers; `note`: the drag's readout. */
  show(svg: SVGSVGElement, root: Element, at: { x: number; y: number; vx: number; vy: number; scale: number }, note: () => string = () => ''): void {
    this.#read = note;
    if (this.#from !== svg || this.#el === null) this.#copy(svg, root);
    const el = this.#el!;
    const win = el.ownerDocument.defaultView!;
    const p = lensPlace(at.x, at.y, win.innerWidth, win.innerHeight);
    el.style.transform = `translate(${p.left}px, ${p.top}px)`;
    const w = LENS_PX / lensScale(at.scale);
    this.#svg!.setAttribute('viewBox', `${at.vx - w / 2} ${at.vy - w / 2} ${w} ${w}`);
    this.#write();
  }

  #read: () => string = () => '';
  #write(): void {
    if (this.#note === null) return;
    const text = this.#read();
    this.#note.textContent = text;
    this.#note.style.display = text === '' ? 'none' : 'block';
    // (wider than the lens, so that a sentence stays under the ghost; near the screen's side it is pushed back in)
    this.#note.style.marginLeft = '0';
    const q = this.#note.getBoundingClientRect();
    const vw = this.#note.ownerDocument.defaultView!.innerWidth;
    this.#note.style.marginLeft = `${Math.max(4 - q.left, Math.min(0, vw - 4 - q.right))}px`;
  }

  hide(): void {
    this.#watch?.disconnect();
    this.#watch = null;
    this.#el?.remove();
    this.#el = null;
    this.#svg = null;
    this.#note = null;
    this.#from = null;
    this.#copies.clear();
  }

  #copy(svg: SVGSVGElement, root: Element): void {
    this.hide();
    const doc = svg.ownerDocument;
    const el = doc.createElement('div');
    el.className = 'w40k-lens';
    el.setAttribute('aria-hidden', 'true');
    el.setAttribute('style', `position:fixed;left:0;top:0;width:${LENS_PX}px;height:${LENS_PX}px;z-index:35;pointer-events:none;box-sizing:border-box`);
    const glass = doc.createElement('div');
    glass.setAttribute('style', 'width:100%;height:100%;border-radius:50%;overflow:hidden;border:2px solid #e8c477;background:#0d0f14;box-shadow:0 4px 16px rgba(0,0,0,.7);box-sizing:border-box');
    // the drag's own readout (inches moved and left, why it may not stop there): drawn beside the ghost it is unreadable
    // with the whole board in view
    const note = doc.createElement('div');
    note.className = 'w40k-lens-note';
    note.setAttribute('style', 'position:absolute;left:50%;bottom:4px;transform:translateX(-50%);width:max-content;max-width:230px;padding:1px 7px;border-radius:8px;background:rgba(13,15,20,.88);color:#e9dfc4;font:600 13px/1.3 system-ui,sans-serif;text-align:center');
    const clone = svg.cloneNode(true) as SVGSVGElement;
    clone.removeAttribute('id');
    clone.setAttribute('style', 'display:block;width:100%;height:100%');
    clone.setAttribute('preserveAspectRatio', 'xMidYMid slice');
    // (the same node in the copy: the turned board's group, or the svg itself)
    const mirror = root === svg ? clone : (clone.children[[...svg.children].indexOf(root)] ?? clone);
    [...root.childNodes].forEach((n, i) => {
      const c = mirror.childNodes[i];
      if (c) this.#copies.set(n, c);
    });
    this.#watch = new MutationObserver((records) => {
      for (const r of records) {
        for (const n of r.removedNodes) {
          (this.#copies.get(n) as ChildNode | undefined)?.remove();
          this.#copies.delete(n);
        }
        for (const n of r.addedNodes) {
          if (n.parentNode !== root) continue; // (added and removed again within this batch)
          const c = n.cloneNode(true);
          this.#copies.set(n, c);
          mirror.insertBefore(c, (n.nextSibling && this.#copies.get(n.nextSibling)) ?? null);
        }
      }
      this.#write(); // (the verdict comes a frame after the finger stopped)
    });
    this.#watch.observe(root, { childList: true });
    glass.appendChild(clone);
    el.append(glass, note);
    (doc.fullscreenElement ?? doc.body).appendChild(el);
    this.#el = el;
    this.#svg = clone;
    this.#note = note;
    this.#from = svg;
    console.info(`[board] touch lens on (${svg.getElementsByTagName('*').length} nodes copied)`);
  }
}
