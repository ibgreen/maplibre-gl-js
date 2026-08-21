import {describe, expect, test, vi} from 'vitest';

import {TriangleIndexArray, StructArrayLayout3i6} from '../data/array_types.g.ts';
import {Context} from './context.ts';
import type {BackendDevice} from '../render/upload_context.ts';
import {IndexBuffer} from './index_buffer.ts';
import {VertexBuffer} from './vertex_buffer.ts';
import {createNullGL} from '../util/test/null_gl.ts';
import {LumaUploadContext} from '../luma-core/luma_upload_context.ts';
import type {Device} from '@luma.gl/core';

describe('shared luma bucket resources', () => {
    test('creates vertex and index buffers without a WebGL context', () => {
        const backendBuffers = [
            {write: vi.fn(), destroy: vi.fn()},
            {write: vi.fn(), destroy: vi.fn()}
        ];
        const device = {createBuffer: vi.fn()
            .mockReturnValueOnce(backendBuffers[0])
            .mockReturnValueOnce(backendBuffers[1])};
        const uploadContext = new LumaUploadContext(device as unknown as Device);
        const vertices = new StructArrayLayout3i6();
        vertices.emplaceBack(1, 2, 3);
        const indices = new TriangleIndexArray();
        indices.emplaceBack(0, 0, 0);

        const vertexBuffer = uploadContext.createVertexBuffer(vertices, [{name: 'values', components: 3, type: 'Int16', offset: 0}], true);
        const indexBuffer = uploadContext.createIndexBuffer(indices, true);
        vertices.emplace(0, 4, 5, 6);
        vertexBuffer.updateData(vertices);
        indexBuffer.updateData(indices);
        vertexBuffer.destroy();
        indexBuffer.destroy();

        expect(vertexBuffer.context).toBeNull();
        expect(indexBuffer.context).toBeNull();
        expect(device.createBuffer).toHaveBeenCalledTimes(2);
        expect(backendBuffers[0].write).toHaveBeenCalledTimes(1);
        expect(backendBuffers[1].write).toHaveBeenCalledTimes(1);
        expect(backendBuffers[0].destroy).toHaveBeenCalledTimes(1);
        expect(backendBuffers[1].destroy).toHaveBeenCalledTimes(1);
    });

    test('updates and destroys backend vertex buffers', () => {
        const backendBuffer = {write: vi.fn(), destroy: vi.fn()};
        const device: BackendDevice = {createBuffer: vi.fn(() => backendBuffer)};
        const context = new Context(createNullGL(), device);
        const array = new StructArrayLayout3i6();
        array.emplaceBack(1, 2, 3);
        const buffer = new VertexBuffer(context, array, [{name: 'values', components: 3, type: 'Int16', offset: 0}], true);
        array.emplace(0, 4, 5, 6);
        buffer.updateData(array);
        buffer.destroy();

        expect(device.createBuffer).toHaveBeenCalledTimes(1);
        expect(backendBuffer.write).toHaveBeenCalledTimes(1);
        expect(backendBuffer.destroy).toHaveBeenCalledTimes(1);
    });

    test('destroys the index buffer and its per-bucket vertex arrays', () => {
        const backendBuffer = {write: vi.fn(), destroy: vi.fn()};
        const device: BackendDevice = {createBuffer: vi.fn(() => backendBuffer)};
        const context = new Context(createNullGL(), device);
        const indices = new TriangleIndexArray();
        indices.emplaceBack(0, 1, 2);
        const buffer = new IndexBuffer(context, indices);
        const vertexArray = {destroy: vi.fn()};
        buffer.lumaVertexArrays.set('pipeline', vertexArray);
        buffer.destroy();

        expect(backendBuffer.destroy).toHaveBeenCalledTimes(1);
        expect(vertexArray.destroy).toHaveBeenCalledTimes(1);
        expect(buffer.lumaVertexArrays.size).toBe(0);
    });
});
