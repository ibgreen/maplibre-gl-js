import {Color} from '@maplibre/maplibre-gl-style-spec';
import {describe, expect, test, vi} from 'vitest';

import {LumaRendererBackend} from './luma_renderer_backend.ts';
import type {Device} from '@luma.gl/core';

function createTestBackend() {
    const buffers: Array<{write: ReturnType<typeof vi.fn>; destroy: ReturnType<typeof vi.fn>}> = [];
    const renderPass = {end: vi.fn(), setParameters: vi.fn()};
    const device = {
        type: 'webgpu',
        lost: new Promise(() => {}),
        createBuffer: vi.fn(() => {
            const buffer = {write: vi.fn(), destroy: vi.fn()};
            buffers.push(buffer);
            return buffer;
        }),
        getDefaultCanvasContext: () => ({
            setDrawingBufferSize: vi.fn(),
            getCurrentFramebuffer: vi.fn(() => ({}))
        }),
        beginRenderPass: vi.fn(() => renderPass),
        submit: vi.fn(),
        destroy: vi.fn()
    } as unknown as Device;
    return {backend: new LumaRendererBackend(device), device, buffers, renderPass};
}

describe('LumaRendererBackend', () => {
    test('reuses uniform buffers at the next frame and destroys them', () => {
        const {backend, device, buffers} = createTestBackend();
        backend.beginFrame(Color.transparent);
        backend.writeUniforms(new Float32Array([1]));
        backend.writeUniforms(new Float32Array([2]));
        backend.endFrame();
        backend.beginFrame(Color.transparent);
        backend.writeUniforms(new Float32Array([3]));
        backend.endFrame();

        expect(device.createBuffer).toHaveBeenCalledTimes(2);
        expect(buffers[0].write).toHaveBeenCalledTimes(2);
        backend.destroy();
        expect(buffers.every((buffer) => buffer.destroy.mock.calls.length === 1)).toBe(true);
        expect(device.destroy).toHaveBeenCalledOnce();
    });

    test('warns once for each unsupported layer id', () => {
        const {backend} = createTestBackend();
        const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
        backend.warnUnsupported('roads', 'line');
        backend.warnUnsupported('roads', 'line');
        backend.warnUnsupported('labels', 'symbol');
        expect(warning).toHaveBeenCalledTimes(2);
        backend.destroy();
        warning.mockRestore();
    });
});
