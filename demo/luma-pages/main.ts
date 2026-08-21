import '../../src/css/maplibre-gl.css';
import * as maplibregl from '../../src/index.ts';
import {createLumaRenderer, type LumaRendererErrorContext} from '../../src/luma-core/index.ts';

import './style.css';

import type {MapOptions, StyleSpecification} from '../../src/index.ts';

type RendererType = 'maplibre' | 'webgl2' | 'webgpu';
type BasemapType = keyof typeof VECTOR_BASEMAPS | keyof typeof RASTER_TILE_URLS;

const CARTO_ATTRIBUTION = '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors &copy; <a href="https://carto.com/attributions">CARTO</a>';
const VECTOR_BASEMAPS = {
    'positron-vector': 'https://basemaps.cartocdn.com/gl/positron-gl-style/style.json',
    'voyager-vector': 'https://basemaps.cartocdn.com/gl/voyager-gl-style/style.json',
    'dark-matter-vector': 'https://basemaps.cartocdn.com/gl/dark-matter-gl-style/style.json'
} as const;
const RASTER_TILE_URLS = {
    'positron-raster': 'https://a.basemaps.cartocdn.com/light_all/{z}/{x}/{y}.png',
    'voyager-raster': 'https://a.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}.png',
    'dark-matter-raster': 'https://a.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}.png'
} as const;

const basemapSelect = getElement<HTMLSelectElement>('basemap-select');
const rendererSelect = getElement<HTMLSelectElement>('renderer-select');
const statusElement = getElement<HTMLSpanElement>('status');
const statusIndicator = getElement<HTMLSpanElement>('status-indicator');
const performanceElement = getElement<HTMLSpanElement>('performance');
const diagnosticsElement = getElement<HTMLDetailsElement>('diagnostics');
const diagnosticsSummaryElement = getElement<HTMLElement>('diagnostics-summary');
const diagnosticsLogElement = getElement<HTMLPreElement>('diagnostics-log');
const diagnosticsClearElement = getElement<HTMLButtonElement>('diagnostics-clear');

let map: maplibregl.Map | null = null;
let renderGeneration = 0;
let lastRenderTime = 0;
let smoothedFrameTime = 0;
let diagnosticEntries: string[] = [];
let lastDiagnosticKey = '';

maplibregl.setWorkerUrl(new URL('maplibre-gl-worker.mjs', document.baseURI).href);

/** Returns an element and fails immediately when the static page markup is incomplete. */
function getElement<ElementType extends HTMLElement>(id: string): ElementType {
    const element = document.getElementById(id);
    if (!element) throw new Error(`Missing #${id}`);
    return element as ElementType;
}

/** Creates a minimal MapLibre style for one CARTO raster tile set. */
function createRasterStyle(tileUrl: string): StyleSpecification {
    return {
        version: 8,
        sources: {
            carto: {
                type: 'raster',
                tiles: [tileUrl],
                tileSize: 256,
                attribution: CARTO_ATTRIBUTION,
                maxzoom: 20
            }
        },
        layers: [{
            id: 'carto',
            type: 'raster',
            source: 'carto',
            paint: {'raster-fade-duration': 0}
        }]
    };
}

/** Resolves a selector key to a hosted vector style or an inline raster style. */
function getBasemapStyle(basemap: BasemapType): string | StyleSpecification {
    if (basemap in VECTOR_BASEMAPS) return VECTOR_BASEMAPS[basemap as keyof typeof VECTOR_BASEMAPS];
    return createRasterStyle(RASTER_TILE_URLS[basemap as keyof typeof RASTER_TILE_URLS]);
}

/** Updates the compact renderer status displayed in the control panel. */
function setStatus(state: 'loading' | 'ready' | 'error', message: string, detail = ''): void {
    statusElement.textContent = message;
    statusElement.title = detail;
    statusElement.dataset.state = state;
    statusIndicator.dataset.state = state;
}

