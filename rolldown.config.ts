import {defineConfig, type RolldownOptions} from 'rolldown';
import {dts} from 'rolldown-plugin-dts';
import banner from './build/banner';
import packageJSON from './package.json' with {type: 'json'};
import path from 'node:path';

const production = process.env.BUILD === 'production';
const typesOnly = process.env.BUILD === 'types';
const outputPostfix = production ? '' : '-dev';

const lumaPackages = ['@luma.gl/core', '@luma.gl/webgl', '@luma.gl/webgpu'];

const dtsBundle: RolldownOptions = {
    input: {
        'maplibre-gl': 'src/index.ts',
        'maplibre-gl-luma': 'src/luma-core/index.ts',
        'maplibre-gl-luma-only': 'src/luma-core/luma_only.ts'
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
};

/** Redirects the classic Painter dependencies to inert placeholders. */
const lumaOnlyDependencies = {
    name: 'maplibre-luma-only-classic-exclusion',
    resolveId(source, importer) {
        if (!importer) return null;
        const importPath = path.resolve(path.dirname(importer), source);
        const aliases: Record<string, string> = {
            [path.resolve('src/render/classic_painter_dependencies.ts')]: path.resolve('src/luma-core/classic_painter_dependencies_stub.ts'),
            [path.resolve('src/webgl/render_to_texture.ts')]: path.resolve('src/luma-core/luma_only_render_to_texture.ts'),
            [path.resolve('src/render/terrain.ts')]: path.resolve('src/luma-core/luma_only_terrain.ts'),
            [path.resolve('src/webgl/texture.ts')]: path.resolve('src/luma-core/luma_only_texture.ts'),
            [path.resolve('src/webgl/uniform_binding.ts')]: path.resolve('src/luma-core/luma_only_uniform_binding.ts'),
            [path.resolve('src/webgl/program/raster_program.ts')]: path.resolve('src/luma-core/luma_only_raster_program.ts'),
            [path.resolve('src/shaders/shaders.ts')]: path.resolve('src/luma-core/luma_only_shaders.ts')
        };
        return aliases[importPath] || null;
    }
};

const lumaOnlyBundle: RolldownOptions = {
    input: {'maplibre-gl-luma-only': 'src/luma-core/luma_only.ts'},
    external: lumaPackages,
    platform: 'browser',
    treeshake: production,
    plugins: [lumaOnlyDependencies],
    output: {
        dir: 'dist',
        format: 'es',
        sourcemap: true,
        banner,
        minify: production ? true : 'dce-only',
        entryFileNames: `[name]${outputPostfix}.mjs`,
        chunkFileNames: `maplibre-gl-luma-only-shared${outputPostfix}.mjs`,
    },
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
    },
    lumaBundle,
    lumaOnlyBundle,
    ...(production ? [dtsBundle] : []),
]);

export default config;
