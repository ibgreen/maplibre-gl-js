import {describe, expect, test, vi} from 'vitest';
import {selectLumaDevice} from './device_selection.ts';

describe('selectLumaDevice', () => {
    test('auto prefers a core WebGPU device', async () => {
        const createDevice = vi.fn(async (type) => type);
        await expect(selectLumaDevice('auto', createDevice, new AbortController().signal)).resolves.toBe('webgpu-core');
        expect(createDevice).toHaveBeenCalledTimes(1);
    });

    test('auto uses compatibility WebGPU before falling back to WebGL2', async () => {
        const createDevice = vi.fn(async (type) => {
            if (type !== 'webgl2') throw new Error('WebGPU failed');
            return type;
        });
        await expect(selectLumaDevice('auto', createDevice, new AbortController().signal)).resolves.toBe('webgl2');
        expect(createDevice.mock.calls.map(([type]) => type)).toEqual([
            'webgpu-core',
            'webgpu-compatibility',
            'webgl2'
        ]);
    });

    test('explicit WebGPU tries compatibility mode without falling back to WebGL2', async () => {
        const createDevice = vi.fn(async (_deviceType) => {
            throw new Error('WebGPU failed');
        });
        await expect(selectLumaDevice('webgpu', createDevice, new AbortController().signal)).rejects.toThrow('WebGPU failed');
        expect(createDevice.mock.calls.map(([type]) => type)).toEqual(['webgpu-core', 'webgpu-compatibility']);
    });

    test('explicit WebGL2 never falls back', async () => {
        const createDevice = vi.fn(async () => {
            throw new Error('WebGL2 failed');
        });
        await expect(selectLumaDevice('webgl2', createDevice, new AbortController().signal)).rejects.toThrow('WebGL2 failed');
        expect(createDevice).toHaveBeenCalledOnce();
        expect(createDevice).toHaveBeenCalledWith('webgl2');
    });

    test('an abort prevents automatic fallback', async () => {
        const abortController = new AbortController();
        const createDevice = vi.fn(async () => {
            abortController.abort();
            throw new Error('aborted');
        });
        await expect(selectLumaDevice('auto', createDevice, abortController.signal)).rejects.toThrow('aborted');
        expect(createDevice).toHaveBeenCalledTimes(1);
    });
});
