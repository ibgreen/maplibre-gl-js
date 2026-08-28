/**
 * Classic WebGL dependencies used by the legacy Painter implementation.
 *
 * Keeping these imports behind one module gives the luma-only distribution a
 * single, explicit replacement point. The normal MapLibre entry re-exports
 * the real implementations; the luma-only build substitutes a small stub so
 * the classic renderer cannot enter that artifact's dependency graph.
 *
 * @internal
 */
export {Program} from '../webgl/program.ts';
export {programUniforms} from '../webgl/program/program_uniforms.ts';
export {Context} from '../webgl/context.ts';
export {DepthMode} from '../webgl/depth_mode.ts';
export {StencilMode} from '../webgl/stencil_mode.ts';
export {ColorMode} from '../webgl/color_mode.ts';
export {CullFaceMode} from '../webgl/cull_face_mode.ts';
export {Texture} from '../webgl/texture.ts';
export {selectDebugSource, webglDrawFunctions} from '../webgl/draw/index.ts';
export {WebGLRendererBackend} from '../webgl/webgl_renderer_backend.ts';
export {shaders} from '../shaders/shaders.ts';
