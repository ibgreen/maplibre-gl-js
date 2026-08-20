import type {LumaDeviceType} from './index.ts';

/**
 * Selects a device with strict explicit modes and WebGPU-to-WebGL2 fallback in
 * automatic mode. Aborting initialization prevents the fallback attempt.
 *
 * @internal
 */
export async function selectLumaDevice<Device>(
    deviceType: LumaDeviceType,
    createDevice: (deviceType: Exclude<LumaDeviceType, 'auto'>) => Promise<Device>,
    signal: AbortSignal
): Promise<Device> {
    if (deviceType !== 'auto') return createDevice(deviceType);

    try {
        return await createDevice('webgpu');
    } catch (error) {
        if (signal.aborted) throw error;
        return createDevice('webgl2');
    }
}
