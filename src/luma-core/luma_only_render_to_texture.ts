/** @internal Classic render-to-texture is not available in the luma-only build. */
export class RenderToTexture {
    constructor() {
        throw new Error('Classic render-to-texture is not available in the luma-only build');
    }
}
