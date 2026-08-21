import {describe, expect, test, vi} from 'vitest';
import {selectLumaDevice} from './device_selection.ts';

describe('selectLumaDevice', () => {
    test('auto prefers WebGPU', async () => {
        const createDevice = vi.fn(async (type) => type);
        await expect(selectLumaDevice('auto', createDevice, new AbortController().signal)).resolves.toBe('webgpu');
        expect(createDevice).toHaveBeenCalledTimes(1);
    });

    test('auto tries compatibility WebGPU before WebGL2', async () => {
        const createDevice = vi.fn(async (type) => {
            if (type !== 'webgl2') throw new Error(`${type} failed`);
            return type;
        });
        await expect(selectLumaDevice('auto', createDevice, new AbortController().signal)).resolves.toBe('webgl2');
        expect(createDevice.mock.calls.map(([type]) => type)).toEqual(['webgpu', 'webgpu-compatibility', 'webgl2']);
    });

    test('explicit WebGPU tries compatibility WebGPU without falling back to WebGL2', async () => {
        const createDevice = vi.fn(async (_deviceType: string) => {
            throw new Error('WebGPU failed');
        });
        await expect(selectLumaDevice('webgpu', createDevice, new AbortController().signal)).rejects.toThrow('Unable to create a luma webgpu device');
        expect(createDevice.mock.calls.map(([type]) => type)).toEqual(['webgpu', 'webgpu-compatibility']);
    });

    test('reports each failed attempt with retry information', async () => {
        const createDevice = vi.fn(async (_deviceType: string) => {
            throw new Error('WebGPU failed');
        });
        const onError = vi.fn();
        await expect(selectLumaDevice('webgpu', createDevice, new AbortController().signal, onError)).rejects.toThrow('Unable to create a luma webgpu device');
        expect(onError.mock.calls.map(([, context]) => context)).toEqual([
            {
                attempts: [{deviceType: 'webgpu', message: 'WebGPU failed'}],
                deviceType: 'webgpu',
                attemptIndex: 0,
                canRetry: true
            },
            {
                attempts: [
                    {deviceType: 'webgpu', message: 'WebGPU failed'},
                    {deviceType: 'webgpu-compatibility', message: 'WebGPU failed'}
                ],
                deviceType: 'webgpu-compatibility',
                attemptIndex: 1,
                canRetry: false
            }
        ]);
    });

    test('explicit WebGL2 does not try a different API', async () => {
        const createDevice = vi.fn(async (_deviceType: string) => {
            throw new Error('WebGL2 failed');
        });
        await expect(selectLumaDevice('webgl2', createDevice, new AbortController().signal)).rejects.toThrow('Unable to create a luma webgl2 device');
        expect(createDevice).toHaveBeenCalledExactlyOnceWith('webgl2');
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
