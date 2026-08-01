import type {RenderPipeline, Sampler, ShaderLayout, Texture} from '@luma.gl/core';

import {drawIndexed, getVertexArray} from './luma_resources.ts';
import type {LumaRendererBackend} from './luma_renderer_backend.ts';

import type {Painter, RenderOptions} from '../render/painter.ts';
import type {RasterStyleLayer} from '../style/style_layer/raster_style_layer.ts';
import type {Tile} from '../tile/tile.ts';
import type {TileManager} from '../tile/tile_manager.ts';
import type {OverscaledTileID} from '../tile/tile_id.ts';

const RASTER_SHADER_LAYOUT: ShaderLayout = {
    attributes: [{name: 'a_pos', location: 0, type: 'vec2<i32>'}],
    bindings: [
        {name: 'Drawable', type: 'uniform', group: 0, location: 0},
        {name: 'Props', type: 'uniform', group: 0, location: 1},
        {name: 'RasterSampler', type: 'sampler', group: 0, location: 2},
        {name: 'RasterTexture', type: 'texture', group: 0, location: 3}
    ]
};

const RASTER_GLSL_VERTEX = `#version 300 es
precision highp float;
layout(std140) uniform Drawable { mat4 u_matrix; };
layout(location = 0) in ivec2 a_pos;
out vec2 v_tex;
void main() {
    vec2 position = vec2(a_pos);
    gl_Position = u_matrix * vec4(position, 0.0, 1.0);
    v_tex = position / 8192.0;
}
`;

const RASTER_GLSL_FRAGMENT = `#version 300 es
precision highp float;
layout(std140) uniform Props {
    vec4 u_values0;
    vec4 u_values1;
};
uniform sampler2D RasterTexture;
in vec2 v_tex;
out vec4 fragColor;
void main() {
    vec4 color = texture(RasterTexture, v_tex);
    if (color.a > 0.0) color.rgb /= color.a;
    vec3 rgb = color.rgb;
    rgb = vec3(
        dot(rgb, u_values1.yzw),
        dot(rgb, u_values1.wyz),
        dot(rgb, u_values1.zwy));
    float average = (color.r + color.g + color.b) / 3.0;
    rgb += (average - rgb) * u_values0.w;
    rgb = (rgb - 0.5) * u_values1.x + 0.5;
    rgb = mix(vec3(u_values0.y), vec3(u_values0.z), rgb);
    color.a *= u_values0.x;
    fragColor = vec4(rgb * color.a, color.a);
}
`;

const RASTER_WGSL = `
struct DrawableUniforms { matrix: mat4x4<f32> };
struct PropsUniforms { values0: vec4<f32>, values1: vec4<f32> };
@group(0) @binding(0) var<uniform> drawable: DrawableUniforms;
@group(0) @binding(1) var<uniform> props: PropsUniforms;
@group(0) @binding(2) var RasterSampler: sampler;
@group(0) @binding(3) var RasterTexture: texture_2d<f32>;
struct VertexInput { @location(0) position: vec2<i32> };
struct VertexOutput { @builtin(position) position: vec4<f32>, @location(0) textureCoordinate: vec2<f32> };
@vertex fn vertexMain(input: VertexInput) -> VertexOutput {
    var output: VertexOutput;
    let rawPosition = vec2<f32>(input.position);
    var position = drawable.matrix * vec4<f32>(rawPosition, 0.0, 1.0);
    position.z = (position.z + position.w) * 0.5;
    output.position = position;
    output.textureCoordinate = rawPosition / 8192.0;
    return output;
}
@fragment fn fragmentMain(input: VertexOutput) -> @location(0) vec4<f32> {
    var color = textureSample(RasterTexture, RasterSampler, input.textureCoordinate);
    if (color.a > 0.0) { color = vec4<f32>(color.rgb / color.a, color.a); }
    var rgb = color.rgb;
    rgb = vec3<f32>(
        dot(rgb, props.values1.yzw),
        dot(rgb, props.values1.wyz),
        dot(rgb, props.values1.zwy));
    let average = (color.r + color.g + color.b) / 3.0;
    rgb += (vec3<f32>(average) - rgb) * props.values0.w;
    rgb = (rgb - vec3<f32>(0.5)) * props.values1.x + vec3<f32>(0.5);
    rgb = mix(vec3<f32>(props.values0.y), vec3<f32>(props.values0.z), rgb);
    color.a *= props.values0.x;
    return vec4<f32>(rgb * color.a, color.a);
}
`;

