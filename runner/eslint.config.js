import eslint from '@eslint/js';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  eslint.configs.recommended,
  {
    files: [ '**/*.ts' ],
    extends: [ tseslint.configs.recommendedTypeChecked ],
    languageOptions: {
      parserOptions: {
        project: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
  },
  {
    // The query process is CommonJS run by Node, so that it can require Comunica.
    // The test fixtures stand in for Comunica and for a broken query process, in CommonJS too.
    files: [ 'lib/run-query.cjs', 'test/fixtures/**/*.cjs', 'test/fixtures/**/*.js' ],
    languageOptions: {
      sourceType: 'commonjs',
      globals: {
        require: 'readonly', module: 'readonly', process: 'readonly', fetch: 'readonly', performance: 'readonly',
        setTimeout: 'readonly',
      },
    },
    rules: { 'no-unused-vars': [ 'error', { varsIgnorePattern: '^_' } ] },
  },
  {
    ignores: [ 'node_modules/', 'coverage/', 'eslint.config.js' ],
  },
);
