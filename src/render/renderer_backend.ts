import type {Painter} from './painter.ts';
import type {TileManager} from '../tile/tile_manager.ts';
import type {Color} from '@maplibre/maplibre-gl-style-spec';
import type {RenderUploadContext} from './upload_context.ts';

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
