import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import zlib from 'node:zlib';
import {
    rolldown,
    type OutputChunk,
    type Plugin,
    type RolldownOutput
} from 'rolldown';

/** Scenarios reported by the optional-renderer bundle-size measurement. */
export type LumaBundleScenario = 'classic' | 'luma-webgl' | 'luma-webgpu' | 'luma-both';

/** Compressed and uncompressed JavaScript transferred by one scenario. */
export type LumaBundleSize = {
    /** Uncompressed JavaScript bytes represented by the measurement. */
    raw: number;
    /** Bytes after gzip level 9 compression. */
    gzip: number;
    /** Bytes after Brotli quality 11 compression. */
    brotli: number;
};

/** Bundle sizes for every renderer combination relevant to the evaluation. */
export type LumaBundleSizeReport = Record<LumaBundleScenario, LumaBundleSize>;

const CLASSIC_ENTRY_ID = 'virtual:maplibre-classic';
const LUMA_ENTRY_ID = 'virtual:maplibre-luma';
const LUMA_FACTORY_ENTRY_ID = 'virtual:maplibre-luma-factory';
const SCENARIOS: LumaBundleScenario[] = [
    'classic',
    'luma-webgl',
    'luma-webgpu',
    'luma-both'
];

/** Creates consumer-like entries that make Rolldown tree-shake the public APIs. */
function createEntryPlugin(repositoryRoot: string): Plugin {
    const maplibreEntry = path.join(repositoryRoot, 'src/index.ts');
    const lumaEntry = path.join(repositoryRoot, 'src/luma-core/index.ts');

    return {
        name: 'maplibre-luma-bundle-size-entries',
        resolveId(source) {
            return source === CLASSIC_ENTRY_ID || source === LUMA_ENTRY_ID || source === LUMA_FACTORY_ENTRY_ID ? source : null;
        },
        load(id) {
            if (id === CLASSIC_ENTRY_ID) {
                return `export {Map} from ${JSON.stringify(maplibreEntry)};`;
            }
            if (id === LUMA_ENTRY_ID) {
                return [
                    `export {Map} from ${JSON.stringify(maplibreEntry)};`,
                    `export {createLumaRenderer} from ${JSON.stringify(lumaEntry)};`
                ].join('\n');
            }
            if (id === LUMA_FACTORY_ENTRY_ID) {
                return `export {createLumaRenderer} from ${JSON.stringify(lumaEntry)};`;
            }
            return null;
        }
    };
}

/** Returns the named entry chunk from one generated multi-entry bundle. */
function getEntryChunk(output: RolldownOutput, entryId: string): OutputChunk {
    const chunk = output.output.find(
        (item): item is OutputChunk => item.type === 'chunk' && item.facadeModuleId === entryId
    );
    if (!chunk) {
        throw new Error(`Bundle-size entry was not generated: ${entryId}`);
    }
    return chunk;
}

/** Finds the lazy device implementation that belongs to a luma adapter. */
function getBackendChunk(
    lumaEntry: OutputChunk,
    chunks: Map<string, OutputChunk>,
    backendPackage: '@luma.gl/webgl' | '@luma.gl/webgpu'
): OutputChunk {
    const packagePath = `/${backendPackage}/`;
    const chunk = lumaEntry.dynamicImports
        .map((fileName) => chunks.get(fileName))
        .find((candidate) => candidate && Object.keys(candidate.modules).some(
            (id) => id.replaceAll('\\', '/').includes(packagePath)
        ));

    if (!chunk) {
        throw new Error(`Could not find the lazy ${backendPackage} device chunk`);
    }
    return chunk;
}

/** Collects an entry and all of its statically imported chunks exactly once. */
function collectStaticClosure(
    rootFileNames: Iterable<string>,
    chunks: Map<string, OutputChunk>
): Set<string> {
    const closure = new Set<string>();
    const pending = [...rootFileNames];

    while (pending.length > 0) {
        const fileName = pending.pop();
        if (closure.has(fileName)) continue;
        const chunk = chunks.get(fileName);
        if (!chunk) {
            throw new Error(`Imported JavaScript chunk was not generated: ${fileName}`);
        }
        closure.add(fileName);
        pending.push(...chunk.imports);
    }

    return closure;
}

/** Returns the union of any number of chunk sets. */
function unionChunkSets(...sets: Array<Set<string>>): Set<string> {
    return new Set(sets.flatMap((set) => [...set]));
}

/** Compresses chunks individually to model browser transfers with shared chunks cached once. */
function measureChunks(fileNames: Set<string>, chunks: Map<string, OutputChunk>): LumaBundleSize {
    const size: LumaBundleSize = {raw: 0, gzip: 0, brotli: 0};

    for (const fileName of fileNames) {
        const chunkSize = measureSource(chunks.get(fileName).code);
        size.raw += chunkSize.raw;
        size.gzip += chunkSize.gzip;
        size.brotli += chunkSize.brotli;
    }

    return size;
}

/** Measures one JavaScript source using the report's compression settings. */
function measureSource(source: string): LumaBundleSize {
    const buffer = Buffer.from(source);
    return {
        raw: buffer.byteLength,
        gzip: zlib.gzipSync(buffer, {level: 9}).byteLength,
        brotli: zlib.brotliCompressSync(buffer, {
            params: {[zlib.constants.BROTLI_PARAM_QUALITY]: 11}
        }).byteLength
    };
}

