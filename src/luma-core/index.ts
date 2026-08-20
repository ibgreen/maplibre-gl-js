import {luma} from '@luma.gl/core';
import type {WebGLDevice} from '@luma.gl/webgl';

import {Painter} from '../render/painter.ts';
import {createMapRenderer, type MapRenderer, type RendererFactoryOptions, type RendererInitialization} from '../render/renderer_factory.ts';
import {lumaDrawFunctions} from './luma_draw_functions.ts';
import {LumaRendererBackend} from './luma_renderer_backend.ts';
import {selectLumaDevice} from './device_selection.ts';

/** GPU API requested for the experimental luma renderer. */
export type LumaDeviceType = 'auto' | 'webgl2' | 'webgpu';

/** Options accepted by {@link createLumaRenderer}. */
export type LumaRendererOptions = {
    /**
     * Preferred GPU API. `auto` tries WebGPU and falls back to WebGL2 only when
     * initialization fails; explicit choices never fall back.
     *
     * @defaultValue 'auto'
     */
    deviceType?: LumaDeviceType;
    /**
     * Receives errors reported by the luma device, including asynchronous
     * WebGPU validation and command-submission failures.
     *
     * Returning a truthy value suppresses luma's default console report.
     */
    onError?: (error: Error, context?: unknown) => unknown;
};

/** Creates a backend-specific luma device without using global adapter registration. */
async function createDevice(
    options: RendererFactoryOptions,
    deviceType: Exclude<LumaDeviceType, 'auto'>,
    onError?: LumaRendererOptions['onError']
) {
    const common = {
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
        ...(onError ? {onError} : {})
    };

    if (deviceType === 'webgpu') {
        const {webgpuAdapter} = await import('@luma.gl/webgpu');
        return luma.createDevice({...common, type: 'webgpu', adapters: [webgpuAdapter]});
    }

    const {webgl2Adapter} = await import('@luma.gl/webgl');
    return luma.createDevice({...common, type: 'webgl', adapters: [webgl2Adapter]});
}

/** Initializes the renderer, including the explicit automatic fallback policy. */
async function initializeLumaRenderer(options: RendererFactoryOptions, rendererOptions: LumaRendererOptions): Promise<RendererInitialization> {
    const deviceType = rendererOptions.deviceType || 'auto';
    return selectLumaDevice(deviceType, async (selectedType) => {
        const device = await createDevice(options, selectedType, rendererOptions.onError);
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
    }, options.signal);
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
