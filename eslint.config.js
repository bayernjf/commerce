// ESLint 9 flat config. Error-level baseline only; TypeScript already owns
// unused/implicit-any via tsconfig strictness.
import tseslint from 'typescript-eslint';

export default tseslint.config(
  { ignores: ['dist/', 'node_modules/', '**/dist/', '**/.astro/'] },
  ...tseslint.configs.recommended,
  {
    rules: {
      '@typescript-eslint/no-unused-vars': 'off',
      '@typescript-eslint/no-explicit-any': 'off',
    },
  },
  {
    // Astro generates ambient types via a triple-slash reference by design.
    files: ['ops-console/src/env.d.ts'],
    rules: {
      '@typescript-eslint/triple-slash-reference': 'off',
    },
  },
);