/** Returns true for code owned by the current direct WebGL renderer. */
function isClassicRendererModule(id: string, repositoryRoot: string): boolean {
    const normalizedId = id.replaceAll('\\', '/');
    const normalizedRoot = repositoryRoot.replaceAll('\\', '/');
    return normalizedId.startsWith(`${normalizedRoot}/src/webgl/`) ||
        normalizedId.startsWith(`${normalizedRoot}/src/shaders/`);
}

/**
 * Estimates code removable after luma replaces the direct WebGL renderer.
 *
 * This compresses Rolldown's tree-shaken module bodies before final minification,
 * so compressed bytes are directional rather than an acceptance-test baseline.
 */
async function estimateClassicRendererSavings(): Promise<LumaBundleSize> {
    const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
    const factoryBundle = await rolldown({
        input: {lumaFactory: LUMA_FACTORY_ENTRY_ID},
        platform: 'browser',
        plugins: [createEntryPlugin(repositoryRoot)],
        treeshake: true
    });
    let lumaFactoryModules: Set<string>;
    try {
        const factoryOutput = await factoryBundle.generate({format: 'esm', minify: true});
        lumaFactoryModules = new Set(factoryOutput.output.flatMap(
            (item) => item.type === 'chunk' ? Object.keys(item.modules) : []
        ));
    } finally {
        await factoryBundle.close();
    }

    const bundle = await rolldown({
        input: {luma: LUMA_ENTRY_ID},
        platform: 'browser',
        plugins: [createEntryPlugin(repositoryRoot)],
        treeshake: true
    });

    try {
        const output = await bundle.generate({
            format: 'esm',
            minify: false,
            entryFileNames: '[name].js',
            chunkFileNames: '[name]-[hash].js'
        });
        const classicRendererSource = output.output
            .filter((item): item is OutputChunk => item.type === 'chunk')
            .flatMap((chunk) => Object.entries(chunk.modules))
            .filter(([id]) => isClassicRendererModule(id, repositoryRoot) && !lumaFactoryModules.has(id))
            .map(([, details]) => details.code)
            .filter((code): code is string => Boolean(code))
            .join('\n');
        return measureSource(classicRendererSource);
    } finally {
        await bundle.close();
    }
}

/**
 * Bundles the public APIs as a consumer would and measures the JavaScript needed
 * for classic rendering and each optional luma device combination.
 */
export async function measureLumaBundleSizes(): Promise<LumaBundleSizeReport> {
    const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
    const bundle = await rolldown({
        input: {
            classic: CLASSIC_ENTRY_ID,
            luma: LUMA_ENTRY_ID
        },
        platform: 'browser',
        plugins: [createEntryPlugin(repositoryRoot)],
        treeshake: true
    });

    try {
        const output = await bundle.generate({
            format: 'esm',
            minify: true,
            entryFileNames: '[name].js',
            chunkFileNames: '[name]-[hash].js'
        });
        const chunks = new Map(
            output.output
                .filter((item): item is OutputChunk => item.type === 'chunk')
                .map((chunk) => [chunk.fileName, chunk])
        );
        const classicEntry = getEntryChunk(output, CLASSIC_ENTRY_ID);
        const lumaEntry = getEntryChunk(output, LUMA_ENTRY_ID);
        const webglEntry = getBackendChunk(lumaEntry, chunks, '@luma.gl/webgl');
        const webgpuEntry = getBackendChunk(lumaEntry, chunks, '@luma.gl/webgpu');
        const classicChunks = collectStaticClosure([classicEntry.fileName], chunks);
        const lumaStaticChunks = collectStaticClosure([lumaEntry.fileName], chunks);
        const webglChunks = collectStaticClosure([webglEntry.fileName], chunks);
        const webgpuChunks = collectStaticClosure([webgpuEntry.fileName], chunks);

        return {
            classic: measureChunks(classicChunks, chunks),
            'luma-webgl': measureChunks(unionChunkSets(lumaStaticChunks, webglChunks), chunks),
            'luma-webgpu': measureChunks(unionChunkSets(lumaStaticChunks, webgpuChunks), chunks),
            'luma-both': measureChunks(unionChunkSets(lumaStaticChunks, webglChunks, webgpuChunks), chunks)
        };
    } finally {
        await bundle.close();
    }
}

/** Formats bytes as decimal kilobytes to match the luma.gl bundle-size tracker. */
function formatKilobytes(bytes: number): string {
    return (bytes / 1000).toFixed(1);
}

/** Prints a copyable report when this file is run directly. */
async function printReport(): Promise<void> {
    const report = await measureLumaBundleSizes();
    const classicRendererSavings = await estimateClassicRendererSavings();
    const classic = report.classic;

    console.log('> The luma scenarios are additive: each still includes MapLibre\'s complete classic WebGL renderer.\n');
    console.log('| Scenario | Minified | Gzip | Brotli | Gzip delta vs classic |');
    console.log('| --- | ---: | ---: | ---: | ---: |');
    for (const scenario of SCENARIOS) {
        const size = report[scenario];
        const gzipDelta = size.gzip - classic.gzip;
        console.log(
            `| ${scenario} | ${formatKilobytes(size.raw)} kB | ${formatKilobytes(size.gzip)} kB | ${formatKilobytes(size.brotli)} kB | ${gzipDelta >= 0 ? '+' : ''}${formatKilobytes(gzipDelta)} kB |`
        );
    }
    console.log('\nExact bytes:');
    console.log(JSON.stringify(report, null, 4));
    console.log('\nEstimated removable direct WebGL renderer (tree-shaken module bodies before final minification):');
    console.log(JSON.stringify(classicRendererSavings, null, 4));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    await printReport();
}
