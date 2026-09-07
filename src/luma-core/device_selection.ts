import type {LumaDeviceType} from './index.ts';

type LumaSelectionAttempt = Exclude<LumaDeviceType, 'auto'> | 'webgpu-core' | 'webgpu-compatibility';

export type LumaSelectionFailureContext = {
    attempts: Array<{deviceType: LumaSelectionAttempt; message: string}>;
    attemptDeviceType: LumaSelectionAttempt;
    attemptIndex: number;
    canRetry: boolean;
};

export type LumaAttemptErrorHandler = (error: Error, context: LumaSelectionFailureContext) => void;

function selectAttemptOrder(deviceType: LumaDeviceType): readonly LumaSelectionAttempt[] {
    if (deviceType === 'auto') return ['webgpu-core', 'webgpu-compatibility', 'webgl2'];
    if (deviceType === 'webgpu') return ['webgpu-core', 'webgpu-compatibility'];
    return ['webgl2'];
}

function createSelectionError(deviceType: LumaDeviceType, attempts: LumaSelectionFailureContext['attempts']): Error {
    const details = attempts
        .map((attempt, index) => `${index + 1}. ${attempt.deviceType}: ${attempt.message}`)
        .join('; ');
    return new Error(`WebGPU/WebGL selection for ${deviceType} failed after ${attempts.length} attempt(s): ${details}`);
}

/**
 * Return a descriptive abort error with the same shape used by cancellation in map flow.
 */
function formatAbortError(signal: AbortSignal): Error {
    return signal.reason instanceof Error ? signal.reason : new DOMException('Renderer initialization was aborted', 'AbortError');
}

/**
 * Selects a device type with explicit-mode compatibility fallback, and auto-mode WebGPU-to-WebGL2 fallback.
 */
export async function selectLumaDevice<Device>(
    deviceType: LumaDeviceType,
    createDevice: (deviceType: LumaSelectionAttempt) => Promise<Device>,
    signal: AbortSignal,
    onAttemptError?: LumaAttemptErrorHandler
): Promise<Device> {
    const selectionOrder = selectAttemptOrder(deviceType);
    const attempts: Array<{deviceType: LumaSelectionAttempt; message: string}> = [];

    for (let attemptIndex = 0; attemptIndex < selectionOrder.length; attemptIndex++) {
        const attemptDeviceType = selectionOrder[attemptIndex];

        if (signal.aborted) {
            return Promise.reject(formatAbortError(signal));
        }

        const canRetry = attemptIndex < selectionOrder.length - 1;
        try {
            return await createDevice(attemptDeviceType);
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            const mappedError = error instanceof Error ? error : new Error(message);
            attempts.push({
                deviceType: attemptDeviceType,
                message
            });

            if (onAttemptError) {
                onAttemptError(mappedError, {
                    attempts,
                    attemptDeviceType,
                    attemptIndex,
                    canRetry
                });
            }

            if (!canRetry || signal.aborted) {
                if (signal.aborted) return Promise.reject(formatAbortError(signal));
                return Promise.reject(createSelectionError(deviceType, attempts));
            }
        }
    }

    return Promise.reject(createSelectionError(deviceType, attempts));
}

export type {LumaSelectionAttempt};
