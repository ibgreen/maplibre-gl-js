import {EXTENT} from '../data/extent.ts';

import type {OverscaledTileID} from '../tile/tile_id.ts';

/**
 * Maximum number of descendant regions encoded for one fallback tile.
 *
 * MapLibre normally retains one generation of up to four descendants while a
 * requested tile loads. Sixteen entries also cover the less common case where
 * the closest available generation is two zoom levels deeper.
 */
export const MAX_TILE_CLIP_RECTANGLES = 16;

/** Portable fields appended to tile-scoped uniform blocks that need clipping. */
export const tileClippingUniformTypes: Readonly<{
    u_clip_rectangles: readonly ['vec4<f32>', 16];
    u_clip_rectangle_count: 'f32';
}> = {
    u_clip_rectangles: ['vec4<f32>', MAX_TILE_CLIP_RECTANGLES],
    u_clip_rectangle_count: 'f32'
} as const;

/** Packed values for {@link tileClippingUniformTypes}. */
export type TileClippingUniformValues = {
    u_clip_rectangles: number[];
    u_clip_rectangle_count: number;
};

type TileClipRectangle = [minimumX: number, minimumY: number, maximumX: number, maximumY: number];

/**
 * Computes regions of a retained parent tile covered by visible descendants.
 *
 * This is the luma-core fallback for MapLibre's stencil clipping. luma.gl 9.4
 * does not configure a WebGPU render-pass stencil attachment, so encoding the
 * same coverage in portable uniforms keeps WebGL2 and WebGPU behavior aligned.
 */
export function getTileClippingUniformValues(
    coordinate: OverscaledTileID,
    visibleCoordinates: OverscaledTileID[]
): TileClippingUniformValues {
    const rectangles = mergeTileClipRectangles(visibleCoordinates
        .filter((candidate) => candidate.isChildOf(coordinate))
        .map((candidate) => getDescendantRectangle(coordinate, candidate)));
    rectangles.sort((left, right) => getRectangleArea(right) - getRectangleArea(left));

    const retainedRectangles = rectangles.slice(0, MAX_TILE_CLIP_RECTANGLES);
    const packedRectangles = new Array(MAX_TILE_CLIP_RECTANGLES * 4).fill(0);
    for (let index = 0; index < retainedRectangles.length; index++) {
        packedRectangles.splice(index * 4, 4, ...retainedRectangles[index]);
    }
    return {
        u_clip_rectangles: packedRectangles,
        u_clip_rectangle_count: retainedRectangles.length
    };
}

/** GLSL helper shared by every clipped luma tile shader. */
export const TILE_CLIPPING_GLSL: string = `
bool isTilePositionClipped(vec2 position) {
    if (position.x < 0.0 || position.y < 0.0 || position.x > ${EXTENT}.0 || position.y > ${EXTENT}.0) return true;
    for (int index = 0; index < int(u_clip_rectangle_count); index++) {
        vec4 rectangle = u_clip_rectangles[index];
        if (position.x >= rectangle.x && position.y >= rectangle.y &&
            position.x <= rectangle.z && position.y <= rectangle.w) return true;
    }
    return false;
}
`;

/** WGSL helper shared by every clipped luma tile shader. */
export const TILE_CLIPPING_WGSL: string = `
fn isTilePositionClipped(position: vec2<f32>) -> bool {
    if (position.x < 0.0 || position.y < 0.0 || position.x > ${EXTENT}.0 || position.y > ${EXTENT}.0) { return true; }
    for (var index = 0u; index < u32(tile.u_clip_rectangle_count); index++) {
        let rectangle = tile.u_clip_rectangles[index];
        if (position.x >= rectangle.x && position.y >= rectangle.y &&
            position.x <= rectangle.z && position.y <= rectangle.w) { return true; }
    }
    return false;
}
`;

function getDescendantRectangle(parent: OverscaledTileID, descendant: OverscaledTileID): TileClipRectangle {
    const zoomDifference = descendant.canonical.z - parent.canonical.z;
    if (zoomDifference === 0) return [0, 0, EXTENT, EXTENT];

    const scale = 2 ** zoomDifference;
    const tileSize = EXTENT / scale;
    const relativeX = descendant.canonical.x - parent.canonical.x * scale;
    const relativeY = descendant.canonical.y - parent.canonical.y * scale;
    return [
        relativeX * tileSize,
        relativeY * tileSize,
        (relativeX + 1) * tileSize,
        (relativeY + 1) * tileSize
    ];
}

function mergeTileClipRectangles(input: TileClipRectangle[]): TileClipRectangle[] {
    const rectangles = input.filter((rectangle, index) => !input.some((candidate, candidateIndex) => {
        if (candidateIndex === index || !containsRectangle(candidate, rectangle)) return false;
        // A strictly larger rectangle wins. For duplicate coverage, retain the
        // first entry so both copies do not accidentally eliminate each other.
        return !containsRectangle(rectangle, candidate) || candidateIndex < index;
    }));
    let merged = true;
    while (merged) {
        merged = false;
        for (let leftIndex = 0; leftIndex < rectangles.length && !merged; leftIndex++) {
            for (let rightIndex = leftIndex + 1; rightIndex < rectangles.length; rightIndex++) {
                const combined = combineAdjacentRectangles(rectangles[leftIndex], rectangles[rightIndex]);
                if (!combined) continue;
                rectangles.splice(rightIndex, 1);
                rectangles[leftIndex] = combined;
                merged = true;
                break;
            }
        }
    }
    return rectangles;
}

function containsRectangle(outer: TileClipRectangle, inner: TileClipRectangle): boolean {
    return outer[0] <= inner[0] && outer[1] <= inner[1] && outer[2] >= inner[2] && outer[3] >= inner[3];
}

function combineAdjacentRectangles(left: TileClipRectangle, right: TileClipRectangle): TileClipRectangle | null {
    if (left[1] === right[1] && left[3] === right[3] && left[2] >= right[0] && right[2] >= left[0]) {
        return [Math.min(left[0], right[0]), left[1], Math.max(left[2], right[2]), left[3]];
    }
    if (left[0] === right[0] && left[2] === right[2] && left[3] >= right[1] && right[3] >= left[1]) {
        return [left[0], Math.min(left[1], right[1]), left[2], Math.max(left[3], right[3])];
    }
    return null;
}

function getRectangleArea(rectangle: TileClipRectangle): number {
    return (rectangle[2] - rectangle[0]) * (rectangle[3] - rectangle[1]);
}