type RasterResources = {image: HTMLImageElement | ImageBitmap; texture: Texture};

const pipelineCaches = new WeakMap<LumaRendererBackend, globalThis.Map<boolean, RenderPipeline>>();
const samplerCaches = new WeakMap<LumaRendererBackend, globalThis.Map<boolean, Sampler>>();
const rasterCaches = new WeakMap<Tile, RasterResources>();

function getPipeline(backend: LumaRendererBackend, depthWriteEnabled: boolean): RenderPipeline {
    let cache = pipelineCaches.get(backend);
    if (!cache) {
        cache = new globalThis.Map();
        pipelineCaches.set(backend, cache);
    }
    let pipeline = cache.get(depthWriteEnabled);
    if (pipeline) return pipeline;

    const device = backend.device;
    let vertexShader;
    let fragmentShader;
    if (device.type === 'webgpu') {
        const shader = backend.registerResource(device.createShader({source: RASTER_WGSL}));
        vertexShader = shader;
        fragmentShader = shader;
    } else {
        vertexShader = backend.registerResource(device.createShader({language: 'glsl', stage: 'vertex', source: RASTER_GLSL_VERTEX}));
        fragmentShader = backend.registerResource(device.createShader({language: 'glsl', stage: 'fragment', source: RASTER_GLSL_FRAGMENT}));
    }
    pipeline = backend.registerResource(device.createRenderPipeline({
        id: `maplibre-raster-${depthWriteEnabled ? 'depth' : 'blend'}`,
        vs: vertexShader,
        fs: fragmentShader,
        vertexEntryPoint: 'vertexMain',
        fragmentEntryPoint: 'fragmentMain',
        shaderLayout: RASTER_SHADER_LAYOUT,
        bufferLayout: [{name: 'buffer0', byteStride: 4, attributes: [{attribute: 'a_pos', format: 'sint16x2', byteOffset: 0}]}],
        topology: 'triangle-list',
        colorAttachmentFormats: [device.preferredColorFormat],
        depthStencilAttachmentFormat: 'depth24plus',
        parameters: {
            cullMode: 'back',
            frontFace: 'ccw',
            depthWriteEnabled,
            depthCompare: 'less',
            blend: true,
            blendColorOperation: 'add',
            blendAlphaOperation: 'add',
            blendColorSrcFactor: 'one',
            blendColorDstFactor: 'one-minus-src-alpha',
            blendAlphaSrcFactor: 'one',
            blendAlphaDstFactor: 'one-minus-src-alpha'
        }
    }));
    cache.set(depthWriteEnabled, pipeline);
    return pipeline;
}

function getSampler(backend: LumaRendererBackend, nearest: boolean): Sampler {
    let cache = samplerCaches.get(backend);
    if (!cache) {
        cache = new globalThis.Map();
        samplerCaches.set(backend, cache);
    }
    let sampler = cache.get(nearest);
    if (!sampler) {
        sampler = backend.registerResource(backend.device.createSampler({
            addressModeU: 'clamp-to-edge',
            addressModeV: 'clamp-to-edge',
            minFilter: nearest ? 'nearest' : 'linear',
            magFilter: nearest ? 'nearest' : 'linear'
        }));
        cache.set(nearest, sampler);
    }
    return sampler;
}

function getTexture(backend: LumaRendererBackend, tile: Tile): Texture | null {
    const image = tile.rasterImage;
    if (!image?.width || !image.height) return null;
    let resources = rasterCaches.get(tile);
    if (resources?.image === image && !resources.texture.destroyed) return resources.texture;
    resources?.texture.destroy();
    const texture = tile.registerBackendResource(backend.device.createTexture({
        width: image.width,
        height: image.height,
        format: 'rgba8unorm',
        data: image
    }));
    resources = {image, texture};
    rasterCaches.set(tile, resources);
    return texture;
}

