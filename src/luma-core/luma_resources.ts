import {Resource} from '@luma.gl/core';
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
    if (device.type === 'webgpu') {
        const destroyVertexArray = vertexArray.destroy.bind(vertexArray);
        vertexArray.destroy = () => {
            destroyVertexArray();
            // luma.gl 9.4.0-beta.3's WebGPUVertexArray.destroy() is empty and does not
            // run base Resource teardown, leaving its active-resource count stale.
            if (!vertexArray.destroyed) Resource.prototype.destroy.call(vertexArray);
        };
    }
    const getMinimumAttributeLocation = (vertexBuffer: VertexBuffer): number => Math.min(...vertexBuffer.attributes.map((member) =>
        shaderLayout.attributes?.find((attribute) => attribute.name === member.name)?.location ?? Number.MAX_SAFE_INTEGER));
    const webGPUVertexBuffers = device.type === 'webgpu' ?
        vertexBuffers.slice().sort((left, right) => getMinimumAttributeLocation(left) - getMinimumAttributeLocation(right)) : [];
    for (const vertexBuffer of vertexBuffers) {
        if (!vertexBuffer.lumaBuffer) throw new Error('Expected an uploaded luma vertex buffer');
        if (device.type === 'webgpu') {
            vertexArray.setBuffer(webGPUVertexBuffers.indexOf(vertexBuffer), vertexBuffer.lumaBuffer as Buffer);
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

/** Issues one portable indexed draw despite luma 9.4 beta's backend option differences. */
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
