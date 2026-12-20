// ESLint flat config — typescript-eslint recommended for the extension
// sources, plain recommended for the Node scripts and the webview script.
import eslint from '@eslint/js';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  {
    ignores: ['out/**', 'node_modules/**', 'dist/**', '.vscode-test/**', '**/*.vsix'],
  },
  {
    files: ['src/**/*.ts'],
    extends: [eslint.configs.recommended, ...tseslint.configs.recommended],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'module',
    },
    rules: {
      // The codebase uses `any` sparingly at VS Code / webview message
      // boundaries; keep it a warning, not a build break.
      '@typescript-eslint/no-explicit-any': 'warn',
    },
  },
  {
    files: ['scripts/*.js'],
    extends: [eslint.configs.recommended],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'commonjs',
      globals: {
        console: 'readonly',
        process: 'readonly',
        require: 'readonly',
        module: 'readonly',
        Buffer: 'readonly',
        __dirname: 'readonly',
        __filename: 'readonly',
        setTimeout: 'readonly',
      },
    },
  },
  {
    files: ['media/*.js'],
    extends: [eslint.configs.recommended],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'script',
      globals: {
        window: 'readonly',
        document: 'readonly',
        console: 'readonly',
        requestAnimationFrame: 'readonly',
        cancelAnimationFrame: 'readonly',
        setTimeout: 'readonly',
        clearTimeout: 'readonly',
        setInterval: 'readonly',
        clearInterval: 'readonly',
        devicePixelRatio: 'readonly',
        acquireVsCodeApi: 'readonly',
        ResizeObserver: 'readonly',
        MutationObserver: 'readonly',
        getComputedStyle: 'readonly',
        DOMParser: 'readonly',
        Image: 'readonly',
        Blob: 'readonly',
        URL: 'readonly',
        FileReader: 'readonly',
      },
    },
  },
);
