import { defineConfig } from 'vite-plus'

export default defineConfig({
  pack: {
    entry: [
      'src/index.ts',
      'src/full.ts',
      'src/gfm/index.ts',
      'src/math/index.ts',
      'src/html/index.ts',
      'src/container/index.ts',
    ],
    format: ['esm'],
    dts: true,
    minify: true,
    fixedExtension: false,
    sourcemap: false,
  },
  test: {
    include: ['tests/**/*.test.ts'],
  },
  lint: {
    ignorePatterns: ['node_modules/**', 'dist/**', '.agents/**'],
    options: {
      typeAware: true,
      typeCheck: true,
    },
  },
  fmt: {
    ignorePatterns: ['.agents/**', 'AGENTS.md', 'dist/**'],
    singleQuote: true,
    semi: false,
    sortPackageJson: true,
  },
})