function getSpinWeights(angle: number): [number, number, number] {
    const radians = angle * Math.PI / 180;
    const sine = Math.sin(radians);
    const cosine = Math.cos(radians);
    return [
        (2 * cosine + 1) / 3,
        (-Math.sqrt(3) * sine - cosine + 1) / 3,
        (Math.sqrt(3) * sine - cosine + 1) / 3
    ];
}

function getSaturationFactor(saturation: number): number {
    return saturation > 0 ? 1 - 1 / (1.001 - saturation) : -saturation;
}

function getContrastFactor(contrast: number): number {
    return contrast > 0 ? 1 / (1 - contrast) : 1 + contrast;
}

/** Draws planar raster tiles, including MapLibre raster color adjustments, with luma. */
export function drawLumaRaster(
    painter: Painter,
    tileManager: TileManager,
    layer: RasterStyleLayer,
    coordinates: OverscaledTileID[],
    renderOptions: RenderOptions
): void {
    if (painter.renderPass !== 'translucent' || layer.paint.get('raster-opacity') === 0 || !coordinates.length) return;
    const backend = painter.rendererBackend as LumaRendererBackend;
    if ((renderOptions.isRenderingGlobe && !painter.rendererBackend.supportsGlobe()) ||
        (renderOptions.isRenderingToTexture && !painter.rendererBackend.supportsRenderToTexture())) {
        backend.warnUnsupported(layer.id, 'raster outside planar rendering');
        return;
    }

    const opacity = layer.paint.get('raster-opacity');
    const depthWriteEnabled = opacity === 1;
    const pipeline = getPipeline(backend, depthWriteEnabled);
    const nearest = layer.paint.get('resampling') === 'nearest' || layer.paint.get('raster-resampling') === 'nearest';
    const sampler = getSampler(backend, nearest);
    const spinWeights = getSpinWeights(layer.paint.get('raster-hue-rotate'));
    const propsData = new Float32Array([
        opacity,
        layer.paint.get('raster-brightness-min'),
        layer.paint.get('raster-brightness-max'),
        getSaturationFactor(layer.paint.get('raster-saturation')),
        getContrastFactor(layer.paint.get('raster-contrast')),
        ...spinWeights
    ]);
    const minimumTileZoom = coordinates[coordinates.length - 1].overscaledZ;

    for (const coordinate of coordinates) {
        const tile = tileManager.getTile(coordinate);
        const texture = getTexture(backend, tile);
        if (!texture) continue;
        const projectionData = painter.transform.getProjectionData({
            overscaledTileID: coordinate,
            aligned: !painter.options.moving,
            applyGlobeMatrix: false,
            applyTerrainMatrix: false
        });
        const mesh = painter.style.projection.getMeshFromTileID(painter.context, coordinate.canonical, false, true, 'raster');
        const drawable = backend.writeUniforms(new Float32Array(projectionData.mainMatrix));
        const props = backend.writeUniforms(propsData);
        const depth = 1 - ((1 + painter.currentLayer) * painter.numSublayers + coordinate.overscaledZ - minimumTileZoom) * painter.depthEpsilon;
        backend.getRenderPass().setParameters({
            viewport: [0, 0, painter.width, painter.height, depthWriteEnabled ? depth : 0, depthWriteEnabled ? depth : 1]
        });
        for (const segment of mesh.segments.get()) {
            const vertexArray = getVertexArray(
                backend.device,
                `${pipeline.id}-${segment.vertexOffset}`,
                RASTER_SHADER_LAYOUT,
                [mesh.vertexBuffer],
                mesh.indexBuffer,
                segment.vertexOffset
            );
            drawIndexed(pipeline, backend.getRenderPass(), vertexArray, segment, {
                Drawable: drawable,
                Props: props,
                RasterSampler: sampler,
                RasterTexture: texture
            });
        }
    }
}
