// 2D camera: screen = world(inches) * scale + (x, y). scale is CSS px per inch.
export class Camera {
  constructor() { this.scale = 20; this.x = 0; this.y = 0; this.minScale = 4; this.maxScale = 400; }

  fit(viewW, viewH, board) {
    this.scale = Math.min(viewW / board.w, viewH / board.h) * 0.96;
    this.minScale = this.scale * 0.5;
    this.maxScale = this.scale * 14;
    this.x = (viewW - board.w * this.scale) / 2;
    this.y = (viewH - board.h * this.scale) / 2;
  }

  toWorld(sx, sy) { return { x: (sx - this.x) / this.scale, y: (sy - this.y) / this.scale }; }
  toScreen(wx, wy) { return { x: wx * this.scale + this.x, y: wy * this.scale + this.y }; }

  /** Zoom by `factor`, keeping the world point under screen point (sx, sy) fixed. */
  zoomAt(sx, sy, factor) {
    const w = this.toWorld(sx, sy);
    this.scale = Math.min(this.maxScale, Math.max(this.minScale, this.scale * factor));
    this.x = sx - w.x * this.scale;
    this.y = sy - w.y * this.scale;
  }
}
