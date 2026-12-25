import { boot } from './shell.js';
import { createPixiRenderer } from './pixi-renderer.js';

if (new URLSearchParams(location.search).has('bench')) document.body.classList.add('bench');
boot(createPixiRenderer());
