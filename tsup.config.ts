import { defineConfig } from 'tsup';

export default defineConfig({
    entry: ['src/cli.tsx'],
    format: ['esm'],
    dts: true,
    // Keep the `node:` prefix: `node:sqlite` has no bare `sqlite` alias, so stripping it breaks the build.
    removeNodeProtocol: false,
});
