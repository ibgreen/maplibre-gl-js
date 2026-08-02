import {pixelsToTileUnits} from '../source/pixels_to_tile_units.ts';

import type {Color, ResolvedImage} from '@maplibre/maplibre-gl-style-spec';
import type {CrossfadeParameters} from '../style/evaluation_parameters.ts';
import type {CrossFaded} from '../style/properties.ts';
import type {OverscaledTileID} from '../tile/tile_id.ts';
import type {Painter} from './painter.ts';

/** Portable uniform-block schema types for solid and patterned background draws. */
export type BackgroundUniformBlockTypes = Readonly<{
    solid: Readonly<{
        tile: Readonly<{u_matrix: 'mat4x4<f32>'}>;
        layer: Readonly<{
            u_color: 'vec4<f32>';
            u_opacity_padding: 'vec4<f32>';
        }>;
    }>;
    pattern: Readonly<{
        tile: Readonly<{
            u_matrix: 'mat4x4<f32>';
            u_pixel_coord_upper: 'vec2<f32>';
            u_pixel_coord_lower: 'vec2<f32>';
            u_tile_units_to_pixels_padding: 'vec4<f32>';
        }>;
        layer: Readonly<{
            u_pattern_a: 'vec4<f32>';
            u_pattern_b: 'vec4<f32>';
            u_pattern_sizes: 'vec4<f32>';
            u_scale_mix_opacity: 'vec4<f32>';
            u_texsize: 'vec2<f32>';
            u_props_padding: 'vec2<f32>';
        }>;
    }>;
}>;

/** Portable uniform-block schemas for solid and patterned background draws. */
export const backgroundUniformBlockTypes: BackgroundUniformBlockTypes = Object.freeze({
    solid: Object.freeze({
        tile: Object.freeze({
            u_matrix: 'mat4x4<f32>'
        }),
        layer: Object.freeze({
            u_color: 'vec4<f32>',
            u_opacity_padding: 'vec4<f32>'
        })
    }),
    pattern: Object.freeze({
        tile: Object.freeze({
            u_matrix: 'mat4x4<f32>',
            u_pixel_coord_upper: 'vec2<f32>',
            u_pixel_coord_lower: 'vec2<f32>',
            u_tile_units_to_pixels_padding: 'vec4<f32>'
        }),
        layer: Object.freeze({
            u_pattern_a: 'vec4<f32>',
            u_pattern_b: 'vec4<f32>',
            u_pattern_sizes: 'vec4<f32>',
            u_scale_mix_opacity: 'vec4<f32>',
            u_texsize: 'vec2<f32>',
            u_props_padding: 'vec2<f32>'
        })
    })
});

/** Backend-neutral values required by a solid background draw. */
export type BackgroundUniformValues = {
    'u_opacity': number;
    'u_color': Color;
};

/** Backend-neutral values required by a patterned background draw. */
export type BackgroundPatternUniformValues = {
    'u_opacity': number;
    'u_image': number;
    'u_pattern_tl_a': [number, number];
    'u_pattern_br_a': [number, number];
    'u_pattern_tl_b': [number, number];
    'u_pattern_br_b': [number, number];
    'u_texsize': [number, number];
    'u_mix': number;
    'u_pattern_size_a': [number, number];
    'u_pattern_size_b': [number, number];
    'u_scale_a': number;
    'u_scale_b': number;
    'u_pixel_coord_upper': [number, number];
    'u_pixel_coord_lower': [number, number];
    'u_tile_units_to_pixels': number;
};

/** Returns the shared values used by classic and luma solid background draws. */
export function backgroundUniformValues(opacity: number, color: Color): BackgroundUniformValues {
    return {
        'u_opacity': opacity,
        'u_color': color
    };
}

/** Returns the shared values used by classic and luma patterned background draws. */
export function backgroundPatternUniformValues(
    opacity: number,
    painter: Painter,
    image: CrossFaded<ResolvedImage>,
    tile: {
        tileID: OverscaledTileID;
        tileSize: number;
    },
    crossfade: CrossfadeParameters
): BackgroundPatternUniformValues {
    const imagePositionA = painter.imageManager.getPattern(image.from.toString());
    const imagePositionB = painter.imageManager.getPattern(image.to.toString());
    const {width, height} = painter.imageManager.getPixelSize();

    const numberOfTiles = Math.pow(2, tile.tileID.overscaledZ);
    const tileSizeAtNearestZoom = tile.tileSize * Math.pow(2, painter.transform.tileZoom) / numberOfTiles;
    const pixelX = tileSizeAtNearestZoom * (tile.tileID.canonical.x + tile.tileID.wrap * numberOfTiles);
    const pixelY = tileSizeAtNearestZoom * tile.tileID.canonical.y;

    return {
        'u_opacity': opacity,
        'u_image': 0,
        'u_pattern_tl_a': imagePositionA.tl,
        'u_pattern_br_a': imagePositionA.br,
        'u_pattern_tl_b': imagePositionB.tl,
        'u_pattern_br_b': imagePositionB.br,
        'u_texsize': [width, height],
        'u_mix': crossfade.t,
        'u_pattern_size_a': imagePositionA.displaySize,
        'u_pattern_size_b': imagePositionB.displaySize,
        'u_scale_a': crossfade.fromScale,
        'u_scale_b': crossfade.toScale,
        'u_tile_units_to_pixels': 1 / pixelsToTileUnits(tile, 1, painter.transform.tileZoom),
        // Split the pixel coordinate into pairs of 16-bit numbers because GLSL only guarantees 16 bits of precision.
        'u_pixel_coord_upper': [pixelX >> 16, pixelY >> 16],
        'u_pixel_coord_lower': [pixelX & 0xFFFF, pixelY & 0xFFFF]
    };
}
