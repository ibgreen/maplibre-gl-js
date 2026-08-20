import type {TriangleIndexArray, LineIndexArray, LineStripIndexArray} from '../data/index_array_type.ts';
import type {StructArray, StructArrayMember} from '../util/struct_array.ts';
import type {IndexBuffer} from '../webgl/index_buffer.ts';
import type {VertexBuffer} from '../webgl/vertex_buffer.ts';

/** Minimal backend buffer shared by renderer upload implementations. */
export type BackendBuffer = {
    /** Replaces bytes beginning at an optional buffer offset. */
    write(data: ArrayBufferLike | ArrayBufferView, byteOffset?: number): void;
    /** Releases the GPU allocation. */
    destroy(): void;
};

/** Minimal device surface needed to upload shared bucket arrays. */
export type BackendDevice = {
    /** Creates the subset of GPU buffers needed by existing bucket uploads. */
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
    /** Optional backend device used when buffer wrappers do not own WebGL objects. */
    readonly device: BackendDevice | null;
    /** Uploads a MapLibre index array. */
    createIndexBuffer(array: TriangleIndexArray | LineIndexArray | LineStripIndexArray, dynamicDraw?: boolean): IndexBuffer;
    /** Uploads a MapLibre vertex struct array. */
    createVertexBuffer(array: StructArray, attributes: readonly StructArrayMember[], dynamicDraw?: boolean): VertexBuffer;
}
