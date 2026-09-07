import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

import pixelmatch from 'pixelmatch';
import {PNG} from 'pngjs';
import puppeteer, {type Browser, type Page} from 'puppeteer';
import {createServer, type ViteDevServer} from 'vite';
import {afterAll, beforeAll, describe, expect, test} from 'vitest';

const directory = path.dirname(fileURLToPath(import.meta.url));
const repositoryRoot = path.resolve(directory, '../../..');

type DeviceType = 'webgl2' | 'webgpu';
type RendererType = DeviceType | 'maplibre';
type RenderResult = {errors: string[]; actualDeviceType: string};
type ResourceCounts = Record<string, number>;
type RenderStyle = {
    sprite?: string;
    glyphs?: string;
    sources?: Record<string, {tiles?: string[]}>;
    metadata?: {test?: {width?: number; height?: number}};
    [key: string]: unknown;
};

async function renderFixture(page: Page, style: object, rendererType: RendererType): Promise<PNG> {
    const result = await page.evaluate((parameters) => window.renderLumaStyle(parameters.style, parameters.rendererType), {style, rendererType});
    expect(result.errors).toEqual([]);
    expect(result.actualDeviceType).toBe(rendererType === 'webgl2' || rendererType === 'maplibre' ? 'webgl' : 'webgpu');
    const mapElement = await page.$('#map');
    return PNG.sync.read(Buffer.from(await mapElement.screenshot({omitBackground: true})));
}

async function compareFixture(page: Page, fixture: string, deviceType: DeviceType, origin: string, useReferenceRenderer = false): Promise<number> {
    const fixtureDirectory = path.join(repositoryRoot, 'test/integration/render/tests', fixture);
    const style: RenderStyle = JSON.parse(fs.readFileSync(path.join(fixtureDirectory, 'style.json'), 'utf8'));
    style.sprite &&= style.sprite.replace('local://', `${origin}/test/integration/assets/`);
    style.glyphs &&= style.glyphs.replace('local://', `${origin}/test/integration/assets/`);
    for (const source of Object.values(style.sources || {})) {
        source.tiles &&= source.tiles.map((url) => url.replace('local://', `${origin}/test/integration/assets/`));
    }

    try {
        let expected: PNG;
        if (useReferenceRenderer) {
            expected = await renderFixture(page, style, 'maplibre');
        } else {
            expected = PNG.sync.read(fs.readFileSync(path.join(fixtureDirectory, 'expected.png')));
            style.metadata ||= {};
            style.metadata.test ||= {};
            style.metadata.test.width ??= expected.width;
            style.metadata.test.height ??= expected.height;
        }
        if (useReferenceRenderer) await page.evaluate(() => window.removeLumaMap());
        const actual = await renderFixture(page, style, deviceType);
        expect([actual.width, actual.height]).toEqual([expected.width, expected.height]);
        return pixelmatch(actual.data, expected.data, undefined, expected.width, expected.height, {threshold: 0.1285}) / (expected.width * expected.height);
    } finally {
        await page.evaluate(() => window.removeLumaMap());
    }
}

declare global {
    interface Window {
        renderLumaStyle: (style: object, rendererType: RendererType) => Promise<RenderResult>;
        reloadLumaStyle: (style: object, reloadCount: number) => Promise<{counts: ResourceCounts[]; errors: string[]}>;
        removeLumaMap: () => void;
        beginWebGLContextTracking: () => void;
        endWebGLContextTracking: () => string[];
        hasLumaPainterContext: () => boolean;
        lumaTestReady: boolean;
        lumaTestErrors: string[];
    }
}

