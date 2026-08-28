import {Map as MapLibreMap, type MapOptions} from '../ui/map.ts';
import {createLumaRenderer} from './index.ts';

/**
 * MapLibre entry point whose default renderer is luma and whose distribution
 * does not contain the classic WebGL renderer.
 *
 * This is an evaluation entry, not a replacement for the default package
 * entry. Applications that need to opt into another experimental renderer may
 * still provide one explicitly through `MapOptions.renderer`.
 *
 * @experimental
 */
export class Map extends MapLibreMap {
    /** Creates a map using the luma renderer unless a renderer was supplied. */
    constructor(options: MapOptions) {
        super({...options, renderer: options.renderer || createLumaRenderer()});
    }
}

export {createLumaRenderer};
export type {
    LumaDeviceType,
    LumaRendererErrorContext,
    LumaRendererErrorHandler,
    LumaRendererOptions
} from './index.ts';
