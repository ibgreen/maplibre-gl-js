import {luma} from '@luma.gl/core';
import {webgl2Adapter} from '@luma.gl/webgl';
import {WebGPUDevice, webgpuAdapter} from '@luma.gl/webgpu';

import {createMapRenderer, type MapRenderer, type RendererBackendInitialization, type RendererFactoryOptions} from '../render/renderer_backend.ts';
import {lumaDrawFunctions} from './luma_draw_functions.ts';
import {LumaRendererBackend} from './luma_renderer_backend.ts';
import {
    selectLumaDevice,
    type LumaAttemptErrorHandler,
    type LumaSelectionAttempt,
    type LumaSelectionFailureContext
} from './device_selection.ts';

import type {Device} from '@luma.gl/core';
import type {CreateDeviceProps} from '@luma.gl/core';

type WebGPUAdapterOptions = {
    powerPreference: 'default' | 'high-performance' | 'low-power';
    featureLevel?: 'compatibility';
};

/**
 * GPU API requested for the experimental luma renderer.
 */
export type LumaDeviceType = 'auto' | 'webgl2' | 'webgpu';

/**
 * Error payload reported through {@link LumaRendererOptions.onError}.
 */
export type LumaRendererErrorContext = {
    /** Whether the failure happened during selection or after runtime start. */
    phase: 'selection' | 'runtime';
    /** Human-readable error summary for user display. */
    message: string;
    /** Concrete attempt that triggered the callback. */
    selectedDeviceType: LumaSelectionAttempt;
    /** Sequential attempt details available while selecting devices. */
    attempts?: ReadonlyArray<{deviceType: LumaSelectionAttempt; message: string}>;
    /** Zero-based attempt index used when phase === 'selection'. */
    attemptIndex?: number;
    /** Whether another fallback attempt will run when phase === 'selection'. */
    canRetry?: boolean;
};

/**
 * Error callback for diagnostics during luma renderer bootstrap and runtime.
 */
export type LumaRendererErrorHandler = (error: Error, context: LumaRendererErrorContext) => void;

/** Options accepted by {@link createLumaRenderer}. */
export type LumaRendererOptions = {
    /**
     * Preferred GPU API. `auto` tries WebGPU-core then WebGPU compatibility, and falls back to WebGL2 only when WebGPU fails;
     * explicit selections use compatible WebGPU fallback before failing.
     *
     * @defaultValue 'auto'
     */
    deviceType?: LumaDeviceType;
    /**
     * Optional diagnostic callback for selection-time and runtime device errors.
     */
    onError?: LumaRendererErrorHandler;
};

/**
 * Returns the common device properties used by all device creation paths.
 */
function createCommonDeviceProps(
    options: RendererFactoryOptions,
    onError?: (error: Error) => void
): Omit<CreateDeviceProps, 'type'> {
    return {
        waitForPageLoad: false,
        createCanvasContext: {
            canvas: options.canvas,
            autoResize: false,
            useDevicePixels: false,
            alphaMode: 'premultiplied' as const
        },
        powerPreference: options.canvasContextAttributes.powerPreference,
        failIfMajorPerformanceCaveat: options.canvasContextAttributes.failIfMajorPerformanceCaveat,
        webgl: options.canvasContextAttributes,
        onError: onError && ((error) => {
            onError(error instanceof Error ? error : new Error(String(error)));
        })
    };
}

function optionsTypeMap(phase: 'selection' | 'runtime', error: Error, context: LumaSelectionFailureContext | null): Pick<LumaRendererErrorContext, 'phase' | 'message' | 'selectedDeviceType'> & Partial<LumaRendererErrorContext> {
    if (!context) {
        return {
            phase,
            message: error.message,
            selectedDeviceType: 'webgpu-core'
        };
    }

    return {
        phase,
        message: error.message,
        selectedDeviceType: context.attemptDeviceType,
        attemptIndex: context.attemptIndex,
        canRetry: context.canRetry,
        attempts: context.attempts
    };
}

/**
 * Creates a luma WebGPU device using the core luma adapter.
 */
function createCoreWebGPUDevice(
    options: RendererFactoryOptions,
    onError?: LumaRendererErrorHandler,
    selectedDeviceType?: LumaSelectionAttempt
): Promise<Device> {
    const common = createCommonDeviceProps(options, onError && ((error) => {
        onError(error, {
            phase: 'runtime',
            message: error.message,
            selectedDeviceType: selectedDeviceType || 'webgpu-core'
        });
    }));

    return luma.createDevice({...common, type: 'webgpu', adapters: [webgpuAdapter], _reuseDevices: false});
}

/**
 * Creates a WebGPU device using a compatibility-mode adapter request, when available.
 */
