import type {RenderPipeline, ShaderLayout, Texture, Sampler} from '@luma.gl/core';

import {coveringTiles} from '../geo/projection/covering_tiles.ts';
import {premultiplyAlpha} from '../util/image.ts';
import {backgroundPatternUniformValues} from '../webgl/program/background_program.ts';
import {drawIndexed, getVertexArray} from './luma_resources.ts';
import type {LumaRendererBackend} from './luma_renderer_backend.ts';

import type {Painter, RenderOptions} from '../render/painter.ts';
import type {ImageManager} from '../render/image_manager.ts';
import type {BackgroundStyleLayer} from '../style/style_layer/background_style_layer.ts';
import type {TileManager} from '../tile/tile_manager.ts';
import type {OverscaledTileID} from '../tile/tile_id.ts';

const BACKGROUND_SHADER_LAYOUT: ShaderLayout = {
    attributes: [{name: 'a_pos', location: 0, type: 'vec2<i32>'}],
    bindings: [
        {name: 'Drawable', type: 'uniform', group: 0, location: 0},
        {name: 'Props', type: 'uniform', group: 0, location: 1}
    ]
};

const BACKGROUND_PATTERN_SHADER_LAYOUT: ShaderLayout = {
    attributes: BACKGROUND_SHADER_LAYOUT.attributes,
    bindings: [
        ...BACKGROUND_SHADER_LAYOUT.bindings,
        {name: 'PatternSampler', type: 'sampler', group: 0, location: 2},
        {name: 'PatternTexture', type: 'texture', group: 0, location: 3}
    ]
};

const BACKGROUND_GLSL_VERTEX = `#version 300 es
precision highp float;
layout(std140) uniform Drawable { mat4 u_matrix; };
layout(location = 0) in ivec2 a_pos;
void main() { gl_Position = u_matrix * vec4(vec2(a_pos), 0.0, 1.0); }
`;

const BACKGROUND_GLSL_FRAGMENT = `#version 300 es
precision highp float;
layout(std140) uniform Props { vec4 u_color; vec4 u_opacity_padding; };
out vec4 fragColor;
void main() { fragColor = u_color * u_opacity_padding.x; }
`;

const BACKGROUND_WGSL = `
struct DrawableUniforms { matrix: mat4x4<f32> };
struct PropsUniforms { color: vec4<f32>, opacityPadding: vec4<f32> };
@group(0) @binding(0) var<uniform> drawable: DrawableUniforms;
@group(0) @binding(1) var<uniform> props: PropsUniforms;
struct VertexInput { @location(0) position: vec2<i32> };
struct VertexOutput { @builtin(position) position: vec4<f32> };
@vertex fn vertexMain(input: VertexInput) -> VertexOutput {
    var output: VertexOutput;
    var position = drawable.matrix * vec4<f32>(vec2<f32>(input.position), 0.0, 1.0);
    position.z = (position.z + position.w) * 0.5;
    output.position = position;
    return output;
}
@fragment fn fragmentMain() -> @location(0) vec4<f32> { return props.color * props.opacityPadding.x; }
`;

const BACKGROUND_PATTERN_GLSL_VERTEX = `#version 300 es
precision highp float;
layout(std140) uniform Drawable {
    mat4 u_matrix;
    vec2 u_pixel_coord_upper;
    vec2 u_pixel_coord_lower;
    vec4 u_tile_units_to_pixels_padding;
};
layout(location = 0) in ivec2 a_pos;
out vec2 v_pos_a;
out vec2 v_pos_b;
layout(std140) uniform Props {
    vec4 u_pattern_a;
    vec4 u_pattern_b;
    vec4 u_pattern_sizes;
    vec4 u_scale_mix_opacity;
    vec2 u_texsize;
    vec2 u_props_padding;
};
vec2 getPatternPosition(vec2 size, vec2 position) {
    vec2 offset = mod(mod(mod(u_pixel_coord_upper, size) * 256.0, size) * 256.0 + u_pixel_coord_lower, size);
    return (u_tile_units_to_pixels_padding.x * position + offset) / size;
}
void main() {
    vec2 position = vec2(a_pos);
    gl_Position = u_matrix * vec4(position, 0.0, 1.0);
    v_pos_a = getPatternPosition(u_scale_mix_opacity.x * u_pattern_sizes.xy, position);
    v_pos_b = getPatternPosition(u_scale_mix_opacity.y * u_pattern_sizes.zw, position);
}
`;

