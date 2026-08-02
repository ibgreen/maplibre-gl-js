import {Color} from '@maplibre/maplibre-gl-style-spec';
import {describe, expect, test} from 'vitest';

import {
    fillLayerUniformValues,
    fillOutlineUniformValues,
    fillTileUniformValues,
    fillUniformBlockTypes,
    fillUniformValues
} from './fill_uniforms.ts';

describe('fill uniforms', () => {
    test('defines stable portable block schemas', () => {
        expect(fillUniformBlockTypes).toEqual({
            tile: {
                u_matrix: 'mat4x4<f32>',
                u_translate: 'vec2<f32>',
                u_drawable_padding: 'vec2<f32>',
                u_factors: 'vec4<f32>'
            },
            layer: {
                u_color: 'vec4<f32>',
                u_outline_color: 'vec4<f32>',
                u_values: 'vec4<f32>'
            }
        });
    });

    test('provides classic fill and outline values', () => {
        expect(fillUniformValues([2, 3])).toEqual({u_fill_translate: [2, 3]});
        expect(fillOutlineUniformValues([800, 600], [2, 3])).toEqual({
            u_world: [800, 600],
            u_fill_translate: [2, 3]
        });
    });

    test('provides portable tile and layer values', () => {
        const matrix = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
        expect(fillTileUniformValues(matrix, [2, 3], [0.1, 0.2, 0.3, 0])).toEqual({
            u_matrix: matrix,
            u_translate: [2, 3],
            u_drawable_padding: [0, 0],
            u_factors: [0.1, 0.2, 0.3, 0]
        });
        expect(fillLayerUniformValues(
            new Color(0.1, 0.2, 0.3, 0.4),
            new Color(0.5, 0.6, 0.7, 0.8),
            0.9,
            0.25
        )).toEqual({
            u_color: [0.1, 0.2, 0.3, 0.4],
            u_outline_color: [0.5, 0.6, 0.7, 0.8],
            u_values: [0.9, 0.25, 0, 0]
        });
    });
});
