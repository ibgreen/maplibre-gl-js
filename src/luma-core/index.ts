import {luma, type CreateDeviceProps, type Device} from '@luma.gl/core';
import type {WebGLDevice} from '@luma.gl/webgl';

import {Painter} from '../render/painter.ts';
import {createMapRenderer, type MapRenderer, type RendererFactoryOptions, type RendererInitialization} from '../render/renderer_factory.ts';
import {lumaDrawFunctions} from './luma_draw_functions.ts';
import {LumaRendererBackend} from './luma_renderer_backend.ts';
import {
    selectLumaDevice,
    type LumaDeviceAttempt,
    type LumaDeviceAttemptFailure,
    type LumaDeviceSelectionErrorContext
} from './device_selection.ts';

/** GPU API requested for the experimental luma renderer. */
export type LumaDeviceType = 'auto' | 'webgl2' | 'webgpu';

/** Context supplied with errors from device selection or an active luma device. */
export type LumaRendererErrorContext = {
    /** Whether the error occurred while selecting or using a device. */
    phase: 'selection' | 'runtime';
    /** Device-creation path associated with the error. */
    deviceType: LumaDeviceAttempt;
    /** Failed selection attempts, including the current attempt. */
    attempts?: readonly LumaDeviceAttemptFailure[];
    /** Position of the failed selection attempt. */
    attemptIndex?: number;
    /** Whether device selection will try another path. */
    canRetry?: boolean;
    /** Luma's resource or browser-specific context for a runtime error. */
    deviceContext?: unknown;
};

/** Receives useful browser and luma errors throughout renderer initialization and use. */
export type LumaRendererErrorHandler = (error: Error, context: LumaRendererErrorContext) => unknown;

/** Options accepted by {@link createLumaRenderer}. */
export type LumaRendererOptions = {
    /**
     * Preferred GPU API. `auto` tries core WebGPU, compatibility WebGPU, then
     * WebGL2. Explicit WebGPU retries only with a compatible WebGPU adapter;
     * it never silently changes to WebGL2.
     *
     * @defaultValue 'auto'
     */
    deviceType?: LumaDeviceType;
    /** Receives selection failures and asynchronous luma device errors. */
    onError?: LumaRendererErrorHandler;
};

/** Returns the luma properties shared by every device-creation path. */
function createDeviceProps(
    options: RendererFactoryOptions,
    deviceType: LumaDeviceAttempt,
    onError?: LumaRendererErrorHandler
): Omit<CreateDeviceProps, 'type' | 'adapters'> {
    return {
        waitForPageLoad: false,
        createCanvasContext: {
            canvas: options.canvas,
            autoResize: false,
            useDevicePixels: false,
            alphaMode: 'premultiplied'
        },
        powerPreference: options.canvasContextAttributes.powerPreference,
        failIfMajorPerformanceCaveat: options.canvasContextAttributes.failIfMajorPerformanceCaveat,
        webgl: options.canvasContextAttributes,
        onError: onError && ((error, deviceContext) => onError(error, {
            phase: 'runtime',
            deviceType,
            deviceContext
        }))
    };
}

/** Creates a WebGPU device through luma's standard adapter. */
async function createCoreWebGPUDevice(
    options: RendererFactoryOptions,
    onError?: LumaRendererErrorHandler
): Promise<Device> {
    const {webgpuAdapter} = await import('@luma.gl/webgpu');
    return luma.createDevice({
        ...createDeviceProps(options, 'webgpu', onError),
        type: 'webgpu',
        adapters: [webgpuAdapter]
    });
}

/**
 * Creates a WebGPU compatibility device for browsers that expose the
 * compatibility adapter feature level. luma 9.4.0-beta.3 does not expose this
 * adapter option yet, so the native adapter is supplied to its Device wrapper.
 */
