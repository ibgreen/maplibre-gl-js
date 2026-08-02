import type {TriangleIndexArray, LineIndexArray, LineStripIndexArray} from '../data/index_array_type.ts';
import type {StructArray, StructArrayMember} from '../util/struct_array.ts';
import type {IndexBuffer} from '../webgl/index_buffer.ts';
import type {VertexBuffer} from '../webgl/vertex_buffer.ts';

/** Minimal backend buffer shared by renderer upload implementations. */
export type BackendBuffer = {
    write(data: ArrayBufferLike | ArrayBufferView, byteOffset?: number): void;
    destroy(): void;
};

/** Minimal device surface needed to upload shared bucket arrays. */
export type BackendDevice = {
    createBuffer(props: {
        data?: ArrayBuffer | ArrayBufferView;
        usage?: number;
        indexType?: 'uint16';
    }): BackendBuffer;
};

/**
 * Backend-neutral buffer factory used by buckets, paint attributes, and tile meshes.
 *
 * @internal
 */
export interface RenderUploadContext {
    readonly device: BackendDevice | null;
    createIndexBuffer(array: TriangleIndexArray | LineIndexArray | LineStripIndexArray, dynamicDraw?: boolean): IndexBuffer;
    createVertexBuffer(array: StructArray, attributes: readonly StructArrayMember[], dynamicDraw?: boolean): VertexBuffer;
}
