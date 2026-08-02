
import type {StructArray} from '../util/struct_array.ts';
import type {TriangleIndexArray, LineIndexArray, LineStripIndexArray} from '../data/index_array_type.ts';
import type {Context} from './context.ts';
import type {BackendBuffer} from '../render/upload_context.ts';

type BackendVertexArray = {destroy(): void};

/**
 * @internal
 * an index buffer class
 */
export class IndexBuffer {
    context: Context;
    buffer: WebGLBuffer | null;
    lumaBuffer: BackendBuffer | null;
    lumaVertexArrays: globalThis.Map<string, BackendVertexArray>;
    dynamicDraw: boolean;

    constructor(context: Context, array: TriangleIndexArray | LineIndexArray | LineStripIndexArray, dynamicDraw?: boolean) {
        this.context = context;
        const gl = context.gl;
        this.buffer = null;
        this.lumaBuffer = null;
        this.lumaVertexArrays = new globalThis.Map();
        this.dynamicDraw = Boolean(dynamicDraw);

        if (context.device) {
            this.lumaBuffer = context.device.createBuffer({
                data: new Uint8Array(array.arrayBuffer),
                usage: 0x0010 | 0x0008,
                indexType: 'uint16'
            });
        } else {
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
        if (this.buffer) this.context.bindElementBuffer.set(this.buffer);
    }

    updateData(array: StructArray): void {
        const gl = this.context.gl;
        if (!this.dynamicDraw) throw new Error('Attempted to update data while not in dynamic mode.');
        if (this.lumaBuffer) {
            this.lumaBuffer.write(new Uint8Array(array.arrayBuffer));
        } else {
            // The right VAO will get this buffer re-bound later in VertexArrayObject.bind
            // See https://github.com/mapbox/mapbox-gl-js/issues/5620
            this.context.unbindVAO();
            this.bind();
            gl.bufferSubData(gl.ELEMENT_ARRAY_BUFFER, 0, array.arrayBuffer);
        }
    }

    destroy(): void {
        const gl = this.context.gl;
        if (this.buffer) {
            gl.deleteBuffer(this.buffer);
            this.buffer = null;
        }
        this.lumaBuffer?.destroy();
        this.lumaBuffer = null;
        for (const vertexArray of this.lumaVertexArrays.values()) vertexArray.destroy();
        this.lumaVertexArrays.clear();
    }
}
