
import type {
    StructArray,
    StructArrayMember
} from '../util/struct_array.ts';

import type {Program} from './program.ts';
import type {Context} from './context.ts';
import type {BackendBuffer, BackendDevice} from '../render/upload_context.ts';

/**
 * An Enum for AttributeType
 */
const AttributeType = {
    Int8: 'BYTE',
    Uint8: 'UNSIGNED_BYTE',
    Int16: 'SHORT',
    Uint16: 'UNSIGNED_SHORT',
    Int32: 'INT',
    Uint32: 'UNSIGNED_INT',
    Float32: 'FLOAT'
};

/**
 * @internal
 * The `VertexBuffer` class turns a `StructArray` into a WebGL buffer. Each member of the StructArray's
 * Struct type is converted to a WebGL attribute.
 */
export class VertexBuffer {
    length: number;
    attributes: readonly StructArrayMember[];
    itemSize: number;
    dynamicDraw: boolean;
    context: Context | null;
    /** Optional backend device used to replace the luma buffer after repacking. */
    private device: BackendDevice | null;
    buffer: WebGLBuffer | null;
    /** Backend buffer used by luma instead of a directly managed WebGL buffer. */
    lumaBuffer: BackendBuffer | null;
    /** Whether one-byte vertices are expanded to WebGPU's minimum vertex stride. */
    private lumaVertexBytePadding: boolean;

    /**
     * @param dynamicDraw - Whether this buffer will be repeatedly updated.
     */
    constructor(
        context: Context | null,
        array: StructArray,
        attributes: readonly StructArrayMember[],
        dynamicDraw?: boolean,
        device: BackendDevice | null = context?.device ?? null
    ) {
        this.length = array.length;
        this.attributes = attributes;
        this.itemSize = array.bytesPerElement;
        this.dynamicDraw = Boolean(dynamicDraw);

        this.context = context;
        this.device = device;
        this.buffer = null;
        this.lumaBuffer = null;
        this.lumaVertexBytePadding = false;

        if (device) {
            this.lumaBuffer = device.createBuffer({
                data: new Uint8Array(array.arrayBuffer),
                usage: 0x0020 | 0x0008
            });
        } else {
            if (!context) throw new Error('A WebGL context or backend device is required to create a vertex buffer');
            const gl = context.gl;
            this.buffer = gl.createBuffer();
            context.bindVertexBuffer.set(this.buffer);
            gl.bufferData(gl.ARRAY_BUFFER, array.arrayBuffer, this.dynamicDraw ? gl.DYNAMIC_DRAW : gl.STATIC_DRAW);
        }

        if (!this.dynamicDraw) {
            array.freeBufferAfterUpload();
        }
    }

    bind(): void {
        if (!this.buffer) return;
        if (!this.context) throw new Error('Cannot bind a WebGL vertex buffer without a WebGL context');
        this.context.bindVertexBuffer.set(this.buffer);
    }

    updateData(array: StructArray): void {
        if (array.length !== this.length) throw new Error(`Length of new data is ${array.length}, which doesn't match current length of ${this.length}`);
        if (this.lumaBuffer) {
            this.lumaBuffer.write(this.lumaVertexBytePadding ? this.getPaddedVertexBytes(array) : new Uint8Array(array.arrayBuffer));
        } else {
            const gl = this.context?.gl;
            if (!gl) throw new Error('Cannot update a WebGL vertex buffer without a WebGL context');
            this.bind();
            gl.bufferSubData(gl.ARRAY_BUFFER, 0, array.arrayBuffer);
        }
    }

    /**
     * Expands a tightly packed byte attribute to a WebGPU-compatible four-byte
     * vertex stride while keeping its shader-visible value in the first byte.
     */
    setLumaVertexBytePadding(array: StructArray): void {
        const device = this.device;
        if (!device || !this.lumaBuffer) return;
        this.lumaVertexBytePadding = true;
        this.itemSize = 4;
        this.lumaBuffer.destroy();
        this.lumaBuffer = device.createBuffer({
            data: this.getPaddedVertexBytes(array),
            usage: 0x0020 | 0x0008
        });
    }

    private getPaddedVertexBytes(array: StructArray): Uint8Array {
        const source = new Uint8Array(array.arrayBuffer, 0, array.length * array.bytesPerElement);
        const padded = new Uint8Array(source.length * 4);
        for (let index = 0; index < source.length; index++) padded[index * 4] = source[index];
        return padded;
    }

    enableAttributes(gl: WebGL2RenderingContext, program: Program<any>): void {
        for (const member of this.attributes) {
            const attribute = program.attributes[member.name];
            if (attribute !== undefined) {
                gl.enableVertexAttribArray(attribute.location);
            }
        }
    }

    /**
     * Set the attribute pointers in a WebGL context
     * @param gl - The WebGL context
     * @param program - The active WebGL program
     * @param vertexOffset - Index of the starting vertex of the segment
     */
    setVertexAttribPointers(gl: WebGL2RenderingContext, program: Program<any>, vertexOffset?: number | null): void {
        for (const member of this.attributes) {
            const attribute = program.attributes[member.name];

            if (attribute !== undefined) {
                const offset = member.offset + (this.itemSize * (vertexOffset || 0));
                if (attribute.isInteger) {
                    gl.vertexAttribIPointer(
                        attribute.location,
                        member.components,
                        gl[AttributeType[member.type]],
                        this.itemSize,
                        offset
                    );
                } else {
                    gl.vertexAttribPointer(
                        attribute.location,
                        member.components,
                        gl[AttributeType[member.type]],
                        false,
                        this.itemSize,
                        offset
                    );
                }
            }
        }
    }

    /**
     * Destroy the GL buffer bound to the given WebGL context
     */
    destroy(): void {
        if (this.buffer) {
            const gl = this.context?.gl;
            if (!gl) throw new Error('Cannot destroy a WebGL vertex buffer without a WebGL context');
            gl.deleteBuffer(this.buffer);
            this.buffer = null;
        }
        this.lumaBuffer?.destroy();
        this.lumaBuffer = null;
    }
}
