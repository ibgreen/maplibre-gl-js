import {drawLumaBackground} from './draw_background.ts';
import {drawLumaCircles} from './draw_circle.ts';
import {drawLumaFill} from './draw_fill.ts';
import {drawLumaLine} from './draw_line.ts';
import {drawLumaRaster} from './draw_raster.ts';
import {drawLumaSymbols} from './draw_symbol.ts';
import type {LumaRendererBackend} from './luma_renderer_backend.ts';

import type {DrawFunctions} from '../render/draw_functions.ts';
import type {Painter} from '../render/painter.ts';
import type {StyleLayer} from '../style/style_layer.ts';

function warnUnsupportedLayer(painter: Painter, layer: StyleLayer): void {
    (painter.rendererBackend as LumaRendererBackend).warnUnsupported(layer.id, layer.type);
}

/** Draw table implemented by the optional luma renderer. */
export const lumaDrawFunctions: DrawFunctions = {
    background: drawLumaBackground,
    circle: drawLumaCircles,
    symbol: drawLumaSymbols,
    heatmap: (painter, _tileManager, layer) => warnUnsupportedLayer(painter, layer),
    line: drawLumaLine,
    fill: drawLumaFill,
    fillExtrusion: (painter, _tileManager, layer) => warnUnsupportedLayer(painter, layer),
    hillshade: (painter, _tileManager, layer) => warnUnsupportedLayer(painter, layer),
    colorRelief: (painter, _tileManager, layer) => warnUnsupportedLayer(painter, layer),
    raster: drawLumaRaster,
    custom: (painter, _tileManager, layer) => warnUnsupportedLayer(painter, layer),
    sky: () => {},
    atmosphere: () => {},
    debug: () => {},
    debugPadding: () => {},
    terrainDepth: () => {},
    terrainCoords: () => {}
};
