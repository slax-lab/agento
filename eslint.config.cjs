const { defineConfig } = require('eslint/config');
const expoConfig = require('eslint-config-expo/flat');

module.exports = defineConfig([
  {
    // The engine wrapper is a template. ACEngine and its timer users are inserted by esbuild.
    ignores: ['**/dist/**', '**/build/**', '**/release/**', '**/ios/**', '**/android/**',
      '**/.expo/**', 'apps/dsh-plugin/scripts/engine-wrapper.cjs'],
  },
  expoConfig,
  // Keep application imports out of shared code. Transport may consume core.
  ...['core', 'transport'].map((pkg) => ({
    files: [`packages/${pkg}/src/**/*.ts`],
    rules: {
      'no-restricted-imports': ['error', {
        patterns: [
          '**/apps/**', '@agento/mobile', '@agento/mobile/*', '@agento/dsh-plugin', '@agento/dsh-plugin/*',
          ...(pkg === 'core' ? ['@agento/transport', '@agento/transport/*', '**/transport/src/**'] : []),
        ],
      }],
    },
  })),
  {
    files: ['apps/dsh-plugin/**/*.mjs', 'scripts/**/*.mjs'],
    languageOptions: { globals: { Buffer: 'readonly' } },
  },
  {
    // DSH provides these modules at runtime through its client loader.
    files: ['apps/dsh-plugin/src/**/*.jsx'],
    rules: {
      'import/no-unresolved': ['error', { ignore: ['^@deepseek-ai/dsh-client-ui-(primitives|model-selection)$'] }],
    },
  },
]);
