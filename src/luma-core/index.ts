import {luma} from '@luma.gl/core';
import {webgl2Adapter, type WebGLDevice} from '@luma.gl/webgl';
import {webgpuAdapter} from '@luma.gl/webgpu';

import {createMapRenderer, type MapRenderer, type RendererBackendInitialization, type RendererFactoryOptions} from '../render/renderer_backend.ts';
import {lumaDrawFunctions} from './luma_draw_functions.ts';
import {LumaRendererBackend} from './luma_renderer_backend.ts';
import {selectLumaDevice} from './device_selection.ts';

/** GPU API requested for the experimental luma renderer. */
export type LumaDeviceType = 'auto' | 'webgl2' | 'webgpu';

/** Options accepted by {@link createLumaRenderer}. */
export type LumaRendererOptions = {
    deviceType?: LumaDeviceType;
};

/** Creates a backend-specific luma device without using global adapter registration. */
async function createDevice(options: RendererFactoryOptions, deviceType: Exclude<LumaDeviceType, 'auto'>) {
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
        webgl: options.canvasContextAttributes
    };

    return deviceType === 'webgpu' ?
        luma.createDevice({...common, type: 'webgpu', adapters: [webgpuAdapter]}) :
        luma.createDevice({...common, type: 'webgl', adapters: [webgl2Adapter]});
}

/** Gets the WebGL compatibility context used by backend-neutral MapLibre structures. */
function getCompatibilityContext(device: Awaited<ReturnType<typeof createDevice>>, options: RendererFactoryOptions): WebGL2RenderingContext {
    if (device.type === 'webgl') return (device as WebGLDevice).gl;

    const compatibilityCanvas = document.createElement('canvas');
    const context = compatibilityCanvas.getContext('webgl2', options.canvasContextAttributes);
    if (!context) throw new Error('Unable to create the internal WebGL2 compatibility context required by the luma renderer');
    return context;
}

/** Initializes the renderer, including the explicit automatic fallback policy. */
async function initializeLumaRenderer(options: RendererFactoryOptions, deviceType: LumaDeviceType): Promise<RendererBackendInitialization> {
    return selectLumaDevice(deviceType, async (selectedType) => {
        const device = await createDevice(options, selectedType);
        try {
            if (options.signal.aborted) throw new DOMException('Renderer initialization was aborted', 'AbortError');
            const webGLContext = getCompatibilityContext(device, options);
            return {
                webGLContext,
                backend: new LumaRendererBackend(device, device.type === 'webgpu' ? webGLContext : null),
                drawFunctions: lumaDrawFunctions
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
        initialize: (factoryOptions) => initializeLumaRenderer(factoryOptions, deviceType)
    });
}
