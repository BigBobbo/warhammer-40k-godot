// PixiJS v8 (WebGL) renderer.
// Scene graph layers (bottom -> top), all children of one `world` container that carries the camera:
//   ground (board, deployment zones, 6" grid) -> terrain -> objectives -> tokens -> labels -> overlay
// Geometry is authored at K units per inch (not 1 unit = 1"), because Pixi tessellates curves in local
// units: a 0.5"-radius circle drawn at 0.5 units would come out as a visible polygon when zoomed in.
// Tokens with the same base + army share one GraphicsContext (one tessellation, batched draws).
// Rendering is on demand: the shell calls flush() from rAF only when something changed.
import { Application, Container, Graphics, GraphicsContext, Text, BitmapText, BitmapFont, Culler } from 'pixi.js';
import { ARMY_COLORS, effRadius } from './scene.js';
import { glInfo } from './shell.js';

const K = 64;
const STATE_COLORS = { ok: 0x5fd17a, broken: 0xffb020, engaged: 0xff4d6d };

export function createPixiRenderer() {
  let app, world, tokenLayer, labelLayer, overlay, overlayText, scene, cullOn, aaOn, textResTimer;
  const tokens = [];   // model id -> Container
  const labels = [];   // unit id -> Text
  const contexts = new Map();
  const culler = new Culler();

  function baseContext(m) {
    const key = `${m.army}:${m.shape}:${m.w.toFixed(3)}:${m.h.toFixed(3)}`;
    if (!contexts.has(key)) {
      const c = ARMY_COLORS[m.army];
      const g = new GraphicsContext();
      const w = m.w * K, h = m.h * K;
      if (m.shape === 'circle') g.circle(0, 0, w / 2);
      else if (m.shape === 'oval') g.ellipse(0, 0, w / 2, h / 2);
      else g.roundRect(-w / 2, -h / 2, w, h, 0.4 * K);
      g.fill({ color: c.fill }).stroke({ width: 0.07 * K, color: c.stroke });
      // facing tick so rotated bases read as rotated
      g.moveTo(0, 0).lineTo(w / 2 * 0.8, 0).stroke({ width: 0.05 * K, color: c.stroke, alpha: 0.6 });
      contexts.set(key, g);
    }
    return contexts.get(key);
  }
  const pipCtx = {
    hurt: new GraphicsContext().circle(0, 0, 0.17 * K).fill({ color: 0xffd23f }).stroke({ width: 0.04 * K, color: 0x222222 }),
    bad: new GraphicsContext().circle(0, 0, 0.17 * K).fill({ color: 0xff3b3b }).stroke({ width: 0.04 * K, color: 0x222222 }),
  };

  function placeLabel(u) {
    let minY = Infinity, sx = 0;
    for (const id of u.modelIds) { const m = scene.models[id]; sx += m.x; minY = Math.min(minY, m.y - m.h / 2); }
    labels[u.id].position.set((sx / u.modelIds.length) * K, (minY - 0.25) * K);
  }

  return {
    name: 'pixi',
    async init(host, sc, params) {
      scene = sc;
      cullOn = !params.has('nocull');
      aaOn = params.get('aa') !== '0';
      app = new Application();
      await app.init({
        width: host.clientWidth, height: host.clientHeight, preference: 'webgl',
        antialias: aaOn, autoDensity: true, resolution: devicePixelRatio, background: '#1d2126', autoStart: false,
      });
      app.ticker.stop();
      globalThis.__PIXI_APP__ = app;        // Pixi DevTools hook; also used by bench diagnostics
      app.stage.eventMode = 'none';          // own hit testing (controller.js); skip Pixi's event traversal
      host.appendChild(app.canvas);
      world = new Container();
      app.stage.addChild(world);

      const ground = new Graphics();
      ground.rect(0, 0, scene.board.w * K, scene.board.h * K).fill({ color: 0x4d5a3c });
      for (const z of scene.zones) ground.rect(z.x * K, z.y * K, z.w * K, z.h * K).fill({ color: ARMY_COLORS[z.army].zone, alpha: 0.18 });
      for (let x = 6; x < scene.board.w; x += 6) ground.moveTo(x * K, 0).lineTo(x * K, scene.board.h * K);
      for (let y = 6; y < scene.board.h; y += 6) ground.moveTo(0, y * K).lineTo(scene.board.w * K, y * K);
      ground.stroke({ width: 0.03 * K, color: 0x000000, alpha: 0.18 });
      ground.rect(0, 0, scene.board.w * K, scene.board.h * K).stroke({ width: 0.12 * K, color: 0x111111 });

      const terrain = new Graphics();
      for (const t of scene.terrain) {
        terrain.poly(t.points.flatMap(([x, y]) => [x * K, y * K]), true)
          .fill({ color: 0x8a8174, alpha: 0.85 }).stroke({ width: 0.1 * K, color: 0x3d3830 });
      }
      const objectives = new Graphics();
      for (const o of scene.objectives) {
        objectives.circle(o.x * K, o.y * K, o.controlR * K).fill({ color: 0xffe08a, alpha: 0.12 }).stroke({ width: 0.06 * K, color: 0xffe08a, alpha: 0.7 });
        objectives.circle(o.x * K, o.y * K, o.r * K).fill({ color: 0xffcc33 }).stroke({ width: 0.06 * K, color: 0x3a2a00 });
      }

      tokenLayer = new Container();
      for (const m of scene.models) {
        const t = new Container();
        t.cullable = true;
        t.addChild(new Graphics(baseContext(m)));
        if (m.wounds < m.maxWounds) {
          const pip = new Graphics(m.wounds * 2 <= m.maxWounds ? pipCtx.bad : pipCtx.hurt);
          pip.position.set(m.w * 0.35 * K, -m.h * 0.35 * K);
          t.addChild(pip);
        }
        tokens[m.id] = t;
        tokenLayer.addChild(t);
      }
      labelLayer = new Container();
      for (const u of scene.units) {
        const txt = new Text({
          text: u.name,
          style: { fontFamily: 'system-ui, sans-serif', fontSize: 0.5 * K, fontWeight: '600', fill: ARMY_COLORS[u.army].label, stroke: { color: 0x000000, width: 0.12 * K, join: 'round' } },
          resolution: 1,
        });
        txt.anchor.set(0.5, 1);
        txt.cullable = true;
        labels[u.id] = txt;
        labelLayer.addChild(txt);
      }
      overlay = new Graphics();
      // The ruler label changes every frame: BitmapText re-lays out glyphs from one atlas instead of
      // re-rasterising a canvas and uploading a new texture per frame (what Text would do).
      BitmapFont.install({
        name: 'ruler', resolution: Math.max(2, devicePixelRatio), chars: [[' ', '~'], '·'],
        style: { fontFamily: 'system-ui, sans-serif', fontSize: 30, fontWeight: '700', fill: 0xffffff, stroke: { color: 0x000000, width: 7, join: 'round' } },
      });
      overlayText = new BitmapText({ text: '', style: { fontFamily: 'ruler', fontSize: 15 } });
      overlayText.anchor.set(0, 1);
      overlayText.visible = false;
      world.addChild(ground, terrain, objectives, tokenLayer, labelLayer, overlay, overlayText);
      for (const m of scene.models) tokens[m.id].position.set(m.x * K, m.y * K), (tokens[m.id].rotation = m.rot);
      for (const u of scene.units) placeLabel(u);
    },

    resize(w, h) { app.renderer.resize(w, h); },

    flush({ camera, cameraChanged, dirtyModels, overlay: ov }) {
      if (cameraChanged) {
        world.scale.set(camera.scale / K);
        world.position.set(camera.x, camera.y);
        // Re-rasterise unit labels for the new zoom once zooming settles (crisp text without per-frame cost).
        clearTimeout(textResTimer);
        textResTimer = setTimeout(() => {
          const res = Math.min(6, Math.max(1, Math.ceil((camera.scale / K) * devicePixelRatio * 2) / 2));
          for (const l of labels) if (l.resolution !== res) l.resolution = res;
          app.render();
        }, 150);
      }
      const units = new Set();
      for (const m of dirtyModels) { tokens[m.id].position.set(m.x * K, m.y * K); units.add(m.unitId); }
      for (const uid of units) placeLabel(scene.units[uid]);

      if (ov !== undefined) {
        overlay.clear();
        overlayText.visible = !!ov;
        if (ov) {
          const col = STATE_COLORS[ov.state];
          const m = ov.model;
          overlay.moveTo(ov.from.x * K, ov.from.y * K).lineTo(ov.to.x * K, ov.to.y * K).stroke({ width: 0.08 * K, color: 0xffffff, alpha: 0.9 });
          overlay.circle(ov.from.x * K, ov.from.y * K, 0.12 * K).fill({ color: 0xffffff });
          if (m.shape === 'circle') overlay.circle(m.x * K, m.y * K, (effRadius(m) + 1) * K);
          else if (m.shape === 'oval') overlay.ellipse(m.x * K, m.y * K, (m.w / 2 + 1) * K, (m.h / 2 + 1) * K);
          else overlay.roundRect((m.x - m.w / 2 - 1) * K, (m.y - m.h / 2 - 1) * K, (m.w + 2) * K, (m.h + 2) * K, K);
          overlay.fill({ color: col, alpha: 0.12 }).stroke({ width: 0.07 * K, color: col });
          overlayText.text = ov.label;
          overlayText.position.set((m.x + effRadius(m) + 0.4) * K, (m.y - 0.4) * K);
        }
      }
      if (overlayText.visible) overlayText.scale.set(K / camera.scale); // constant 15 CSS px on screen
      if (cullOn) culler.cull(app.stage, app.renderer.screen);
      app.render();
    },

    info() { return { renderer: 'pixi', pixiRendererType: app.renderer.name, antialias: aaOn, culling: cullOn, ...glInfo(app.renderer.gl) }; },
  };
}
