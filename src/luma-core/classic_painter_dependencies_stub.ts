/**
 * Runtime placeholders for classic Painter operations in the luma-only build.
 *
 * Luma rendering supplies its own draw functions and backend. These values are
 * intentionally never called by that path; keeping the placeholders local
 * allows the generated luma-only artifact to omit the classic WebGL modules
 * without changing the default renderer's source or behavior.
 *
 * @internal
 */
class UnsupportedClassicOperation {
    static readonly disabled: UnsupportedClassicOperation = new UnsupportedClassicOperation();
    static readonly unblended: UnsupportedClassicOperation = new UnsupportedClassicOperation();
    static readonly alphaBlended: UnsupportedClassicOperation = new UnsupportedClassicOperation();
    static readonly ReadWrite: UnsupportedClassicOperation = new UnsupportedClassicOperation();
    static readonly ReadOnly: UnsupportedClassicOperation = new UnsupportedClassicOperation();
}

export const Program: typeof UnsupportedClassicOperation = UnsupportedClassicOperation;
export const programUniforms = {};
export const Context: typeof UnsupportedClassicOperation = UnsupportedClassicOperation;
export const DepthMode: typeof UnsupportedClassicOperation = UnsupportedClassicOperation;
export const StencilMode: typeof UnsupportedClassicOperation = UnsupportedClassicOperation;
export const ColorMode: typeof UnsupportedClassicOperation = UnsupportedClassicOperation;
export const CullFaceMode: typeof UnsupportedClassicOperation = UnsupportedClassicOperation;
export const Texture: typeof UnsupportedClassicOperation = UnsupportedClassicOperation;
export const WebGLRendererBackend: typeof UnsupportedClassicOperation = UnsupportedClassicOperation;
export const webglDrawFunctions = {};
export const shaders = {projectionMercator: '', projectionGlobe: ''};
export function selectDebugSource(): null {
    return null;
}
