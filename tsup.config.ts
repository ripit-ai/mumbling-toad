import { defineConfig } from 'tsup';

export default defineConfig({
    // The executable is src/bin.ts (it sets NODE_ENV before React loads), still served as dist/cli.js.
    entry: { cli: 'src/bin.ts' },
    format: ['esm'],
    dts: true,
    // Keep the `node:` prefix: `node:sqlite` has no bare `sqlite` alias, so stripping it breaks the build.
    removeNodeProtocol: false,
});