async function createCompatibilityWebGPUDevice(
    options: RendererFactoryOptions,
    onError?: LumaRendererErrorHandler,
    selectedDeviceType: LumaSelectionAttempt = 'webgpu-compatibility'
): Promise<Device> {
    if (typeof navigator === 'undefined' || !navigator.gpu) {
        const error = new Error('WebGPU is not available in this browser.');
        onError?.(error, {
            phase: 'selection',
            message: error.message,
            selectedDeviceType,
            canRetry: false,
            attemptIndex: 0,
            attempts: [{deviceType: selectedDeviceType, message: error.message}]
        });
        throw error;
    }

    const adapterOptions: WebGPUAdapterOptions = {
        powerPreference: options.canvasContextAttributes.powerPreference || 'high-performance',
        featureLevel: 'compatibility'
    };

    const adapter = await navigator.gpu.requestAdapter(adapterOptions as GPURequestAdapterOptions);
    if (!adapter) {
        const error = new Error('Failed to request a WebGPU compatibility adapter.');
        onError?.(error, {
            phase: 'selection',
            message: error.message,
            selectedDeviceType,
            canRetry: false,
            attemptIndex: 0,
            attempts: [{deviceType: selectedDeviceType, message: error.message}]
        });
        throw error;
    }

    const adapterInfo = adapter.info;
    const gpuDevice = await adapter.requestDevice();
    const device = new WebGPUDevice({
        ...createCommonDeviceProps(options),
        onError: onError && ((error) => {
            onError(error instanceof Error ? error : new Error(String(error)), {
                phase: 'runtime',
                message: error instanceof Error ? error.message : String(error),
                selectedDeviceType
            });
        })
    }, gpuDevice, adapter, adapterInfo);

    return device;
}

/**
 * Creates a luma WebGL device without using a compatibility context.
 */
function createCoreWebGLDevice(options: RendererFactoryOptions, onError?: LumaRendererErrorHandler, selectedDeviceType?: LumaSelectionAttempt): Promise<Device> {
    const common = createCommonDeviceProps(options, onError && ((error) => {
        onError(error, {
            phase: 'runtime',
            message: error.message,
            selectedDeviceType: selectedDeviceType || 'webgl2',
            canRetry: false,
        });
    }));
    return luma.createDevice({...common, type: 'webgl', adapters: [webgl2Adapter], _reuseDevices: false});
}

/** Creates a backend-specific luma device without using global adapter registration. */
async function createDevice(
    options: RendererFactoryOptions,
    deviceType: LumaSelectionAttempt,
    onError?: LumaRendererErrorHandler
): Promise<Device> {
    const wrapped = async (selectedDeviceType: LumaSelectionAttempt) => {
        if (selectedDeviceType === 'webgpu-core') return createCoreWebGPUDevice(options, onError, selectedDeviceType);
        if (selectedDeviceType === 'webgpu-compatibility') return createCompatibilityWebGPUDevice(options, onError, selectedDeviceType);
        return createCoreWebGLDevice(options, onError, selectedDeviceType);
    };

    return wrapped(deviceType);
}

/**
 * Initializes the renderer, including the explicit selection policy.
 */
async function initializeLumaRenderer(
    options: RendererFactoryOptions,
    deviceType: LumaDeviceType,
    onError?: LumaRendererErrorHandler
): Promise<RendererBackendInitialization> {
    const onAttemptError: LumaAttemptErrorHandler = (error, context) => {
        onError?.(error, {
            ...optionsTypeMap('selection', error, context),
            phase: 'selection'
        });
    };

    const device = await selectLumaDevice(deviceType, async (selectedType) => {
        if (options.signal.aborted) throw new DOMException('Renderer initialization was aborted', 'AbortError');
        return createDevice(options, selectedType, onError);
    }, options.signal, onAttemptError);

    if (options.signal.aborted) {
        device.destroy();
        throw new DOMException('Renderer initialization was aborted', 'AbortError');
    }

    try {
        return {
            // Keep luma on the Device API. Passing WebGLDevice.gl here would
            // make Painter construct MapLibre's classic Context wrapper.
            webGLContext: null,
            backend: new LumaRendererBackend(device),
            drawFunctions: lumaDrawFunctions
        };
    } catch (error) {
        device.destroy();
        throw error;
    }
}

/**
 * Creates the opaque experimental renderer value accepted by `MapOptions.renderer`.
 * Initialization is asynchronous; map `load` and `error` events report readiness.
 *
 * @experimental
 */
export function createLumaRenderer(options: LumaRendererOptions = {}): MapRenderer {
    const deviceType = options.deviceType || 'auto';

    return createMapRenderer({
        initialize: (factoryOptions) => initializeLumaRenderer(factoryOptions, deviceType, options.onError)
    });
}