describe('luma browser rendering', () => {
    let server: ViteDevServer;
    let browser: Browser;
    let page: Page;
    let origin: string;
    let webgpuAvailable = false;
    let webgpuSkipReason = 'WebGPU is unavailable in this test environment';

    beforeAll(async () => {
        server = await createServer({root: repositoryRoot, logLevel: 'silent', server: {host: '127.0.0.1', port: 0, watch: null}});
        await server.listen();
        const address = server.httpServer.address();
        if (!address || typeof address === 'string') throw new Error('Vite did not expose a test port');
        origin = `http://127.0.0.1:${address.port}`;
        const systemChrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
        browser = await puppeteer.launch({
            headless: true,
            executablePath: fs.existsSync(systemChrome) ? systemChrome : undefined,
            args: ['--enable-unsafe-webgpu', '--enable-features=AllowSwiftShaderFallback,UnsafeWebGPU', '--enable-unsafe-swiftshader']
        });
        page = await browser.newPage();
        page.on('console', (message) => {
            if (message.type() === 'error' || message.type() === 'warn') console.log(`[browser ${message.type()}] ${message.text()}`);
        });
        page.on('pageerror', (error) => console.log(`[browser pageerror] ${error instanceof Error ? error.message : String(error)}`));
        await page.setViewport({width: 64, height: 64, deviceScaleFactor: 1});
        await page.goto(`${origin}/test/integration/assets/luma-test-page.html`, {waitUntil: 'load'});
        await page.waitForFunction(() => window.lumaTestReady, {timeout: 15000});

        // WebGPU is optional on the CI runners. Probe the complete luma path
        // once so unsupported adapters skip the matrix instead of turning every
        // fixture into a misleading rendering failure. The probe also catches
        // runners that expose navigator.gpu but immediately lose the device.
        const adapterStatus = await page.evaluate(async () => {
            if (!navigator.gpu) return {available: false, reason: 'navigator.gpu is not available'};
            try {
                const adapter = await navigator.gpu.requestAdapter();
                return adapter ? {available: true} : {available: false, reason: 'No WebGPU adapter is available'};
            } catch (error) {
                return {available: false, reason: error instanceof Error ? error.message : String(error)};
            }
        });
        if (!adapterStatus.available) {
            webgpuSkipReason = adapterStatus.reason || webgpuSkipReason;
        } else {
            const probeStyle = {
                version: 8,
                sources: {},
                layers: [{id: 'webgpu-probe', type: 'background', paint: {'background-color': '#336699'}}]
            };
            try {
                const result = await page.evaluate((style) => window.renderLumaStyle(style, 'webgpu'), probeStyle);
                const lateErrors = await page.evaluate(() => window.lumaTestErrors);
                const errors = [...result.errors, ...lateErrors];
                webgpuAvailable = result.actualDeviceType === 'webgpu' && errors.length === 0;
                if (!webgpuAvailable) webgpuSkipReason = errors.join('; ') || 'The WebGPU device was lost during initialization';
            } catch (error) {
                webgpuSkipReason = error instanceof Error ? error.message : String(error);
            } finally {
                await page.evaluate(() => window.removeLumaMap());
            }
        }
    }, 30000);

    afterAll(async () => {
        await page?.close();
        await browser?.close();
        await server?.close();
    });

    test('WebGPU initialization never requests a WebGL context', async (context) => {
        context.skip(!webgpuAvailable, webgpuSkipReason);
        const style = {
            version: 8,
            sources: {},
            layers: [{id: 'background', type: 'background', paint: {'background-color': '#336699'}}]
        };
        await page.evaluate(() => window.beginWebGLContextTracking());
        try {
            await renderFixture(page, style, 'webgpu');
            expect(await page.evaluate(() => window.endWebGLContextTracking())).toEqual([]);
        } finally {
            await page.evaluate(() => {
                window.endWebGLContextTracking();
                window.removeLumaMap();
            });
        }
    }, 30000);

    test('luma WebGL2 does not construct the classic Painter context', async () => {
        const style = {
            version: 8,
            sources: {},
            layers: [{id: 'background', type: 'background', paint: {'background-color': '#336699'}}]
        };
        try {
            await renderFixture(page, style, 'webgl2');
            expect(await page.evaluate(() => window.hasLumaPainterContext())).toBe(false);
        } finally {
            await page.evaluate(() => window.removeLumaMap());
        }
    }, 30000);

    const fixtures = [
        ['solid background', 'background-color/literal', 0.00025],
        ['patterned background', 'background-pattern/literal', 0.0025],
        ['pitched background pattern', 'background-pattern/pitch', 0.0025],
        ['rotated background pattern', 'background-pattern/rotated', 0.0025],
        ['data-driven circle color', 'circle-color/property-function', 0.0025],
        ['data-driven circle radius', 'circle-radius/property-function', 0.0025],
        ['circle radius from global state', 'circle-radius/global-state', 0.0025],
        ['circle blur and stroke', 'circle-blur/literal-stroke', 0.0025],
        ['circle opacity blending', 'circle-opacity/blending', 0.0025],
        ['circle translation', 'circle-translate/literal', 0.0025],
        ['circle pitch alignment and map scale', 'circle-pitch-alignment/map-scale-map', 0.0025],
        ['circle feature-state update', 'feature-state/promote-id-circle', 0.0025],
        ['circle multipolygon geometry', 'circle-geometry/multipolygon', 0.0025],
        ['solid fill', 'fill-color/literal', 0.0025],
        ['data-driven fill color', 'fill-color/property-function', 0.0025],
        ['translucent fill', 'fill-color/opacity', 0.0025],
        ['implicit fill outline antialiasing', 'fill-outline-color/default', 0.004],
        ['explicit fill outline antialiasing', 'fill-outline-color/literal', 0.004],
        ['fill tile-boundary clipping', 'fill-outside-tile', 0.0025],
        ['fallback tile overlap clipping', 'sparse-tileset/overdraw', 0.0025],
        ['line opacity', 'line-opacity/literal', 0.004],
        ['line blur', 'line-blur/literal', 0.004],
        ['line gap width', 'line-gap-width/literal', 0.004],
        ['constant dashed line', 'line-dasharray/literal/line-width-constant', 0.006],
        ['raster brightness', 'raster-brightness/literal', 0.01],
        ['point text', 'text-field/literal', 0.02],
        ['point SDF icon', 'icon-image/literal', 0.02]
    ] as const;

    for (const deviceType of ['webgl2', 'webgpu'] as const) {
        test.for(fixtures)(`${deviceType} matches %s`, {timeout: 30000}, async ([_name, fixture, threshold], context) => {
            context.skip(deviceType === 'webgpu' && !webgpuAvailable, webgpuSkipReason);
            expect(await compareFixture(page, fixture, deviceType, origin)).toBeLessThanOrEqual(threshold);
        });

        test(`${deviceType} matches circle sort keys`, async (context) => {
            context.skip(deviceType === 'webgpu' && !webgpuAvailable, webgpuSkipReason);
            expect(await compareFixture(page, 'circle-sort-key/data-driven', deviceType, origin, true)).toBeLessThanOrEqual(0.00025);
        }, 30000);

        test(`${deviceType} keeps GPU resources bounded across style reloads and resize`, async (context) => {
            context.skip(deviceType === 'webgpu' && !webgpuAvailable, webgpuSkipReason);
            const fixtureDirectory = path.join(repositoryRoot, 'test/integration/render/tests/background-pattern/literal');
            const style: RenderStyle = JSON.parse(fs.readFileSync(path.join(fixtureDirectory, 'style.json'), 'utf8'));
            style.sprite &&= style.sprite.replace('local://', `${origin}/test/integration/assets/`);
            try {
                await renderFixture(page, style, deviceType);
                const result = await page.evaluate((parameters) => window.reloadLumaStyle(parameters.style, 3), {style});
                expect(result.errors).toEqual([]);
                expect(result.counts).toHaveLength(4);
                for (const counts of result.counts.slice(1)) expect(counts).toEqual(result.counts[0]);
            } finally {
                await page.evaluate(() => window.removeLumaMap());
            }
        }, 30000);
    }
});
