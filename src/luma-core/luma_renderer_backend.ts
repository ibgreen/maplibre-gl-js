import {Buffer} from '@luma.gl/core';

import type {Device, RenderPass} from '@luma.gl/core';
import type {Color} from '@maplibre/maplibre-gl-style-spec';
import type {Painter} from '../render/painter.ts';
import type {RendererBackend} from '../render/renderer_backend.ts';
import type {TileManager} from '../tile/tile_manager.ts';
import {LumaUploadContext} from './luma_upload_context.ts';

type UniformArena = {
    buffer: Buffer;
    byteLength: number;
    byteOffset: number;
};

/** A device-aligned range within a backend-owned uniform buffer. */
export type UniformBufferBinding = {
    buffer: Buffer;
    offset: number;
    size: number;
};

/** A uniform binding represented by either a whole buffer or an arena range. */
export type UniformBinding = Buffer | UniformBufferBinding;

/** Lifecycle and resource owner for the experimental luma renderer. */
export class LumaRendererBackend implements RendererBackend {
    readonly type = 'luma' as const;
    /** luma device used for every resource and draw submitted by this backend. */
    readonly device: Device;
    /** Upload surface that creates buffers directly through the luma device. */
    readonly uploadContext: LumaUploadContext;
    /** Resolves with a MapLibre error when the luma device is lost. */
    readonly lost: Promise<Error>;

    private renderPass: RenderPass | null = null;
    private uniformArenas: UniformArena[] = [];
    private uniformArenaCursor = 0;
    private uniformArenaByteLength: number;
    private uniformBuffers: Array<{buffer: Buffer; byteLength: number}> = [];
    private uniformBufferCursor = 0;
    private resources = new Set<{destroy(): void}>();
    private unsupportedLayerIds = new Set<string>();
    private destroyed = false;

    /** Creates a luma lifecycle adapter for an initialized device. */
    constructor(
        device: Device,
        uniformArenaByteLength: number = 1024 * 1024
    ) {
        this.device = device;
        this.uploadContext = new LumaUploadContext(device);
        this.uniformArenaByteLength = uniformArenaByteLength;
        this.lost = device.lost.then(({message}) => new Error(`The luma ${device.type} device was lost: ${message}`));
    }

    /**
     * Classic stencil masks are bypassed because the luma 9.4 beta does not expose a
     * working WebGPU stencil attachment. Luma tile shaders apply portable
     * boundary and descendant-overlap clipping instead.
     */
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
    prepareTileManager(tileManager: TileManager, _painter: Painter): void {
        tileManager.prepareLuma(this.uploadContext);
    }

    /** Resizes luma's swap-chain drawing buffer. */
    resize(width: number, height: number): void {
        this.device.getDefaultCanvasContext().setDrawingBufferSize(width, height);
    }

    /** Begins the main on-screen render pass and clears color, depth, and stencil. */
    beginFrame(clearColor: Color): void {
        if (this.renderPass) throw new Error('A luma render pass is already active');
        this.uniformArenaCursor = 0;
        for (const arena of this.uniformArenas) arena.byteOffset = 0;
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
     * Writes an immutable, device-aligned uniform range into the current frame's
     * arena. Arena buffers are reset and reused only after the previous frame was
     * submitted, so resource counts grow only to the peak bytes in one frame.
     */
    writeUniforms(data: Float32Array | Uint8Array): UniformBinding {
        if (!this.renderPass) throw new Error('Uniform data can only be written during an active luma frame');
        if (data.byteLength === 0 || data.byteLength % 4 !== 0) {
            throw new Error(`Uniform data byte length must be a positive multiple of four: ${data.byteLength}`);
        }

        const maximumBindingByteLength = this.device.limits?.maxUniformBufferBindingSize || Number.MAX_SAFE_INTEGER;
        if (data.byteLength > maximumBindingByteLength) {
            throw new Error(`Uniform data requires ${data.byteLength} bytes, exceeding the device limit of ${maximumBindingByteLength}`);
        }

        // luma 9.4.0-beta.3 declares buffer-range bindings in core and implements them
        // in WebGL2, but its WebGPU bind-group helper drops range objects. Keep
        // distinct pooled buffers there until a stable luma release includes the
        // adapter implementation, preserving correct deferred command encoding.
        if (this.device.type === 'webgpu') return this.writeDiscreteUniforms(data);

        const alignment = Math.max(4, this.device.limits?.minUniformBufferOffsetAlignment || 256);
        const allocationByteLength = alignTo(data.byteLength, alignment);
        let arena = this.uniformArenas[this.uniformArenaCursor];
        while (arena && alignTo(arena.byteOffset, alignment) + allocationByteLength > arena.byteLength) {
            arena = this.uniformArenas[++this.uniformArenaCursor];
        }
        if (!arena) {
            const byteLength = alignTo(Math.max(this.uniformArenaByteLength, allocationByteLength), alignment);
            const buffer = this.device.createBuffer({
                byteLength,
                usage: Buffer.UNIFORM | Buffer.COPY_DST
            });
            arena = {buffer, byteLength, byteOffset: 0};
            this.uniformArenas[this.uniformArenaCursor] = arena;
        }

        const byteOffset = alignTo(arena.byteOffset, alignment);
        arena.buffer.write(data, byteOffset);
        arena.byteOffset = byteOffset + allocationByteLength;
        return {buffer: arena.buffer, offset: byteOffset, size: data.byteLength};
    }

    private writeDiscreteUniforms(data: Float32Array | Uint8Array): Buffer {
        const byteLength = alignTo(Math.max(256, data.byteLength), 4);
        let allocation = this.uniformBuffers[this.uniformBufferCursor++];
        if (allocation && allocation.byteLength < byteLength) {
            allocation.buffer.destroy();
            allocation = undefined;
        }
        if (!allocation) {
            allocation = {
                buffer: this.device.createBuffer({byteLength, usage: Buffer.UNIFORM | Buffer.COPY_DST}),
                byteLength
            };
            this.uniformBuffers[this.uniformBufferCursor - 1] = allocation;
        }
        allocation.buffer.write(data);
        return allocation.buffer;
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
        for (const arena of this.uniformArenas) arena.buffer.destroy();
        this.uniformArenas = [];
        for (const allocation of this.uniformBuffers) allocation.buffer.destroy();
        this.uniformBuffers = [];
        this.device.destroy();
    }
}

function alignTo(value: number, alignment: number): number {
    return Math.ceil(value / alignment) * alignment;
}