const BACKGROUND_PATTERN_GLSL_FRAGMENT = `#version 300 es
precision highp float;
layout(std140) uniform Props {
    vec4 u_pattern_a;
    vec4 u_pattern_b;
    vec4 u_pattern_sizes;
    vec4 u_scale_mix_opacity;
    vec2 u_texsize;
    vec2 u_props_padding;
};
uniform sampler2D PatternTexture;
in vec2 v_pos_a;
in vec2 v_pos_b;
out vec4 fragColor;
void main() {
    vec2 posA = mix(u_pattern_a.xy / u_texsize, u_pattern_a.zw / u_texsize, mod(v_pos_a, 1.0));
    vec2 posB = mix(u_pattern_b.xy / u_texsize, u_pattern_b.zw / u_texsize, mod(v_pos_b, 1.0));
    fragColor = mix(texture(PatternTexture, posA), texture(PatternTexture, posB), u_scale_mix_opacity.z) * u_scale_mix_opacity.w;
}
`;

const BACKGROUND_PATTERN_WGSL = `
struct DrawableUniforms {
    matrix: mat4x4<f32>, pixelCoordUpper: vec2<f32>, pixelCoordLower: vec2<f32>,
    tileUnitsToPixelsPadding: vec4<f32>
};
struct PropsUniforms {
    patternA: vec4<f32>, patternB: vec4<f32>, patternSizes: vec4<f32>,
    scaleMixOpacity: vec4<f32>, textureSize: vec2<f32>, padding: vec2<f32>
};
@group(0) @binding(0) var<uniform> drawable: DrawableUniforms;
@group(0) @binding(1) var<uniform> props: PropsUniforms;
@group(0) @binding(2) var PatternSampler: sampler;
@group(0) @binding(3) var PatternTexture: texture_2d<f32>;
struct VertexInput { @location(0) position: vec2<i32> };
struct VertexOutput { @builtin(position) position: vec4<f32>, @location(0) posA: vec2<f32>, @location(1) posB: vec2<f32> };
fn getPatternPosition(size: vec2<f32>, position: vec2<f32>) -> vec2<f32> {
    let upperRemainder = drawable.pixelCoordUpper - size * floor(drawable.pixelCoordUpper / size);
    let highRemainder = upperRemainder * 256.0 - size * floor(upperRemainder * 256.0 / size);
    let combined = highRemainder * 256.0 + drawable.pixelCoordLower;
    let offset = combined - size * floor(combined / size);
    return (drawable.tileUnitsToPixelsPadding.x * position + offset) / size;
}
@vertex fn vertexMain(input: VertexInput) -> VertexOutput {
    var output: VertexOutput;
    let rawPosition = vec2<f32>(input.position);
    var position = drawable.matrix * vec4<f32>(rawPosition, 0.0, 1.0);
    position.z = (position.z + position.w) * 0.5;
    output.position = position;
    output.posA = getPatternPosition(props.scaleMixOpacity.x * props.patternSizes.xy, rawPosition);
    output.posB = getPatternPosition(props.scaleMixOpacity.y * props.patternSizes.zw, rawPosition);
    return output;
}
@fragment fn fragmentMain(input: VertexOutput) -> @location(0) vec4<f32> {
    let coordA = input.posA - floor(input.posA);
    let coordB = input.posB - floor(input.posB);
    let posA = mix(props.patternA.xy / props.textureSize, props.patternA.zw / props.textureSize, coordA);
    let posB = mix(props.patternB.xy / props.textureSize, props.patternB.zw / props.textureSize, coordB);
    return mix(textureSample(PatternTexture, PatternSampler, posA), textureSample(PatternTexture, PatternSampler, posB), props.scaleMixOpacity.z) * props.scaleMixOpacity.w;
}
`;

