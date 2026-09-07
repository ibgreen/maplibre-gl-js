import {Color} from '@maplibre/maplibre-gl-style-spec';
import {describe, expect, test, vi} from 'vitest';

import {LumaRendererBackend} from './luma_renderer_backend.ts';
import type {Device} from '@luma.gl/core';

function createTestBackend(
    uniformArenaByteLength = 512,
    maximumUniformBindingByteLength = 65536,
    deviceType: 'webgl' | 'webgpu' = 'webgl',
    lost: Promise<{message: string}> = new Promise(() => {})
) {
    const buffers: Array<{write: ReturnType<typeof vi.fn>; destroy: ReturnType<typeof vi.fn>}> = [];
    const renderPass = {end: vi.fn(), setParameters: vi.fn()};
    const device = {
        type: deviceType,
        limits: {
            minUniformBufferOffsetAlignment: 256,
            maxUniformBufferBindingSize: maximumUniformBindingByteLength
        },
        lost,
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
    return {backend: new LumaRendererBackend(device, uniformArenaByteLength), device, buffers, renderPass};
}

describe('LumaRendererBackend', () => {
    test('packs aligned uniform ranges into bounded arenas and reuses them next frame', () => {
        const {backend, device, buffers} = createTestBackend();
        const firstData = new Float32Array([1, 2, 3, 4]);
        const secondData = new Float32Array([5, 6, 7, 8]);
        const thirdData = new Float32Array([9, 10, 11, 12]);

        backend.beginFrame(Color.transparent);
        const firstBinding = backend.writeUniforms(firstData);
        const secondBinding = backend.writeUniforms(secondData);
        const thirdBinding = backend.writeUniforms(thirdData);
        backend.endFrame();

        expect(device.createBuffer).toHaveBeenCalledTimes(2);
        expect(firstBinding).toEqual({buffer: buffers[0], offset: 0, size: 16});
        expect(secondBinding).toEqual({buffer: buffers[0], offset: 256, size: 16});
        expect(thirdBinding).toEqual({buffer: buffers[1], offset: 0, size: 16});
        expect(buffers[0].write).toHaveBeenNthCalledWith(1, firstData, 0);
        expect(buffers[0].write).toHaveBeenNthCalledWith(2, secondData, 256);

        backend.beginFrame(Color.transparent);
        const reusedBinding = backend.writeUniforms(firstData);
        backend.endFrame();

        expect(device.createBuffer).toHaveBeenCalledTimes(2);
        expect(reusedBinding).toEqual({buffer: buffers[0], offset: 0, size: 16});
        backend.destroy();
        expect(buffers.every((buffer) => buffer.destroy.mock.calls.length === 1)).toBe(true);
        expect(device.destroy).toHaveBeenCalledOnce();
    });

    test('validates uniform writes and device binding limits', () => {
        const {backend} = createTestBackend(512, 128);
        expect(() => backend.writeUniforms(new Float32Array([1]))).toThrow(/active luma frame/);
        backend.beginFrame(Color.transparent);
        expect(() => backend.writeUniforms(new Uint8Array())).toThrow(/positive multiple of four/);
        expect(() => backend.writeUniforms(new Uint8Array(2))).toThrow(/positive multiple of four/);
        expect(() => backend.writeUniforms(new Float32Array(33))).toThrow(/device limit of 128/);
        backend.endFrame();
        backend.destroy();
    });

    test('uses aligned uniform ranges for WebGPU', () => {
        const {backend, device, buffers} = createTestBackend(512, 65536, 'webgpu');
        const firstData = new Float32Array([1]);
        const secondData = new Float32Array([2]);

        backend.beginFrame(Color.transparent);
        const firstBinding = backend.writeUniforms(firstData);
        const secondBinding = backend.writeUniforms(secondData);
        backend.endFrame();
        backend.beginFrame(Color.transparent);
        const reusedBinding = backend.writeUniforms(secondData);
        backend.endFrame();

        expect(device.createBuffer).toHaveBeenCalledTimes(1);
        expect(firstBinding).toEqual({buffer: buffers[0], offset: 0, size: 4});
        expect(secondBinding).toEqual({buffer: buffers[0], offset: 256, size: 4});
        expect(reusedBinding).toEqual({buffer: buffers[0], offset: 0, size: 4});
        expect(buffers[0].write).toHaveBeenCalledTimes(3);
        backend.destroy();
        expect(buffers.every((buffer) => buffer.destroy.mock.calls.length === 1)).toBe(true);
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

    test('does not report intentional device destruction as device loss', async () => {
        let resolveLost!: (value: {message: string}) => void;
        const lost = new Promise<{message: string}>((resolve) => {
            resolveLost = resolve;
        });
        const {backend} = createTestBackend(512, 65536, 'webgpu', lost);

        backend.destroy();
        resolveLost({message: 'Device was destroyed.'});

        const result = await Promise.race([backend.lost.then(() => 'reported'), Promise.resolve('pending')]);
        expect(result).toBe('pending');
    });
});
