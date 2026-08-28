import {pixelsToTileUnits} from '../source/pixels_to_tile_units.ts';
import {extend, translatePosition} from '../util/util.ts';
import {EXTENT} from '../data/extent.ts';

import type {Tile} from '../tile/tile.ts';
import type {CircleStyleLayer} from '../style/style_layer/circle_style_layer.ts';
import type {LineStyleLayer} from '../style/style_layer/line_style_layer.ts';
import type {Painter} from '../render/painter.ts';
import type {CrossfadeParameters} from '../style/evaluation_parameters.ts';

type UniformValueRecord = Record<string, any>;

/** Returns the backend-neutral circle values shared by luma shader variants. */
export function circleUniformValues(
    painter: Painter,
    tile: Tile,
    layer: CircleStyleLayer,
    translate: [number, number],
    radiusCorrectionFactor: number
): UniformValueRecord {
    const transform = painter.transform;
    let pitchWithMap: boolean;
    let extrudeScale: [number, number];
    let globeExtrudeScale = 0;
    if (layer.paint.get('circle-pitch-alignment') === 'map') {
        const pixelRatio = pixelsToTileUnits(tile, 1, transform.zoom);
        pitchWithMap = true;
        extrudeScale = [pixelRatio, pixelRatio];
        globeExtrudeScale = pixelRatio / (EXTENT * Math.pow(2, tile.tileID.overscaledZ)) * 2.0 * Math.PI * radiusCorrectionFactor;
    } else {
        pitchWithMap = false;
        extrudeScale = transform.pixelsToGLUnits;
    }

    return {
        u_camera_to_center_distance: transform.cameraToCenterDistance,
        u_scale_with_map: +(layer.paint.get('circle-pitch-scale') === 'map'),
        u_pitch_with_map: +pitchWithMap,
        u_device_pixel_ratio: painter.pixelRatio,
        u_extrude_scale: extrudeScale,
        u_globe_extrude_scale: globeExtrudeScale,
        u_translate: translate
    };
}

/** Returns the common line values needed by the luma line shaders. */
export function lineUniformValues(
    painter: Painter,
    tile: Tile,
    layer: LineStyleLayer,
    ratioScale: number
): UniformValueRecord {
    const transform = painter.transform;
    return {
        u_translation: calculateTranslation(painter, tile, layer),
        u_ratio: ratioScale / pixelsToTileUnits(tile, 1, transform.zoom),
        u_device_pixel_ratio: painter.pixelRatio,
        u_units_to_pixels: [1 / transform.pixelsToGLUnits[0], 1 / transform.pixelsToGLUnits[1]]
    };
}

/** Returns the line values needed by dashed luma shaders. */
export function lineSDFUniformValues(
    painter: Painter,
    tile: Tile,
    layer: LineStyleLayer,
    ratioScale: number,
    crossfade: CrossfadeParameters
): UniformValueRecord {
    const transform = painter.transform;
    return extend(lineUniformValues(painter, tile, layer, ratioScale), {
        u_tileratio: 1 / pixelsToTileUnits(tile, 1, transform.tileZoom),
        u_crossfade_from: crossfade.fromScale,
        u_crossfade_to: crossfade.toScale,
        u_image: 0,
        u_mix: crossfade.t,
        u_lineatlas_width: painter.lineAtlas.width,
        u_lineatlas_height: painter.lineAtlas.height
    });
}

function calculateTranslation(painter: Painter, tile: Tile, layer: LineStyleLayer): [number, number] {
    return translatePosition(
        painter.transform,
        tile,
        layer.paint.get('line-translate'),
        layer.paint.get('line-translate-anchor')
    );
}
