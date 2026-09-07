import type {Bindings, Buffer, BufferLayout, Device, RenderPass, RenderPipeline, ShaderLayout, VertexArray, VertexFormat} from '@luma.gl/core';
import type {Segment} from '../data/segment.ts';
import type {StructArrayMember} from '../util/struct_array.ts';
import type {IndexBuffer} from '../webgl/index_buffer.ts';
import type {VertexBuffer} from '../webgl/vertex_buffer.ts';

/** Converts a MapLibre struct member to a luma vertex format. */
export function getVertexFormat(member: StructArrayMember): VertexFormat {
    const componentSuffix = member.components === 1 ? '' : `x${member.components}`;
    switch (member.type) {
        case 'Int8': return `sint8${componentSuffix}` as VertexFormat;
        case 'Uint8': return `uint8${componentSuffix}` as VertexFormat;
        case 'Int16': return `sint16${componentSuffix}` as VertexFormat;
        case 'Uint16': return `uint16${componentSuffix}` as VertexFormat;
        case 'Int32': return `sint32${componentSuffix}` as VertexFormat;
        case 'Uint32': return `uint32${componentSuffix}` as VertexFormat;
        case 'Float32': return `float32${componentSuffix}` as VertexFormat;
    }
}

/** Creates a luma buffer layout for one interleaved MapLibre vertex buffer. */
export function createBufferLayout(name: string, vertexBuffer: VertexBuffer, vertexOffset: number): BufferLayout {
    return {
        name,
        byteStride: vertexBuffer.itemSize,
        attributes: vertexBuffer.attributes.map((member) => ({
            attribute: member.name,
            format: getVertexFormat(member),
            byteOffset: member.offset + vertexOffset * vertexBuffer.itemSize
        }))
    };
}

/** Returns a bucket-owned vertex array for a particular pipeline and segment offset. */
export function getVertexArray(
    device: Device,
    key: string,
    shaderLayout: ShaderLayout,
    vertexBuffers: VertexBuffer[],
    indexBuffer: IndexBuffer,
    vertexOffset: number
): VertexArray {
    let vertexArray = indexBuffer.lumaVertexArrays.get(key) as VertexArray | undefined;
    if (vertexArray) return vertexArray;

    const bufferVertexOffset = device.type === 'webgpu' ? 0 : vertexOffset;
    const bufferLayout = vertexBuffers.map((vertexBuffer, index) => createBufferLayout(`buffer${index}`, vertexBuffer, bufferVertexOffset));
    vertexArray = device.createVertexArray({shaderLayout, bufferLayout});
    for (const [bufferIndex, vertexBuffer] of vertexBuffers.entries()) {
        if (!vertexBuffer.lumaBuffer) throw new Error('Expected an uploaded luma vertex buffer');
        if (device.type === 'webgpu') {
            // luma 9.4 resolves WebGPU physical shader slots from the logical
            // BufferLayout name. The source array is deliberately not ordered by
            // shader location: paint attributes retain MapLibre configuration order.
            const bufferSlot = vertexArray.getBufferSlot(`buffer${bufferIndex}`);
            if (bufferSlot === null) throw new Error(`Missing luma vertex-buffer slot ${bufferIndex}`);
            vertexArray.setBuffer(bufferSlot, vertexBuffer.lumaBuffer as Buffer);
        } else {
            for (const member of vertexBuffer.attributes) {
                const attribute = shaderLayout.attributes?.find((candidate) => candidate.name === member.name);
                if (attribute) vertexArray.setBuffer(attribute.location, vertexBuffer.lumaBuffer as Buffer);
            }
        }
    }
    if (!indexBuffer.lumaBuffer) throw new Error('Expected an uploaded luma index buffer');
    vertexArray.setIndexBuffer(indexBuffer.lumaBuffer as Buffer);
    indexBuffer.lumaVertexArrays.set(key, vertexArray);
    return vertexArray;
}

/** Issues one portable indexed draw despite luma 9.4's backend option differences. */
export function drawIndexed(
    pipeline: RenderPipeline,
    renderPass: RenderPass,
    vertexArray: VertexArray,
    segment: Segment,
    bindings: Bindings,
    indicesPerPrimitive: 2 | 3 = 3
): void {
    const indexCount = segment.primitiveLength * indicesPerPrimitive;
    const firstIndex = segment.primitiveOffset * indicesPerPrimitive;
    if (pipeline.device.type === 'webgpu') {
        pipeline.draw({renderPass, vertexArray, indexCount, firstIndex, baseVertex: segment.vertexOffset, bindings});
    } else {
        pipeline.draw({renderPass, vertexArray, vertexCount: indexCount, firstVertex: firstIndex * 2, bindings});
    }
}
