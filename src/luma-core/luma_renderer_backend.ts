import {Buffer} from '@luma.gl/core';

import type {Device, RenderPass} from '@luma.gl/core';
import type {Color} from '@maplibre/maplibre-gl-style-spec';
import type {Painter} from '../render/painter.ts';
import type {RendererBackend} from '../render/renderer_backend.ts';
import type {TileManager} from '../tile/tile_manager.ts';

/** Lifecycle and resource owner for the experimental luma renderer. */
export class LumaRendererBackend implements RendererBackend {
    readonly type = 'luma' as const;
    readonly device: Device;
    readonly lost: Promise<Error>;

    private renderPass: RenderPass | null = null;
    private uniformBuffers: Buffer[] = [];
    private uniformBufferCursor = 0;
    private resources = new Set<{destroy(): void}>();
    private unsupportedLayerIds = new Set<string>();
    private compatibilityWebGLContext: WebGL2RenderingContext | null;
    private destroyed = false;

    /** Creates a luma lifecycle adapter for an initialized device. */
    constructor(device: Device, compatibilityWebGLContext: WebGL2RenderingContext | null = null) {
        this.device = device;
        this.compatibilityWebGLContext = compatibilityWebGLContext;
        this.lost = device.lost.then(({message}) => new Error(`The luma ${device.type} device was lost: ${message}`));
    }

    /** Tile stencil clipping is outside the first luma milestone. */
    supportsTileClipping(): boolean {
        return false;
    }

    /** Offscreen render-to-texture passes are outside the first luma milestone. */
    supportsRenderToTexture(): boolean {
        return false;
    }

    /** Globe projection is outside the first luma milestone. */
    supportsGlobe(): boolean {
        return false;
    }

    /** Terrain rendering is outside the first luma milestone. */
    supportsTerrain(): boolean {
        return false;
    }

    /** Uploads supported tile buckets through their existing CPU arrays. */
    prepareTileManager(tileManager: TileManager, painter: Painter): void {
        tileManager.prepareLuma(painter.context);
    }

    /** Resizes luma's swap-chain drawing buffer. */
    resize(width: number, height: number): void {
        this.device.getDefaultCanvasContext().setDrawingBufferSize(width, height);
    }

    /** Begins the main on-screen render pass and clears color, depth, and stencil. */
    beginFrame(clearColor: Color): void {
        if (this.renderPass) throw new Error('A luma render pass is already active');
        this.uniformBufferCursor = 0;
        const framebuffer = this.device.getDefaultCanvasContext().getCurrentFramebuffer({
            depthStencilFormat: 'depth24plus'
        });
        this.renderPass = this.device.beginRenderPass({
            framebuffer,
            clearColor: [clearColor.r, clearColor.g, clearColor.b, clearColor.a],
            clearDepth: 1
        });
    }

    /** Returns the active render pass. */
    getRenderPass(): RenderPass {
        if (!this.renderPass) throw new Error('No luma render pass is active');
        return this.renderPass;
    }

    /**
     * Allocates a bounded per-frame uniform buffer. Buffers are reused on later
     * frames, so resource counts grow only to the peak draws in one frame.
     */
    writeUniforms(data: Float32Array): Buffer {
        let buffer = this.uniformBuffers[this.uniformBufferCursor++];
        if (!buffer) {
            buffer = this.device.createBuffer({
                byteLength: 256,
                usage: Buffer.UNIFORM | Buffer.COPY_DST
            });
            this.uniformBuffers.push(buffer);
        }
        buffer.write(data);
        return buffer;
    }

    /** Registers a backend-owned cached resource for deterministic teardown. */
    registerResource<T extends {destroy(): void}>(resource: T): T {
        this.resources.add(resource);
        return resource;
    }

    /** Destroys and forgets a backend-owned resource that has been replaced. */
    releaseResource(resource: {destroy(): void}): void {
        this.resources.delete(resource);
        resource.destroy();
    }

    /** Warns only once for each unsupported style layer. */
    warnUnsupported(layerId: string, layerType: string): void {
        if (this.unsupportedLayerIds.has(layerId)) return;
        this.unsupportedLayerIds.add(layerId);
        console.warn(`Layer '${layerId}' (${layerType}) is not supported by the experimental luma renderer and was skipped.`);
    }

    /** Ends and submits the current render pass. */
    endFrame(): void {
        if (!this.renderPass) return;
        this.renderPass.end();
        this.renderPass = null;
        this.device.submit();
    }

    /** Releases every backend-owned resource and the luma device. */
    destroy(): void {
        if (this.destroyed) return;
        this.destroyed = true;
        this.renderPass?.end();
        this.renderPass = null;
        for (const resource of this.resources) resource.destroy();
        this.resources.clear();
        for (const buffer of this.uniformBuffers) buffer.destroy();
        this.uniformBuffers = [];
        this.compatibilityWebGLContext?.getExtension('WEBGL_lose_context')?.loseContext();
        this.compatibilityWebGLContext = null;
        this.device.destroy();
    }
}
