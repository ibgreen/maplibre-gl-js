import '../../src/css/maplibre-gl.css';
import * as maplibregl from '../../src/index.ts';
import {createLumaRenderer} from '../../src/luma-core/index.ts';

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

let map: maplibregl.Map | null = null;
let renderGeneration = 0;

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

    const renderer = rendererSelect.value as RendererType;
    const rendererOptions: Pick<MapOptions, 'renderer'> | Record<string, never> = renderer === 'maplibre' ? {} : {
        renderer: createLumaRenderer({deviceType: renderer})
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
    nextMap.on('error', (event) => {
        if (generation !== renderGeneration) return;
        const message = event.error?.message || String(event.error);
        setStatus('error', 'Renderer error', message);
    });

    try {
        await nextMap.once('load');
        if (generation !== renderGeneration) return;
        const rendererLabel = rendererSelect.selectedOptions[0]?.textContent || renderer;
        setStatus('ready', rendererLabel, `${basemapSelect.selectedOptions[0]?.textContent} rendered with ${rendererLabel}`);
    } catch (error) {
        if (generation !== renderGeneration) return;
        setStatus('error', 'Initialization failed', error instanceof Error ? error.message : String(error));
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
void renderMap();
