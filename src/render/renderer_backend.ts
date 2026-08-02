import type {DrawFunctions} from './draw_functions.ts';
import type {Painter} from './painter.ts';
import type {TileManager} from '../tile/tile_manager.ts';
import type {Color} from '@maplibre/maplibre-gl-style-spec';
import type {RenderUploadContext} from './upload_context.ts';

const MAP_RENDERER_FACTORY = Symbol.for('maplibre-gl.renderer-factory');

/**
 * Opaque renderer selection returned by an optional renderer entry point.
 *
 * @experimental
 */
export type MapRenderer = Readonly<{
    type: 'maplibre-renderer';
    readonly __maplibre_renderer_factory_brand: never;
}>;

export type RendererFactoryOptions = {
    canvas: HTMLCanvasElement;
    canvasContextAttributes: WebGLContextAttributes;
    signal: AbortSignal;
};

export type RendererBackendInitialization = {
    webGLContext: WebGL2RenderingContext | null;
    backend: RendererBackend;
    drawFunctions: DrawFunctions;
};

export type RendererBackendFactory = {
    initialize: (options: RendererFactoryOptions) => RendererBackendInitialization | Promise<RendererBackendInitialization>;
};

/**
 * GPU lifecycle operations required by the backend-neutral parts of Painter.
 *
 * @internal
 */
export interface RendererBackend {
    readonly type: 'webgl' | 'luma';
    readonly device: unknown | null;
    readonly uploadContext: RenderUploadContext | null;
    readonly lost: Promise<Error> | null;
    supportsTileClipping(): boolean;
    supportsRenderToTexture(): boolean;
    supportsGlobe(): boolean;
    supportsTerrain(): boolean;
    prepareTileManager(tileManager: TileManager, painter: Painter): void;
    resize(width: number, height: number, pixelRatio: number): void;
    beginFrame(clearColor: Color): void;
    endFrame(): void;
    destroy(): void;
}

type InternalMapRenderer = {
    type: 'maplibre-renderer';
    [MAP_RENDERER_FACTORY]: RendererBackendFactory;
};

/**
 * Wraps an internal renderer factory in the public opaque renderer value.
 *
 * @internal
 */
export function createMapRenderer(factory: RendererBackendFactory): MapRenderer {
    return Object.freeze({
        type: 'maplibre-renderer' as const,
        [MAP_RENDERER_FACTORY]: factory
    }) as unknown as MapRenderer;
}

/**
 * Gets the internal factory from an opaque renderer value.
 *
 * @internal
 */
export function getRendererBackendFactory(renderer: MapRenderer): RendererBackendFactory {
    const factory = (renderer as unknown as InternalMapRenderer)?.[MAP_RENDERER_FACTORY];
    if (!factory) throw new Error('Invalid MapLibre renderer');
    return factory;
}
