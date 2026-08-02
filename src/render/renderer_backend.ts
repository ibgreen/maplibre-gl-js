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

/**
 * Inputs available while an experimental renderer initializes.
 *
 * @internal
 */
export type RendererFactoryOptions = {
    /** Canvas that the renderer must present into. */
    canvas: HTMLCanvasElement;
    /** WebGL context preferences supplied through the map options. */
    canvasContextAttributes: WebGLContextAttributes;
    /** Aborted when initialization is superseded or the map is removed. */
    signal: AbortSignal;
};

/**
 * Resources returned by a renderer factory after initialization.
 *
 * @internal
 */
export type RendererBackendInitialization = {
    /** WebGL context used by legacy code, or `null` for a context-free backend. */
    webGLContext: WebGL2RenderingContext | null;
    /** Owner of the selected renderer's GPU lifecycle. */
    backend: RendererBackend;
    /** Draw table implemented by the selected renderer. */
    drawFunctions: DrawFunctions;
};

/**
 * Factory hidden behind the opaque {@link MapRenderer} value.
 *
 * @internal
 */
export type RendererBackendFactory = {
    initialize: (options: RendererFactoryOptions) => RendererBackendInitialization | Promise<RendererBackendInitialization>;
};

/**
 * GPU lifecycle operations required by the backend-neutral parts of Painter.
 *
 * @internal
 */
export interface RendererBackend {
    /** Stable discriminator for backend-specific code that has not yet crossed this seam. */
    readonly type: 'webgl' | 'luma';
    /** Buffer upload surface, or `null` when the legacy WebGL context provides it. */
    readonly uploadContext: RenderUploadContext | null;
    /** Resolves with a device-loss error, or `null` when loss uses WebGL DOM events. */
    readonly lost: Promise<Error> | null;
    /** Whether the backend can render stencil clipping masks for tiled sources. */
    supportsTileClipping(): boolean;
    /** Whether the backend can render layer stacks into intermediate textures. */
    supportsRenderToTexture(): boolean;
    /** Whether the backend supports globe projection. */
    supportsGlobe(): boolean;
    /** Whether the backend supports terrain rendering. */
    supportsTerrain(): boolean;
    /** Prepares visible tile resources before layer drawing starts. */
    prepareTileManager(tileManager: TileManager, painter: Painter): void;
    /** Resizes the backend drawing buffer. */
    resize(width: number, height: number, pixelRatio: number): void;
    /** Opens and clears the render work for one frame. */
    beginFrame(clearColor: Color): void;
    /** Ends and submits the render work for one frame. */
    endFrame(): void;
    /** Releases all resources owned by the backend. */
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