async function createCompatibilityWebGPUDevice(
    options: RendererFactoryOptions,
    onError?: LumaRendererErrorHandler
): Promise<Device> {
    if (!navigator.gpu) {
        throw new Error('WebGPU is not available in this browser.');
    }

    const adapter = await navigator.gpu.requestAdapter({
        powerPreference: options.canvasContextAttributes.powerPreference || 'high-performance',
        featureLevel: 'compatibility'
    } as GPURequestAdapterOptions);
    if (!adapter) {
        throw new Error('Failed to request a WebGPU compatibility adapter.');
    }

    const device = await adapter.requestDevice();
    const adapterInfo = adapter.info || await getAdapterInfo(adapter);
    const {WebGPUDevice} = await import('@luma.gl/webgpu');
    return new WebGPUDevice(
        createDeviceProps(options, 'webgpu-compatibility', onError),
        device,
        adapter,
        adapterInfo
    );
}

/** Returns adapter information on both current and older WebGPU browser APIs. */
async function getAdapterInfo(adapter: GPUAdapter): Promise<GPUAdapterInfo> {
    const legacyAdapter = adapter as GPUAdapter & {
        requestAdapterInfo?: () => Promise<GPUAdapterInfo>;
    };
    try {
        return (await legacyAdapter.requestAdapterInfo?.()) || {} as GPUAdapterInfo;
    } catch {
        // Adapter metadata is diagnostic only; privacy-restricted browsers may reject this request.
        return {} as GPUAdapterInfo;
    }
}

/** Creates the luma WebGL2 device only when it is the selected API. */
async function createWebGL2Device(
    options: RendererFactoryOptions,
    onError?: LumaRendererErrorHandler
): Promise<Device> {
    const {webgl2Adapter} = await import('@luma.gl/webgl');
    return luma.createDevice({
        ...createDeviceProps(options, 'webgl2', onError),
        type: 'webgl',
        adapters: [webgl2Adapter]
    });
}

/** Creates one concrete luma device path without globally registering adapters. */
function createDevice(
    options: RendererFactoryOptions,
    deviceType: LumaDeviceAttempt,
    onError?: LumaRendererErrorHandler
): Promise<Device> {
    switch (deviceType) {
        case 'webgpu':
            return createCoreWebGPUDevice(options, onError);
        case 'webgpu-compatibility':
            return createCompatibilityWebGPUDevice(options, onError);
        case 'webgl2':
            return createWebGL2Device(options, onError);
    }
}

/** Forwards a failed selection attempt to the renderer's diagnostic callback. */
function reportSelectionError(
    onError: LumaRendererErrorHandler | undefined,
    error: Error,
    context: LumaDeviceSelectionErrorContext
): void {
    onError?.(error, {
        phase: 'selection',
        deviceType: context.deviceType,
        attempts: context.attempts,
        attemptIndex: context.attemptIndex,
        canRetry: context.canRetry
    });
}

/** Initializes the renderer with the requested API and explicit fallback policy. */
async function initializeLumaRenderer(
    options: RendererFactoryOptions,
    rendererOptions: LumaRendererOptions
): Promise<RendererInitialization> {
    const deviceType = rendererOptions.deviceType || 'auto';
    const device = await selectLumaDevice(
        deviceType,
        (selectedDeviceType) => createDevice(options, selectedDeviceType, rendererOptions.onError),
        options.signal,
        (error, context) => reportSelectionError(rendererOptions.onError, error, context)
    );

    try {
        if (options.signal.aborted) throw new DOMException('Renderer initialization was aborted', 'AbortError');
        const backend = new LumaRendererBackend(device);
        const webGLContext = device.type === 'webgl' ? (device as WebGLDevice).gl : null;
        return {
            painter: new Painter(webGLContext, options.transform, lumaDrawFunctions, backend),
            lost: backend.lost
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
    if (!['auto', 'webgl2', 'webgpu'].includes(deviceType)) {
        throw new Error(`Invalid luma device type: ${deviceType}`);
    }
    return createMapRenderer({
        initialize: (factoryOptions) => initializeLumaRenderer(factoryOptions, options)
    });
}
