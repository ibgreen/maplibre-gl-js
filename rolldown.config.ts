import {defineConfig, type RolldownOptions} from 'rolldown';
import {dts} from 'rolldown-plugin-dts';
import {plugins} from './build/rolldown_plugins';
import banner from './build/banner';
import packageJSON from './package.json' with {type: 'json'};

const production = process.env.BUILD === 'production';
const typesOnly = process.env.BUILD === 'types';
const outputPostfix = production ? '' : '-dev';

const lumaPackages = ['@luma.gl/core', '@luma.gl/webgl', '@luma.gl/webgpu'];

const dtsBundle: RolldownOptions = {
    input: {
        'maplibre-gl': 'src/index.ts',
        'maplibre-gl-luma': 'src/luma-core/index.ts'
    },
    output: {
        dir: 'dist',
        format: 'es',
    },
    external: [...Object.keys(packageJSON.dependencies), ...lumaPackages],
    plugins: [dts({emitDtsOnly: true, oxc: true})],
};

const lumaBundle: RolldownOptions = {
    input: {'maplibre-gl-luma': 'src/luma-core/index.ts'},
    external: lumaPackages,
    platform: 'browser',
    treeshake: production,
    output: {
        dir: 'dist',
        format: 'es',
        sourcemap: true,
        banner,
        minify: production ? true : 'dce-only',
        entryFileNames: `[name]${outputPostfix}.mjs`,
        chunkFileNames: `maplibre-gl-luma-shared${outputPostfix}.mjs`,
    },
    plugins: plugins(production),
};

const config: RolldownOptions[] = defineConfig(typesOnly ? [dtsBundle] : [
    {
        input: {
            'maplibre-gl': 'src/index.ts',
            'maplibre-gl-worker': 'src/source/worker.ts',
        },
        platform: 'browser',
        treeshake: production,
        output: {
            dir: 'dist',
            format: 'es',
            sourcemap: true,
            banner,
            minify: production ? true : 'dce-only',
            entryFileNames: `[name]${outputPostfix}.mjs`,
            chunkFileNames: `maplibre-gl-shared${outputPostfix}.mjs`,
        },
        plugins: plugins(production),
    },
    lumaBundle,
    ...(production ? [dtsBundle] : []),
]);

export default config;
