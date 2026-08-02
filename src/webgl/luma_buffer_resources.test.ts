import {describe, expect, test, vi} from 'vitest';

import {TriangleIndexArray, StructArrayLayout3i6} from '../data/array_types.g.ts';
import {Context} from './context.ts';
import type {BackendDevice} from '../render/upload_context.ts';
import {IndexBuffer} from './index_buffer.ts';
import {VertexBuffer} from './vertex_buffer.ts';
import {createNullGL} from '../util/test/null_gl.ts';

describe('shared luma bucket resources', () => {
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

        expect(device.createBuffer).toHaveBeenCalledOnce();
        expect(backendBuffer.write).toHaveBeenCalledOnce();
        expect(backendBuffer.destroy).toHaveBeenCalledOnce();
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

        expect(backendBuffer.destroy).toHaveBeenCalledOnce();
        expect(vertexArray.destroy).toHaveBeenCalledOnce();
        expect(buffer.lumaVertexArrays.size).toBe(0);
    });
});
