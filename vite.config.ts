import { defineConfig } from 'vite-plus'

export default defineConfig({
  pack: {
    entry: ['src/index.ts'],
    format: ['esm'],
    dts: true,
    fixedExtension: false,
    sourcemap: true,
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