/** Formats an error-like browser value without assuming it is serializable. */
function formatDiagnosticValue(value: unknown): string {
    if (value instanceof Error) return value.stack || `${value.name}: ${value.message}`;
    if (typeof value === 'string') return value;
    try {
        return JSON.stringify(value, null, 2) || String(value);
    } catch {
        return String(value);
    }
}

/** Returns a readable description of a luma or browser error context. */
function formatDiagnosticContext(context: unknown): string {
    if (!context) return '';
    if (isLumaErrorContext(context)) {
        const attemptDetails = context.attempts?.map((attempt, index) =>
            `${index + 1}. ${attempt.deviceType}: ${attempt.message}`
        );
        return [
            `Phase: ${context.phase}`,
            `Device path: ${context.deviceType}`,
            context.attemptIndex !== undefined && `Attempt: ${context.attemptIndex + 1}`,
            context.canRetry !== undefined && `Fallback available: ${context.canRetry ? 'yes' : 'no'}`,
            attemptDetails?.length && `Failed attempts:\n${attemptDetails.join('\n')}`,
            context.deviceContext && `Device context: ${String(context.deviceContext)}`
        ].filter(Boolean).join('\n');
    }
    const description = String(context);
    if (description !== '[object Object]') return description;
    return (context as {constructor?: {name?: string}}).constructor?.name || description;
}

/** Narrows an unknown diagnostic value to the luma renderer callback context. */
function isLumaErrorContext(context: unknown): context is LumaRendererErrorContext {
    return Boolean(context && typeof context === 'object' && 'phase' in context && 'deviceType' in context);
}

/** Adds an error to the visible diagnostics panel and opens it for mobile QA. */
function reportDiagnostic(source: string, error: unknown, context?: unknown): void {
    const timestamp = new Date().toISOString().slice(11, 23);
    const contextDescription = formatDiagnosticContext(context);
    const errorDescription = formatDiagnosticValue(error);
    const diagnosticKey = [source, errorDescription, contextDescription].join('\n');
    const entry = [`[${timestamp}] ${source}`, errorDescription, contextDescription && `Context: ${contextDescription}`]
        .filter(Boolean)
        .join('\n');
    // Keep the panel useful when a failing tile or frame reports the same error repeatedly.
    if (lastDiagnosticKey === diagnosticKey) return;
    lastDiagnosticKey = diagnosticKey;
    diagnosticEntries.push(entry);
    diagnosticEntries = diagnosticEntries.slice(-20);
    diagnosticsLogElement.textContent = diagnosticEntries.join('\n\n');
    diagnosticsSummaryElement.textContent = `Diagnostics · ${diagnosticEntries.length} error${diagnosticEntries.length === 1 ? '' : 's'}`;
    diagnosticsElement.open = true;
}

/** Clears errors captured during the current demo session. */
function clearDiagnostics(): void {
    diagnosticEntries = [];
    lastDiagnosticKey = '';
    diagnosticsLogElement.textContent = '';
    diagnosticsSummaryElement.textContent = 'Diagnostics · no errors captured';
    diagnosticsElement.open = false;
}

/** Reports luma errors and shows fallback progress without hiding the error details. */
function reportLumaError(error: Error, context: LumaRendererErrorContext): void {
    reportDiagnostic('luma.gl device onError', error, context);
    if (context.phase !== 'selection') return;

    const deviceLabel = context.deviceType === 'webgpu-compatibility' ?
        'WebGPU compatibility' : context.deviceType === 'webgpu' ? 'WebGPU core' : 'WebGL2';
    setStatus(
        context.canRetry ? 'loading' : 'error',
        context.canRetry ? `Trying fallback after ${deviceLabel}…` : `${deviceLabel} unavailable`,
        error.message
    );
}

/** Resets the interactive frame-time readout when the selected renderer changes. */
function resetPerformanceMeasurement(): void {
    lastRenderTime = 0;
    smoothedFrameTime = 0;
    performanceElement.textContent = 'Move map to measure FPS';
}

