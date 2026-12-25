// Shared page shell: scene + camera + controller + one rAF loop that flushes dirty state into the
// renderer, an in-page frame meter for the benchmark, and a small HUD. Renderers only implement
//   init(host, scene) -> Promise, resize(w, h), flush({ camera, cameraChanged, dirtyModels, overlay }), info()
import { buildScene } from './scene.js';
import { Camera } from './camera.js';
import { Controller } from './controller.js';

export async function boot(renderer) {
  // Options come from ?query or #hash (the claude.ai page viewer drops query strings): ?cull=1 / #cull, ?aa=0 / #aa=0.
  const params = new URLSearchParams(location.search || location.hash.slice(1));
  const host = document.getElementById('board');
  const scene = buildScene();
  const camera = new Camera();
  await renderer.init(host, scene, params);

  const dirtyModels = new Set();
  let cameraChanged = true, overlayChanged = true, dirty = true;
  const markDirty = (models) => {
    if (models) models.forEach((m) => dirtyModels.add(m)); else cameraChanged = true;
    overlayChanged = true; dirty = true;
  };
  const controller = new Controller(host, scene, camera, markDirty);

  const resize = () => {
    const w = host.clientWidth, h = host.clientHeight;
    renderer.resize(w, h);
    camera.fit(w, h, scene.board);
    markDirty(null);
  };
  window.addEventListener('resize', resize);
  resize();

  // ---- frame meter (rAF timestamps); the benchmark reads it through window.__spike ----
  const meter = { recording: false, segment: '', frames: [], last: 0 };
  const hud = params.has('bench') ? null : document.getElementById('hud');
  let hudFrames = 0, hudT0 = performance.now();

  const frame = (t) => {
    let flushMs = 0;
    if (dirty) {
      const t0 = performance.now();
      renderer.flush({ camera, cameraChanged, dirtyModels, overlay: overlayChanged ? controller.overlay : undefined });
      flushMs = performance.now() - t0; // JS time of our flush (for Pixi this includes issuing the WebGL draw)
      dirtyModels.clear(); cameraChanged = overlayChanged = dirty = false;
    }
    if (meter.recording && meter.last) meter.frames.push({ seg: meter.segment, dt: t - meter.last, t, flushMs, scale: camera.scale });
    meter.last = t;
    if (hud && ++hudFrames && t - hudT0 > 500) {
      hud.textContent = `${renderer.name} · ${scene.models.length} models · ${(hudFrames * 1000 / (t - hudT0)).toFixed(0)} fps · drag a model (Shift / long-press: whole unit), wheel or pinch to zoom, drag empty board to pan`;
      hudFrames = 0; hudT0 = t;
    }
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);

  window.__spike = {
    ready: true,
    renderer: renderer.name,
    info: () => ({ ...renderer.info(), models: scene.models.length, units: scene.units.length, dpr: devicePixelRatio, viewport: [innerWidth, innerHeight] }),
    modelScreenPos: (id) => { const m = scene.models[id]; const r = host.getBoundingClientRect(); const p = camera.toScreen(m.x, m.y); return { x: p.x + r.left, y: p.y + r.top }; },
    unitOf: (id) => scene.models[id].unitId,
    camera: () => ({ scale: camera.scale, x: camera.x, y: camera.y }),
    startRecording: (segment) => { meter.frames = []; meter.last = 0; meter.segment = segment; meter.recording = true; },
    segment: (segment) => { meter.segment = segment; },
    stopRecording: () => { meter.recording = false; return meter.frames; },
    nextFrames: (n = 2) => new Promise((res) => { const step = () => (--n <= 0 ? res() : requestAnimationFrame(step)); requestAnimationFrame(step); }),
  };
}

/** WebGL renderer string (unmasked when WEBGL_debug_renderer_info is exposed). */
export function glInfo(gl) {
  if (!gl) return { webgl: 'none' };
  const ext = gl.getExtension('WEBGL_debug_renderer_info');
  return {
    webglVendor: ext ? gl.getParameter(ext.UNMASKED_VENDOR_WEBGL) : gl.getParameter(gl.VENDOR),
    webglRenderer: ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER),
    webglVersion: gl.getParameter(gl.VERSION),
  };
}
