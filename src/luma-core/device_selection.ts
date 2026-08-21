import type {LumaDeviceType} from './index.ts';

/** A concrete device-creation path tried while resolving a luma renderer. */
export type LumaDeviceAttempt = Exclude<LumaDeviceType, 'auto'> | 'webgpu-compatibility';

/** One failed device-creation attempt, suitable for user-facing diagnostics. */
export type LumaDeviceAttemptFailure = {
    /** Device-creation path that failed. */
    deviceType: LumaDeviceAttempt;
    /** Error message supplied by the browser or luma adapter. */
    message: string;
};

/** Context supplied whenever a device-creation attempt fails. */
export type LumaDeviceSelectionErrorContext = {
    /** All failures observed so far, including the current one. */
    attempts: readonly LumaDeviceAttemptFailure[];
    /** Device-creation path that produced the current error. */
    deviceType: LumaDeviceAttempt;
    /** Zero-based position of this attempt in the selection order. */
    attemptIndex: number;
    /** Whether selection will try another compatible path. */
    canRetry: boolean;
};

/** Receives individual failures while a luma device is being selected. */
export type LumaDeviceSelectionErrorHandler = (
    error: Error,
    context: LumaDeviceSelectionErrorContext
) => void;

/** Returns a selection order that preserves the requested public API. */
function getDeviceAttemptOrder(deviceType: LumaDeviceType): readonly LumaDeviceAttempt[] {
    if (deviceType === 'auto') return ['webgpu', 'webgpu-compatibility', 'webgl2'];
    if (deviceType === 'webgpu') return ['webgpu', 'webgpu-compatibility'];
    return ['webgl2'];
}

/** Builds the final error from the browser messages collected during selection. */
function createDeviceSelectionError(deviceType: LumaDeviceType, attempts: readonly LumaDeviceAttemptFailure[]): Error {
    const details = attempts
        .map((attempt, index) => `${index + 1}. ${attempt.deviceType}: ${attempt.message}`)
        .join('; ');
    return new Error(`Unable to create a luma ${deviceType} device after ${attempts.length} attempt(s): ${details}`);
}

/** Converts an aborted initialization signal into a descriptive error. */
function getAbortError(signal: AbortSignal): Error {
    return signal.reason instanceof Error ? signal.reason : new DOMException('Renderer initialization was aborted', 'AbortError');
}

/**
 * Selects a device with a core-WebGPU, compatibility-WebGPU, then WebGL2
 * fallback order. Explicit WebGPU remains WebGPU-only; only `auto` reaches
 * WebGL2. Aborting initialization prevents any fallback attempt.
 *
 * @internal
 */
export async function selectLumaDevice<Device>(
    deviceType: LumaDeviceType,
    createDevice: (deviceType: LumaDeviceAttempt) => Promise<Device>,
    signal: AbortSignal,
    onError?: LumaDeviceSelectionErrorHandler
): Promise<Device> {
    const deviceAttemptOrder = getDeviceAttemptOrder(deviceType);
    const attempts: LumaDeviceAttemptFailure[] = [];

    for (let attemptIndex = 0; attemptIndex < deviceAttemptOrder.length; attemptIndex++) {
        if (signal.aborted) throw getAbortError(signal);

        const attemptDeviceType = deviceAttemptOrder[attemptIndex];
        const canRetry = attemptIndex < deviceAttemptOrder.length - 1;

        try {
            return await createDevice(attemptDeviceType);
        } catch (error) {
            if (signal.aborted) throw getAbortError(signal);

            const normalizedError = error instanceof Error ? error : new Error(String(error));
            attempts.push({deviceType: attemptDeviceType, message: normalizedError.message});
            onError?.(normalizedError, {
                attempts: [...attempts],
                deviceType: attemptDeviceType,
                attemptIndex,
                canRetry
            });
        }
    }

    throw createDeviceSelectionError(deviceType, attempts);
}