/** Updates a smoothed FPS sample from consecutive MapLibre render events. */
function recordRenderPerformance(): void {
    const renderTime = performance.now();
    const frameTime = renderTime - lastRenderTime;
    lastRenderTime = renderTime;
    // Ignore the first frame after an idle period: its interval includes time
    // during which MapLibre correctly did not request animation frames.
    if (frameTime <= 0 || frameTime > 250) return;
    smoothedFrameTime = smoothedFrameTime ? smoothedFrameTime * 0.8 + frameTime * 0.2 : frameTime;
    performanceElement.textContent = `${Math.round(1000 / smoothedFrameTime)} FPS · ${smoothedFrameTime.toFixed(1)} ms`;
}

/** Recreates the map with the selected style and renderer while preserving the camera. */
async function renderMap(): Promise<void> {
    const generation = ++renderGeneration;
    const camera = map ? {
        center: map.getCenter(),
        zoom: map.getZoom(),
        bearing: map.getBearing(),
        pitch: map.getPitch()
    } : {
        center: [-74.006, 40.7128] as [number, number],
        zoom: 11.5,
        bearing: 0,
        pitch: 0
    };
    map?.remove();
    map = null;
    setStatus('loading', 'Initializing…');
    resetPerformanceMeasurement();

    const renderer = rendererSelect.value as RendererType;
    const rendererOptions: Pick<MapOptions, 'renderer'> | Record<string, never> = renderer === 'maplibre' ? {} : {
        renderer: createLumaRenderer({
            deviceType: renderer,
            onError: reportLumaError
        })
    };
    const nextMap = new maplibregl.Map({
        container: 'map',
        style: getBasemapStyle(basemapSelect.value as BasemapType),
        ...camera,
        ...rendererOptions,
        fadeDuration: 0
    });
    map = nextMap;
    nextMap.addControl(new maplibregl.NavigationControl(), 'bottom-right');
    nextMap.on('render', () => {
        if (generation === renderGeneration) recordRenderPerformance();
    });
    nextMap.on('error', (event) => {
        if (generation !== renderGeneration) return;
        const message = event.error?.message || String(event.error);
        setStatus('error', 'Renderer error', message);
        reportDiagnostic('MapLibre error event', event.error);
    });

    try {
        await nextMap.once('load');
        if (generation !== renderGeneration) return;
        const rendererLabel = rendererSelect.selectedOptions[0]?.textContent || renderer;
        setStatus('ready', 'Ready', `${basemapSelect.selectedOptions[0]?.textContent} rendered with ${rendererLabel}`);
    } catch (error) {
        if (generation !== renderGeneration) return;
        setStatus('error', 'Initialization failed', error instanceof Error ? error.message : String(error));
        reportDiagnostic('Renderer initialization', error);
    }

    const url = new URL(location.href);
    url.searchParams.set('basemap', basemapSelect.value);
    url.searchParams.set('renderer', rendererSelect.value);
    history.replaceState(null, '', url);
}

const query = new URL(location.href).searchParams;
const requestedBasemap = query.get('basemap');
const requestedRenderer = query.get('renderer');
if (requestedBasemap && [...Object.keys(VECTOR_BASEMAPS), ...Object.keys(RASTER_TILE_URLS)].includes(requestedBasemap)) {
    basemapSelect.value = requestedBasemap;
}
if (requestedRenderer && ['maplibre', 'webgl2', 'webgpu'].includes(requestedRenderer)) {
    rendererSelect.value = requestedRenderer;
} else {
    rendererSelect.value = 'webgpu';
}

basemapSelect.addEventListener('change', renderMap);
rendererSelect.addEventListener('change', renderMap);
diagnosticsClearElement.addEventListener('click', clearDiagnostics);
window.onerror = (message, source, line, column, error) => {
    const location = source ? `${source}:${line || 0}:${column || 0}` : undefined;
    reportDiagnostic('window.onerror', error || message, location);
    return false;
};
window.addEventListener('unhandledrejection', (event) => {
    reportDiagnostic('unhandled promise rejection', event.reason);
});
void renderMap();
