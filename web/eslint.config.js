// ESLint flat config (Phase 0, .llm/phase0-workspace-design.md §2.4, D14).
//
// Linted: the workspace tooling (tools/**, plain ESM on Node) and every TypeScript file of the apps and of the
// Phase 0 packages. Not linted: the legacy app JavaScript moved in unchanged (apps/**/*.js|mjs, packages/**/*.js|mjs
// facades and data) and packages/engine (its owners opt in by removing it from `ignores`), the spikes, and build
// output. The import-boundary rules are a separate check: tools/check-boundaries.mjs (npm run lint runs both).
import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import globals from 'globals';

export default tseslint.config(
  {
    ignores: [
      '**/node_modules/**', '**/dist/**', 'dist-next/**', 'dist.tmp/**', 'dist.old/**', '.build/**', '**/test-results/**',
      'packages/engine/**', 'spikes/**',
      'apps/**/*.js', 'apps/**/*.mjs', 'apps/**/*.cjs',
      'packages/**/*.js', 'packages/**/*.mjs', 'packages/**/*.cjs',
    ],
  },
  {
    files: ['tools/**/*.{js,mjs}', 'eslint.config.js'],
    extends: [js.configs.recommended],
    languageOptions: { ecmaVersion: 'latest', sourceType: 'module', globals: { ...globals.node } },
    rules: {
      'no-unused-vars': ['error', { argsIgnorePattern: '^_', caughtErrors: 'none' }],
      'no-empty': ['error', { allowEmptyCatch: true }],
    },
  },
  {
    // the service-worker template and kill switch run in a ServiceWorkerGlobalScope
    files: ['tools/vite/sw-template.js', 'tools/vite/killswitch-sw.js'],
    languageOptions: { sourceType: 'script', globals: { ...globals.serviceworker } },
  },
  {
    // in-page code evaluated by the e2e tools (page.evaluate callbacks) sees browser globals
    files: ['tools/e2e/**/*.mjs', 'tools/*.mjs'],
    languageOptions: { globals: { ...globals.node, ...globals.browser } },
  },
  {
    files: ['**/*.ts', '**/*.mts', '**/*.cts'],
    extends: [...tseslint.configs.recommended],
    rules: {
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
    },
  },
);
