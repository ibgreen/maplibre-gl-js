/** @internal Raster geometry helpers retained for image-source bookkeeping. */

/** Homogeneous transform used when calculating image-source perspective. */
export type RasterPerspectiveTransform = [number, number, number];

/** Identity transform used by planar image sources. */
export const identityPerspectiveTransform: RasterPerspectiveTransform = [0, 0, 1];
