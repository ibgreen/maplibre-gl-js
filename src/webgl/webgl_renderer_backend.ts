import type {RendererBackend} from '../render/renderer_backend.ts';
import type {Painter} from '../render/painter.ts';
import type {TileManager} from '../tile/tile_manager.ts';
import type {Color} from '@maplibre/maplibre-gl-style-spec';

/**
 * Lifecycle adapter for the built-in WebGL renderer.
 *
 * @internal
 */
export class WebGLRendererBackend implements RendererBackend {
    readonly type = 'webgl' as const;
    readonly device = null;
    readonly uploadContext = null;
    readonly lost = null;

    supportsTileClipping(): boolean {
        return true;
    }

    supportsRenderToTexture(): boolean {
        return true;
    }

    supportsGlobe(): boolean {
        return true;
    }

    supportsTerrain(): boolean {
        return true;
    }

    prepareTileManager(tileManager: TileManager, painter: Painter): void {
        tileManager.prepare(painter.context);
    }

    resize(): void {
        // Painter owns the WebGL viewport and canvas sizing.
    }

    beginFrame(_clearColor: Color): void {
        // The legacy Painter path clears WebGL at the existing render boundary.
    }

    endFrame(): void {
        // WebGL commands are submitted immediately.
    }

    destroy(): void {
        // Painter owns all legacy WebGL resources.
    }
}
