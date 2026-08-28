/**
 * Classic texture placeholder used by the luma-only distribution.
 *
 * Luma layers upload images through the device directly. A source that still
 * requests a classic texture is outside this entry point's supported scope.
 *
 * @internal
 */
export class Texture {
    constructor() {
        throw new Error('Classic WebGL textures are not available in the luma-only build');
    }
}