type AtlasResources = {texture: Texture; sampler: Sampler; width: number; height: number; imageManager: ImageManager};
const pipelineCaches = new WeakMap<LumaRendererBackend, globalThis.Map<string, RenderPipeline>>();
const atlasCaches = new WeakMap<LumaRendererBackend, AtlasResources>();

function getPipeline(backend: LumaRendererBackend, pattern: boolean, opaque: boolean): RenderPipeline {
    let cache = pipelineCaches.get(backend);
    if (!cache) {
        cache = new globalThis.Map();
        pipelineCaches.set(backend, cache);
    }
    const key = `${pattern ? 'pattern' : 'solid'}-${opaque ? 'opaque' : 'translucent'}`;
    let pipeline = cache.get(key);
    if (pipeline) return pipeline;

    const device = backend.device;
    const shaderLayout = pattern ? BACKGROUND_PATTERN_SHADER_LAYOUT : BACKGROUND_SHADER_LAYOUT;
    let vertexShader;
    let fragmentShader;
    if (device.type === 'webgpu') {
        const shader = backend.registerResource(device.createShader({source: pattern ? BACKGROUND_PATTERN_WGSL : BACKGROUND_WGSL}));
        vertexShader = shader;
        fragmentShader = shader;
    } else {
        vertexShader = backend.registerResource(device.createShader({language: 'glsl', stage: 'vertex', source: pattern ? BACKGROUND_PATTERN_GLSL_VERTEX : BACKGROUND_GLSL_VERTEX}));
        fragmentShader = backend.registerResource(device.createShader({language: 'glsl', stage: 'fragment', source: pattern ? BACKGROUND_PATTERN_GLSL_FRAGMENT : BACKGROUND_GLSL_FRAGMENT}));
    }
    pipeline = backend.registerResource(device.createRenderPipeline({
        id: `maplibre-background-${key}`,
        vs: vertexShader,
        fs: fragmentShader,
        vertexEntryPoint: 'vertexMain',
        fragmentEntryPoint: 'fragmentMain',
        shaderLayout,
        bufferLayout: [{name: 'buffer0', byteStride: 4, attributes: [{attribute: 'a_pos', format: 'sint16x2', byteOffset: 0}]}],
        topology: 'triangle-list',
        colorAttachmentFormats: [device.preferredColorFormat],
        depthStencilAttachmentFormat: 'depth24plus',
        parameters: opaque ?
            {cullMode: 'back', frontFace: 'ccw', depthWriteEnabled: true, depthCompare: 'less-equal'} :
            {cullMode: 'back', frontFace: 'ccw', depthWriteEnabled: false, depthCompare: 'less-equal', blend: true, blendColorOperation: 'add', blendAlphaOperation: 'add', blendColorSrcFactor: 'one', blendColorDstFactor: 'one-minus-src-alpha', blendAlphaSrcFactor: 'one', blendAlphaDstFactor: 'one-minus-src-alpha'}
    }));
    cache.set(key, pipeline);
    return pipeline;
}

function getAtlasResources(backend: LumaRendererBackend, imageManager: ImageManager): AtlasResources {
    const image = imageManager.atlasImage;
    let resources = atlasCaches.get(backend);
    if (resources && (resources.width !== image.width || resources.height !== image.height)) {
        backend.releaseResource(resources.texture);
        backend.releaseResource(resources.sampler);
        atlasCaches.delete(backend);
        resources = undefined;
    }
    if (!resources) {
        const sampler = backend.registerResource(backend.device.createSampler({
            addressModeU: 'clamp-to-edge', addressModeV: 'clamp-to-edge', minFilter: 'linear', magFilter: 'linear'
        }));
        const texture = backend.registerResource(backend.device.createTexture({
            width: image.width,
            height: image.height,
            format: 'rgba8unorm',
            data: premultiplyAlpha(image.data),
            sampler
        }));
        resources = {texture, sampler, width: image.width, height: image.height, imageManager};
        atlasCaches.set(backend, resources);
        imageManager.dirty = false;
    } else if (resources.imageManager !== imageManager || imageManager.dirty) {
        resources.texture.writeData(premultiplyAlpha(image.data));
        resources.imageManager = imageManager;
        imageManager.dirty = false;
    }
    return resources;
}

