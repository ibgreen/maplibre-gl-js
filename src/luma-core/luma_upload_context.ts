import type {Device} from '@luma.gl/core';

import type {TriangleIndexArray, LineIndexArray, LineStripIndexArray} from '../data/index_array_type.ts';
import type {RenderUploadContext, BackendDevice} from '../render/upload_context.ts';
import type {StructArray, StructArrayMember} from '../util/struct_array.ts';
import {IndexBuffer} from '../webgl/index_buffer.ts';
import {VertexBuffer} from '../webgl/vertex_buffer.ts';

/** Backend-neutral upload context backed directly by a luma device. */
export class LumaUploadContext implements RenderUploadContext {
    /** Narrow device view consumed by shared buffer wrappers. */
    readonly device: BackendDevice;

    /** Creates an upload context that owns no WebGL state. */
    constructor(device: Device) {
        this.device = device;
    }

    /** Creates an index buffer directly on the luma device. */
    createIndexBuffer(array: TriangleIndexArray | LineIndexArray | LineStripIndexArray, dynamicDraw?: boolean): IndexBuffer {
        return new IndexBuffer(null, array, dynamicDraw, this.device);
    }

    /** Creates a vertex buffer directly on the luma device. */
    createVertexBuffer(array: StructArray, attributes: readonly StructArrayMember[], dynamicDraw?: boolean): VertexBuffer {
        return new VertexBuffer(null, array, attributes, dynamicDraw, this.device);
    }
}
