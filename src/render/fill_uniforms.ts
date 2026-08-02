import type {Color} from '@maplibre/maplibre-gl-style-spec';

/** Portable uniform-block schema types for solid fill draws. */
export type FillUniformBlockTypes = Readonly<{
    tile: Readonly<{
        u_matrix: 'mat4x4<f32>';
        u_translate: 'vec2<f32>';
        u_drawable_padding: 'vec2<f32>';
        u_factors: 'vec4<f32>';
    }>;
    layer: Readonly<{
        u_color: 'vec4<f32>';
        u_outline_color: 'vec4<f32>';
        u_values: 'vec4<f32>';
    }>;
}>;

/** Portable uniform-block schemas for solid fill draws. */
export const fillUniformBlockTypes: FillUniformBlockTypes = Object.freeze({
    tile: Object.freeze({
        u_matrix: 'mat4x4<f32>',
        u_translate: 'vec2<f32>',
        u_drawable_padding: 'vec2<f32>',
        u_factors: 'vec4<f32>'
    }),
    layer: Object.freeze({
        u_color: 'vec4<f32>',
        u_outline_color: 'vec4<f32>',
        u_values: 'vec4<f32>'
    })
});

/** Values consumed by the classic solid-fill program. */
export type FillUniformValues = {
    'u_fill_translate': [number, number];
};

/** Values consumed by the classic solid-fill outline program. */
export type FillOutlineUniformValues = FillUniformValues & {
    'u_world': [number, number];
};

/** Values consumed by the portable fill tile uniform block. */
export type FillTileUniformValues = {
    u_matrix: Float32Array;
    u_translate: [number, number];
    u_drawable_padding: [number, number];
    u_factors: [number, number, number, number];
};

/** Values consumed by the portable fill layer uniform block. */
export type FillLayerUniformValues = {
    u_color: [number, number, number, number];
    u_outline_color: [number, number, number, number];
    u_values: [number, number, number, number];
};

/** Returns the shared translation values used by the classic fill program. */
export function fillUniformValues(translate: [number, number]): FillUniformValues {
    return {'u_fill_translate': translate};
}

/** Returns the shared viewport and translation values used by the classic fill outline program. */
export function fillOutlineUniformValues(
    drawingBufferSize: [number, number],
    translate: [number, number]
): FillOutlineUniformValues {
    return {
        'u_world': drawingBufferSize,
        ...fillUniformValues(translate)
    };
}

/** Returns values for one portable fill tile uniform block. */
export function fillTileUniformValues(
    matrix: Float32Array,
    translate: [number, number],
    factors: [number, number, number, number]
): FillTileUniformValues {
    return {
        u_matrix: matrix,
        u_translate: translate,
        u_drawable_padding: [0, 0],
        u_factors: factors
    };
}

/** Returns values for one portable fill layer uniform block. */
export function fillLayerUniformValues(
    fillColor: Color,
    outlineColor: Color,
    opacity: number,
    layerOpacity: number
): FillLayerUniformValues {
    return {
        u_color: [fillColor.r, fillColor.g, fillColor.b, fillColor.a],
        u_outline_color: [outlineColor.r, outlineColor.g, outlineColor.b, outlineColor.a],
        u_values: [opacity, layerOpacity, 0, 0]
    };
}
