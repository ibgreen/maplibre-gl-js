import {Color, ResolvedImage} from '@maplibre/maplibre-gl-style-spec';
import {describe, expect, test} from 'vitest';

import {OverscaledTileID} from '../tile/tile_id.ts';
import {
    backgroundPatternUniformValues,
    backgroundUniformBlockTypes,
    backgroundUniformValues
} from './background_uniforms.ts';

import type {Painter} from './painter.ts';

describe('background uniforms', () => {
    test('defines stable portable block schemas', () => {
        expect(backgroundUniformBlockTypes).toEqual({
            solid: {
                tile: {u_matrix: 'mat4x4<f32>'},
                layer: {u_color: 'vec4<f32>', u_opacity_padding: 'vec4<f32>'}
            },
            pattern: {
                tile: {
                    u_matrix: 'mat4x4<f32>',
                    u_pixel_coord_upper: 'vec2<f32>',
                    u_pixel_coord_lower: 'vec2<f32>',
                    u_tile_units_to_pixels_padding: 'vec4<f32>'
                },
                layer: {
                    u_pattern_a: 'vec4<f32>',
                    u_pattern_b: 'vec4<f32>',
                    u_pattern_sizes: 'vec4<f32>',
                    u_scale_mix_opacity: 'vec4<f32>',
                    u_texsize: 'vec2<f32>',
                    u_props_padding: 'vec2<f32>'
                }
            }
        });
    });

    test('provides backend-neutral solid values', () => {
        const color = new Color(0.1, 0.2, 0.3, 0.4);
        expect(backgroundUniformValues(0.5, color)).toEqual({
            u_opacity: 0.5,
            u_color: color
        });
    });

    test('provides backend-neutral pattern values', () => {
        const positions = {
            from: {tl: [1, 2], br: [3, 4], displaySize: [5, 6]},
            to: {tl: [7, 8], br: [9, 10], displaySize: [11, 12]}
        };
        const painter = {
            imageManager: {
                getPattern: (id: keyof typeof positions) => positions[id],
                getPixelSize: () => ({width: 256, height: 128})
            },
            transform: {tileZoom: 4}
        } as unknown as Painter;
        const image = {
            from: ResolvedImage.fromString('from'),
            to: ResolvedImage.fromString('to')
        } as never;
        const tileID = new OverscaledTileID(4, 1, 4, 3, 5);

        expect(backgroundPatternUniformValues(0.75, painter, image, {tileID, tileSize: 512}, {
            fromScale: 1,
            toScale: 2,
            t: 0.25
        })).toEqual({
            u_opacity: 0.75,
            u_image: 0,
            u_pattern_tl_a: [1, 2],
            u_pattern_br_a: [3, 4],
            u_pattern_tl_b: [7, 8],
            u_pattern_br_b: [9, 10],
            u_texsize: [256, 128],
            u_mix: 0.25,
            u_pattern_size_a: [5, 6],
            u_pattern_size_b: [11, 12],
            u_scale_a: 1,
            u_scale_b: 2,
            u_tile_units_to_pixels: 0.0625,
            u_pixel_coord_upper: [0, 0],
            u_pixel_coord_lower: [9728, 2560]
        });
    });
});
