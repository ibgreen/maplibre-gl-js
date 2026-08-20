import {describe, expect, test} from 'vitest';

import {OverscaledTileID} from '../tile/tile_id.ts';
import {getTileClippingUniformValues, MAX_TILE_CLIP_RECTANGLES} from './tile_clipping.ts';

describe('luma tile clipping', () => {
    test('encodes child coverage in parent tile coordinates', () => {
        const parent = new OverscaledTileID(1, 0, 1, 0, 0);
        const child = new OverscaledTileID(2, 0, 2, 1, 0);

        const values = getTileClippingUniformValues(parent, [parent, child]);

        expect(values.u_clip_rectangle_count).toBe(1);
        expect(values.u_clip_rectangles.slice(0, 4)).toEqual([4096, 0, 8192, 4096]);
        expect(values.u_clip_rectangles).toHaveLength(MAX_TILE_CLIP_RECTANGLES * 4);
    });

    test('collapses four covered quadrants into one rectangle', () => {
        const parent = new OverscaledTileID(1, 0, 1, 0, 0);
        const children = [
            new OverscaledTileID(2, 0, 2, 0, 0),
            new OverscaledTileID(2, 0, 2, 1, 0),
            new OverscaledTileID(2, 0, 2, 0, 1),
            new OverscaledTileID(2, 0, 2, 1, 1)
        ];

        const values = getTileClippingUniformValues(parent, children);

        expect(values.u_clip_rectangle_count).toBe(1);
        expect(values.u_clip_rectangles.slice(0, 4)).toEqual([0, 0, 8192, 8192]);
    });

    test('ignores siblings and descendants in another world copy', () => {
        const coordinate = new OverscaledTileID(2, 0, 2, 1, 1);
        const sibling = new OverscaledTileID(2, 0, 2, 2, 1);
        const otherWorld = new OverscaledTileID(3, 1, 3, 2, 2);

        expect(getTileClippingUniformValues(coordinate, [sibling, otherWorld]).u_clip_rectangle_count).toBe(0);
    });

    test('treats an overscaled descendant as covering the canonical tile', () => {
        const parent = new OverscaledTileID(14, 0, 14, 100, 100);
        const overscaledChild = new OverscaledTileID(15, 0, 14, 100, 100);

        const values = getTileClippingUniformValues(parent, [overscaledChild]);

        expect(values.u_clip_rectangle_count).toBe(1);
        expect(values.u_clip_rectangles.slice(0, 4)).toEqual([0, 0, 8192, 8192]);
    });

    test('deduplicates equivalent descendant coverage', () => {
        const parent = new OverscaledTileID(14, 0, 14, 100, 100);
        const first = new OverscaledTileID(15, 0, 14, 100, 100);
        const second = new OverscaledTileID(16, 0, 14, 100, 100);

        const values = getTileClippingUniformValues(parent, [first, second]);

        expect(values.u_clip_rectangle_count).toBe(1);
        expect(values.u_clip_rectangles.slice(0, 4)).toEqual([0, 0, 8192, 8192]);
    });
});
