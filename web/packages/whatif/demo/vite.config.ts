// `npm run dev -w @w40k/whatif`: the demo page, with the engine data and calc fixtures served for ?scenario=40k.
import { demoDataPlugin } from '../scripts/demo-data-plugin.ts';

export default { plugins: [demoDataPlugin], worker: { format: 'es' } };
