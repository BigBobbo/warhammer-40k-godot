import { boot } from './shell.js';
import { createSvgRenderer } from './svg-renderer.js';

if (new URLSearchParams(location.search).has('bench')) document.body.classList.add('bench');
boot(createSvgRenderer());
