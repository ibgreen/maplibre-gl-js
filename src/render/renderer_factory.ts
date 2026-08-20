import type {Painter} from './painter.ts';
import type {ITransform} from '../geo/transform_interface.ts';

const MAP_RENDERER_FACTORY = Symbol.for('maplibre-gl.renderer-factory');

/**
 * Opaque renderer selection returned by an optional renderer entry point.
 *
 * Renderer implementations remain internal so MapLibre can evolve its graphics
 * architecture without making the renderer interface part of the public API.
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
    /** Canvas context preferences supplied through the map options. */
    canvasContextAttributes: WebGLContextAttributes;
    /** Transform instance that the renderer must keep in sync with the map. */
    transform: ITransform;
    /** Aborted when initialization is superseded or the map is removed. */
    signal: AbortSignal;
};

/**
 * Resources returned after an experimental renderer initializes.
 *
 * @internal
 */
export type RendererInitialization = {
    /** Painter-compatible renderer used by the rest of MapLibre. */
    painter: Painter;
    /** Optional device-loss notification for renderers without WebGL DOM events. */
    lost?: Promise<Error>;
};

/**
 * Factory hidden behind the opaque {@link MapRenderer} value.
 *
 * @internal
 */
export type RendererFactory = {
    /** Initializes a renderer synchronously or asynchronously. */
    initialize: (options: RendererFactoryOptions) => RendererInitialization | Promise<RendererInitialization>;
};

type InternalMapRenderer = {
    type: 'maplibre-renderer';
    [MAP_RENDERER_FACTORY]: RendererFactory;
};

/**
 * Wraps an internal renderer factory in the public opaque renderer value.
 *
 * Optional renderer entry points use this helper; it is intentionally not
 * exported from the main `maplibre-gl` entry point.
 *
 * @internal
 */
export function createMapRenderer(factory: RendererFactory): MapRenderer {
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
export function getRendererFactory(renderer: MapRenderer): RendererFactory {
    const factory = (renderer as unknown as InternalMapRenderer)?.[MAP_RENDERER_FACTORY];
    if (!factory) throw new Error('Invalid MapLibre renderer');
    return factory;
}
