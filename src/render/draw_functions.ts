import type {Painter, RenderOptions} from './painter.ts';
import type {TileManager} from '../tile/tile_manager.ts';
import type {OverscaledTileID} from '../tile/tile_id.ts';
import type {SymbolStyleLayer} from '../style/style_layer/symbol_style_layer.ts';
import type {CircleStyleLayer} from '../style/style_layer/circle_style_layer.ts';
import type {HeatmapStyleLayer} from '../style/style_layer/heatmap_style_layer.ts';
import type {LineStyleLayer} from '../style/style_layer/line_style_layer.ts';
import type {FillStyleLayer} from '../style/style_layer/fill_style_layer.ts';
import type {FillExtrusionStyleLayer} from '../style/style_layer/fill_extrusion_style_layer.ts';
import type {HillshadeStyleLayer} from '../style/style_layer/hillshade_style_layer.ts';
import type {ColorReliefStyleLayer} from '../style/style_layer/color_relief_style_layer.ts';
import type {RasterStyleLayer} from '../style/style_layer/raster_style_layer.ts';
import type {BackgroundStyleLayer} from '../style/style_layer/background_style_layer.ts';
import type {CustomStyleLayer} from '../style/style_layer/custom_style_layer.ts';
import type {CrossTileID, VariableOffset} from '../symbol/placement.ts';
import type {Sky} from '../style/sky.ts';
import type {Light} from '../style/light.ts';
import type {Terrain} from './terrain.ts';

type TileLayerDrawFunction<Layer> = (
    painter: Painter,
    tileManager: TileManager,
    layer: Layer,
    coordinates: OverscaledTileID[],
    renderOptions: RenderOptions
) => void;

/**
 * Backend-neutral entry points used by {@link Painter} to render style layers.
 *
 * @internal
 */
export type DrawFunctions = {
    symbol: (
        painter: Painter,
        tileManager: TileManager,
        layer: SymbolStyleLayer,
        coordinates: OverscaledTileID[],
        variableOffsets: {[_ in CrossTileID]: VariableOffset},
        renderOptions: RenderOptions
    ) => void;
    circle: TileLayerDrawFunction<CircleStyleLayer>;
    heatmap: TileLayerDrawFunction<HeatmapStyleLayer>;
    line: TileLayerDrawFunction<LineStyleLayer>;
    fill: TileLayerDrawFunction<FillStyleLayer>;
    fillExtrusion: TileLayerDrawFunction<FillExtrusionStyleLayer>;
    hillshade: TileLayerDrawFunction<HillshadeStyleLayer>;
    colorRelief: TileLayerDrawFunction<ColorReliefStyleLayer>;
    raster: TileLayerDrawFunction<RasterStyleLayer>;
    background: TileLayerDrawFunction<BackgroundStyleLayer>;
    sky: (painter: Painter, sky: Sky) => void;
    atmosphere: (painter: Painter, sky: Sky, light: Light) => void;
    custom: (
        painter: Painter,
        tileManager: TileManager,
        layer: CustomStyleLayer,
        renderOptions: RenderOptions
    ) => void;
    debug: (painter: Painter, tileManager: TileManager, coordinates: OverscaledTileID[]) => void;
    debugPadding: (painter: Painter) => void;
    terrainDepth: (painter: Painter, terrain: Terrain) => void;
    terrainCoords: (painter: Painter, terrain: Terrain) => void;
};
