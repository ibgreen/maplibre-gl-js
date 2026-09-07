
import type {StructArray} from '../util/struct_array.ts';
import type {TriangleIndexArray, LineIndexArray, LineStripIndexArray} from '../data/index_array_type.ts';
import type {Context} from './context.ts';
import type {BackendBuffer, BackendDevice} from '../render/upload_context.ts';

type BackendVertexArray = {destroy(): void; destroyed?: boolean};

/**
 * @internal
 * an index buffer class
 */
export class IndexBuffer {
    context: Context | null;
    buffer: WebGLBuffer | null;
    /** Backend buffer used by luma instead of a directly managed WebGL buffer. */
    lumaBuffer: BackendBuffer | null;
    /** Cached luma vertex arrays whose index binding and lifetime follow this buffer. */
    lumaVertexArrays: globalThis.Map<string, BackendVertexArray>;
    dynamicDraw: boolean;

    constructor(
        context: Context | null,
        array: TriangleIndexArray | LineIndexArray | LineStripIndexArray,
        dynamicDraw?: boolean,
        device: BackendDevice | null = context?.device ?? null
    ) {
        this.context = context;
        this.buffer = null;
        this.lumaBuffer = null;
        this.lumaVertexArrays = new globalThis.Map();
        this.dynamicDraw = Boolean(dynamicDraw);

        if (device) {
            this.lumaBuffer = device.createBuffer({
                data: new Uint8Array(array.arrayBuffer),
                usage: 0x0010 | 0x0008,
                indexType: 'uint16'
            });
        } else {
            if (!context) throw new Error('A WebGL context or backend device is required to create an index buffer');
            const gl = context.gl;
            this.buffer = gl.createBuffer();

            // The bound index buffer is part of vertex array object state. We don't want to
            // modify whatever VAO happens to be currently bound, so make sure the default
            // vertex array provided by the context is bound instead.
            this.context.unbindVAO();

            context.bindElementBuffer.set(this.buffer);
            gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, array.arrayBuffer, this.dynamicDraw ? gl.DYNAMIC_DRAW : gl.STATIC_DRAW);
        }

        if (!this.dynamicDraw) {
            array.freeBufferAfterUpload();
        }
    }

    bind(): void {
        if (!this.buffer) return;
        if (!this.context) throw new Error('Cannot bind a WebGL index buffer without a WebGL context');
        this.context.bindElementBuffer.set(this.buffer);
    }

    updateData(array: StructArray): void {
        if (!this.dynamicDraw) throw new Error('Attempted to update data while not in dynamic mode.');
        if (this.lumaBuffer) {
            this.lumaBuffer.write(new Uint8Array(array.arrayBuffer));
        } else {
            const context = this.context;
            if (!context) throw new Error('Cannot update a WebGL index buffer without a WebGL context');
            const gl = context.gl;
            // The right VAO will get this buffer re-bound later in VertexArrayObject.bind
            // See https://github.com/mapbox/mapbox-gl-js/issues/5620
            context.unbindVAO();
            this.bind();
            gl.bufferSubData(gl.ELEMENT_ARRAY_BUFFER, 0, array.arrayBuffer);
        }
    }

    destroy(): void {
        if (this.buffer) {
            const gl = this.context?.gl;
            if (!gl) throw new Error('Cannot destroy a WebGL index buffer without a WebGL context');
            gl.deleteBuffer(this.buffer);
            this.buffer = null;
        }
        this.lumaBuffer?.destroy();
        this.lumaBuffer = null;
        for (const vertexArray of this.lumaVertexArrays.values()) {
            vertexArray.destroy();
            // WebGPU vertex arrays are CPU-only luma helpers. In luma 9.4 their
            // public destroy() is intentionally a no-op, so release the base
            // Resource bookkeeping when the helper remains marked as active.
            if (vertexArray.destroyed === false) {
                const destroyResource = (vertexArray as unknown as {destroyResource?: () => void}).destroyResource;
                destroyResource?.call(vertexArray);
            }
        }
        this.lumaVertexArrays.clear();
    }
}