/** Draws planar solid and patterned background layers with luma. */
export function drawLumaBackground(painter: Painter, _tileManager: TileManager, layer: BackgroundStyleLayer, coordinates: OverscaledTileID[], renderOptions: RenderOptions): void {
    if ((renderOptions.isRenderingGlobe && !painter.rendererBackend.supportsGlobe()) ||
        (renderOptions.isRenderingToTexture && !painter.rendererBackend.supportsRenderToTexture())) {
        (painter.rendererBackend as LumaRendererBackend).warnUnsupported(layer.id, 'background outside planar rendering');
        return;
    }
    const opacity = layer.paint.get('background-opacity');
    if (opacity === 0) return;
    const color = layer.paint.get('background-color');
    const image = layer.paint.get('background-pattern');
    if (painter.isPatternMissing(image)) return;
    const opaque = !image && color.a === 1 && opacity === 1 && painter.opaquePassEnabledForLayer();
    if (painter.renderPass !== (opaque ? 'opaque' : 'translucent')) return;

    const backend = painter.rendererBackend as LumaRendererBackend;
    const pipeline = getPipeline(backend, Boolean(image), opaque);
    const shaderLayout = image ? BACKGROUND_PATTERN_SHADER_LAYOUT : BACKGROUND_SHADER_LAYOUT;
    const tileSize = painter.transform.tileSize;
    const tileIDs = coordinates?.length ? coordinates : coveringTiles(painter.transform, {tileSize});

    for (const tileID of tileIDs) {
        const projectionData = painter.transform.getProjectionData({overscaledTileID: tileID, applyGlobeMatrix: false, applyTerrainMatrix: false});
        const mesh = painter.style.projection.getMeshFromTileID(painter.context, tileID.canonical, false, true, 'raster');
        const drawableData = new Float32Array(image ? 24 : 16);
        drawableData.set(projectionData.mainMatrix);
        let propsData: Float32Array;
        let textureBindings = {};

        if (image) {
            const values = backgroundPatternUniformValues(opacity, painter, image, {tileID, tileSize}, layer.getCrossfadeParameters());
            drawableData.set(values.u_pixel_coord_upper as [number, number], 16);
            drawableData.set(values.u_pixel_coord_lower as [number, number], 18);
            drawableData[20] = values.u_tile_units_to_pixels as number;
            propsData = new Float32Array(20);
            propsData.set([...(values.u_pattern_tl_a as [number, number]), ...(values.u_pattern_br_a as [number, number])], 0);
            propsData.set([...(values.u_pattern_tl_b as [number, number]), ...(values.u_pattern_br_b as [number, number])], 4);
            propsData.set([...(values.u_pattern_size_a as [number, number]), ...(values.u_pattern_size_b as [number, number])], 8);
            propsData.set([values.u_scale_a as number, values.u_scale_b as number, values.u_mix as number, opacity], 12);
            propsData.set(values.u_texsize as [number, number], 16);
            const atlas = getAtlasResources(backend, painter.imageManager);
            textureBindings = {PatternSampler: atlas.sampler, PatternTexture: atlas.texture};
        } else {
            propsData = new Float32Array([color.r, color.g, color.b, color.a, opacity, 0, 0, 0]);
        }

        const drawable = backend.writeUniforms(drawableData);
        const props = backend.writeUniforms(propsData);
        for (const segment of mesh.segments.get()) {
            const vertexArray = getVertexArray(backend.device, `${pipeline.id}-${segment.vertexOffset}`, shaderLayout, [mesh.vertexBuffer], mesh.indexBuffer, segment.vertexOffset);
            const depth = 1 - ((1 + painter.currentLayer) * painter.numSublayers) * painter.depthEpsilon;
            backend.getRenderPass().setParameters({viewport: [0, 0, painter.width, painter.height, depth, depth]});
            drawIndexed(pipeline, backend.getRenderPass(), vertexArray, segment, {Drawable: drawable, Props: props, ...textureBindings});
        }
    }
}
