import {describe, expect, test, vi} from 'vitest';
import {selectLumaDevice} from './device_selection.ts';

describe('selectLumaDevice', () => {
    test('auto prefers WebGPU', async () => {
        const createDevice = vi.fn(async (type) => type);
        await expect(selectLumaDevice('auto', createDevice, new AbortController().signal)).resolves.toBe('webgpu');
        expect(createDevice).toHaveBeenCalledTimes(1);
    });

    test('auto falls back to WebGL2 after WebGPU initialization fails', async () => {
        const createDevice = vi.fn(async (type) => {
            if (type === 'webgpu') throw new Error('WebGPU failed');
            return type;
        });
        await expect(selectLumaDevice('auto', createDevice, new AbortController().signal)).resolves.toBe('webgl2');
        expect(createDevice.mock.calls.map(([type]) => type)).toEqual(['webgpu', 'webgl2']);
    });

    test.each(['webgpu', 'webgl2'] as const)('explicit %s never falls back', async (deviceType) => {
        const createDevice = vi.fn(async () => {
            throw new Error(`${deviceType} failed`);
        });
        await expect(selectLumaDevice(deviceType, createDevice, new AbortController().signal)).rejects.toThrow(`${deviceType} failed`);
        expect(createDevice).toHaveBeenCalledTimes(1);
        expect(createDevice).toHaveBeenCalledWith(deviceType);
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
