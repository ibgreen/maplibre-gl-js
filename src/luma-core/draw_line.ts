import {Color} from '@maplibre/maplibre-gl-style-spec';

import {lineSDFUniformValues, lineUniformValues} from '../webgl/program/line_program.ts';
import {createBufferLayout, drawIndexed, getVertexArray} from './luma_resources.ts';
import type {LumaRendererBackend} from './luma_renderer_backend.ts';
import {
    getTileClippingUniformValues,
    TILE_CLIPPING_GLSL,
    TILE_CLIPPING_WGSL,
    tileClippingUniformTypes
} from './tile_clipping.ts';
import {defineUniformBlock, type UniformPacking} from './uniform_abi.ts';

import type {AttributeShaderType, BufferLayout, RenderPipeline, Sampler, ShaderLayout, Texture} from '@luma.gl/core';
import type {LineBucket} from '../data/bucket/line_bucket.ts';
import type {PaintAttribute} from '../data/program_configuration.ts';
import type {Painter, RenderOptions} from '../render/painter.ts';
import type {LineStyleLayer} from '../style/style_layer/line_style_layer.ts';
import type {TileManager} from '../tile/tile_manager.ts';
import type {OverscaledTileID} from '../tile/tile_id.ts';

const LINE_PROPERTIES = [
    'line-color',
    'line-blur',
    'line-opacity',
    'line-gap-width',
    'line-offset',
    'line-width',
    'line-floorwidth'
] as const;

const ATTRIBUTE_LOCATIONS: Record<string, number> = {
    'line-color': 2,
    'line-blur': 3,
    'line-opacity': 4,
    'line-gap-width': 5,
    'line-offset': 6,
    'line-width': 7,
    'line-floorwidth': 8
};

const SHADER_NAMES: Record<string, string> = {
    'line-color': 'color',
    'line-blur': 'blur',
    'line-opacity': 'opacity',
    'line-gap-width': 'gapwidth',
    'line-offset': 'offset',
    'line-width': 'width',
    'line-floorwidth': 'floorwidth'
};

const LINE_TILE_UNIFORM_BLOCK = defineUniformBlock('tile', {
    u_matrix: 'mat4x4<f32>',
    u_translation_ratio: 'vec4<f32>',
    u_units_to_pixels: 'vec4<f32>',
    u_dash_scale: 'vec4<f32>',
    u_factors0: 'vec4<f32>',
    u_factors1: 'vec4<f32>',
    ...tileClippingUniformTypes
} as const);

const LINE_LAYER_UNIFORM_BLOCK = defineUniformBlock('layer', {
    u_color: 'vec4<f32>',
    u_style0: 'vec4<f32>',
    u_style1: 'vec4<f32>',
    u_dash_from: 'vec4<f32>',
    u_dash_to: 'vec4<f32>'
} as const);

type LinePipeline = {pipeline: RenderPipeline; shaderLayout: ShaderLayout};
type LineAtlasResources = {texture: Texture; sampler: Sampler};

const pipelineCaches = new WeakMap<LumaRendererBackend, globalThis.Map<string, LinePipeline>>();
const lineAtlasCaches = new WeakMap<LumaRendererBackend, LineAtlasResources>();

function getAttributeType(attribute: PaintAttribute): AttributeShaderType {
    if (attribute.valueType === 'color') return attribute.kind === 'composite' ? 'vec4<f32>' : 'vec2<f32>';
    return attribute.kind === 'composite' ? 'vec2<f32>' : 'f32';
}

function getGLSLAttributeType(attribute: PaintAttribute): string {
    if (attribute.valueType === 'color') return attribute.kind === 'composite' ? 'vec4' : 'vec2';
    return attribute.kind === 'composite' ? 'vec2' : 'float';
}

function createShaderLayout(attributes: PaintAttribute[], dashed: boolean, webGPU: boolean, packing: UniformPacking): ShaderLayout {
    const bindings: ShaderLayout['bindings'] = [
        LINE_TILE_UNIFORM_BLOCK.getBinding(packing),
        LINE_LAYER_UNIFORM_BLOCK.getBinding(packing)
    ];
    if (dashed) {
        bindings.push(
            {name: 'DashSampler', type: 'sampler', group: 0, location: 4},
            {name: 'DashTexture', type: 'texture', group: 0, location: 5}
        );
    }
    return {
        attributes: [
            {name: 'a_pos_normal', location: 0, type: 'vec2<i32>'},
            {name: 'a_data', location: 1, type: webGPU ? 'vec4<u32>' : 'vec4<f32>'},
            ...attributes.map((attribute) => ({
                name: attribute.name,
                location: ATTRIBUTE_LOCATIONS[attribute.property],
                type: getAttributeType(attribute)
            }))
        ],
        bindings
    };
}

function createEvaluation(attribute: PaintAttribute, language: 'glsl' | 'wgsl'): string {
    const shaderName = SHADER_NAMES[attribute.property];
    const propertyIndex = LINE_PROPERTIES.indexOf(attribute.property as typeof LINE_PROPERTIES[number]);
    const factorName = `factors${Math.floor(propertyIndex / 4)}.${'xyzw'[propertyIndex % 4]}`;
    if (language === 'glsl') {
        if (attribute.valueType === 'color') {
            return attribute.kind === 'composite' ?
                `${shaderName} = mix(decodeColor(${attribute.name}.xy), decodeColor(${attribute.name}.zw), u_${factorName});` :
                `${shaderName} = decodeColor(${attribute.name});`;
        }
        return attribute.kind === 'composite' ?
            `${shaderName} = mix(${attribute.name}.x, ${attribute.name}.y, u_${factorName});` :
            `${shaderName} = ${attribute.name};`;
    }
    if (attribute.valueType === 'color') {
        return attribute.kind === 'composite' ?
            `${shaderName} = mix(decodeColor(input.${attribute.name}.xy), decodeColor(input.${attribute.name}.zw), tile.u_${factorName});` :
            `${shaderName} = decodeColor(input.${attribute.name});`;
    }
    return attribute.kind === 'composite' ?
        `${shaderName} = mix(input.${attribute.name}.x, input.${attribute.name}.y, tile.u_${factorName});` :
        `${shaderName} = input.${attribute.name};`;
}

function createGLSL(attributes: PaintAttribute[], dashed: boolean): {vertex: string; fragment: string} {
    const declarations = attributes.map((attribute) =>
        `layout(location = ${ATTRIBUTE_LOCATIONS[attribute.property]}) in ${getGLSLAttributeType(attribute)} ${attribute.name};`).join('\n');
    const evaluations = attributes.map((attribute) => createEvaluation(attribute, 'glsl')).join('\n    ');
    return {
        vertex: `#version 300 es
precision highp float;
${LINE_TILE_UNIFORM_BLOCK.glslDeclaration}
${LINE_LAYER_UNIFORM_BLOCK.glslDeclaration}
layout(location = 0) in ivec2 a_pos_normal;
layout(location = 1) in vec4 a_data;
${declarations}
out vec2 v_normal;
flat out vec2 v_width2;
out float v_gamma_scale;
out vec4 v_color;
out vec2 v_tile_position;
flat out float v_blur;
flat out float v_device_pixel_ratio;
${dashed ? 'out vec2 v_tex_a;\nout vec2 v_tex_b;\nflat out float v_floorwidth;' : ''}
vec2 unpackFloat(float packedValue) {
    float highValue = floor(packedValue / 256.0);
    return vec2(highValue, packedValue - highValue * 256.0);
}
vec4 decodeColor(vec2 encodedColor) { return vec4(unpackFloat(encodedColor.x), unpackFloat(encodedColor.y)) / 255.0; }
void main() {
    vec4 color = u_color;
    float blur = u_style0.x; float opacity = u_style0.y; float gapwidth = u_style0.z; float width = u_style0.w;
    float offset = u_style1.x; float floorwidth = u_style1.y;
    ${evaluations}
    if (opacity < 0.01) { gl_Position = vec4(-2.0, -2.0, -2.0, 1.0); return; }
    float antialiasing = 1.0 / u_translation_ratio.w / 2.0;
    vec2 extrude = a_data.xy - 128.0;
    float direction = mod(a_data.z, 4.0) - 1.0;
    float linesofar = (floor(a_data.z / 4.0) + a_data.w * 64.0) * 2.0;
    vec2 pos = floor(vec2(a_pos_normal) * 0.5);
    vec2 normal = vec2(a_pos_normal) - 2.0 * pos;
    normal.y = normal.y * 2.0 - 1.0;
    v_normal = normal;
    gapwidth *= 0.5;
    float halfwidth = width * 0.5;
    offset *= -1.0;
    float inset = gapwidth + (gapwidth > 0.0 ? antialiasing : 0.0);
    float outset = gapwidth + halfwidth * (gapwidth > 0.0 ? 2.0 : 1.0) + (halfwidth == 0.0 ? 0.0 : antialiasing);
    vec2 dist = outset * extrude / 63.0;
    float directionU = 0.5 * direction;
    float directionT = 1.0 - abs(directionU);
    vec2 offsetVector = offset * extrude / 63.0 * normal.y * mat2(directionT, -directionU, directionU, directionT);
    vec2 translated = pos + offsetVector / u_translation_ratio.z + u_translation_ratio.xy;
    vec2 extruded = translated + dist / u_translation_ratio.z;
    vec4 projectedWithoutExtrude = u_matrix * vec4(translated, 0.0, 1.0);
    vec4 projectedWithExtrude = u_matrix * vec4(extruded, 0.0, 1.0);
    gl_Position = projectedWithExtrude;
    float withoutPerspective = length(dist);
    float withPerspective = length((projectedWithExtrude.xy - projectedWithoutExtrude.xy) / projectedWithExtrude.w * u_units_to_pixels.xy);
    v_gamma_scale = withoutPerspective / max(withPerspective, 0.000001);
    v_width2 = vec2(outset, inset);
    v_color = color * opacity * u_style1.z;
    v_tile_position = extruded;
    v_blur = blur;
    v_device_pixel_ratio = u_translation_ratio.w;
    ${dashed ? `
    float patternScaleAX = u_units_to_pixels.z / u_dash_from.w / u_dash_scale.x;
    float patternScaleAY = -u_dash_from.z / 2.0 / u_dash_scale.w;
    float patternScaleBX = u_units_to_pixels.z / u_dash_to.w / u_dash_scale.y;
    float patternScaleBY = -u_dash_to.z / 2.0 / u_dash_scale.w;
    v_tex_a = vec2(linesofar * patternScaleAX / floorwidth, normal.y * patternScaleAY + (u_dash_from.y + 0.5) / u_dash_scale.w);
    v_tex_b = vec2(linesofar * patternScaleBX / floorwidth, normal.y * patternScaleBY + (u_dash_to.y + 0.5) / u_dash_scale.w);
    v_floorwidth = floorwidth;
    ` : ''}
}
`,
        fragment: `#version 300 es
precision highp float;
${LINE_TILE_UNIFORM_BLOCK.glslDeclaration}
${LINE_LAYER_UNIFORM_BLOCK.glslDeclaration}
in vec2 v_normal;
flat in vec2 v_width2;
in float v_gamma_scale;
in vec4 v_color;
in vec2 v_tile_position;
flat in float v_blur;
flat in float v_device_pixel_ratio;
${dashed ? 'uniform sampler2D DashTexture;\nin vec2 v_tex_a;\nin vec2 v_tex_b;\nflat in float v_floorwidth;' : ''}
out vec4 fragColor;
${TILE_CLIPPING_GLSL}
void main() {
    if (isTilePositionClipped(v_tile_position)) discard;
    float dist = length(v_normal) * v_width2.x;
    float blur2 = (v_blur + 1.0 / v_device_pixel_ratio) * v_gamma_scale;
    float alpha = clamp(min(dist - (v_width2.y - blur2), v_width2.x - dist) / max(blur2, 0.000001), 0.0, 1.0);
    ${dashed ? `
    float sdfDistanceA = texture(DashTexture, v_tex_a).r;
    float sdfDistanceB = texture(DashTexture, v_tex_b).r;
    float sdfDistance = mix(sdfDistanceA, sdfDistanceB, u_units_to_pixels.w);
    float sdfGamma = (u_dash_scale.z / 256.0 / u_translation_ratio.w) / min(u_dash_from.w, u_dash_to.w);
    alpha *= smoothstep(0.5 - sdfGamma / v_floorwidth, 0.5 + sdfGamma / v_floorwidth, sdfDistance);
    ` : ''}
    fragColor = v_color * alpha;
}
`
    };
}

function createWGSL(attributes: PaintAttribute[], dashed: boolean): string {
    const attributeFields = attributes.map((attribute) =>
        `@location(${ATTRIBUTE_LOCATIONS[attribute.property]}) ${attribute.name}: ${getAttributeType(attribute)}`).join(',\n    ');
    const evaluations = attributes.map((attribute) => createEvaluation(attribute, 'wgsl')).join('\n    ');
    return `
${LINE_TILE_UNIFORM_BLOCK.wgslDeclaration}
${LINE_LAYER_UNIFORM_BLOCK.wgslDeclaration}
${dashed ? '@group(0) @binding(4) var DashSampler: sampler;\n@group(0) @binding(5) var DashTexture: texture_2d<f32>;' : ''}
struct VertexInput {
    @location(0) a_pos_normal: vec2<i32>,
    @location(1) a_data: vec4<u32>${attributeFields ? `,\n    ${attributeFields}` : ''}
};
struct VertexOutput {
    @builtin(position) position: vec4<f32>,
    @location(0) normal: vec2<f32>,
    @location(1) @interpolate(flat) width2: vec2<f32>,
    @location(2) gammaScale: f32,
    @location(3) color: vec4<f32>,
    @location(4) tilePosition: vec2<f32>,
    @location(8) @interpolate(flat) blur: f32${dashed ? ',\n    @location(5) texA: vec2<f32>,\n    @location(6) texB: vec2<f32>,\n    @location(7) @interpolate(flat) floorwidth: f32' : ''}
};
fn unpackFloat(packedValue: f32) -> vec2<f32> {
    let highValue = floor(packedValue / 256.0);
    return vec2<f32>(highValue, packedValue - highValue * 256.0);
}
fn decodeColor(encodedColor: vec2<f32>) -> vec4<f32> { return vec4<f32>(unpackFloat(encodedColor.x), unpackFloat(encodedColor.y)) / 255.0; }
fn floatMod(value: f32, divisor: f32) -> f32 { return value - divisor * floor(value / divisor); }
@vertex fn vertexMain(input: VertexInput) -> VertexOutput {
    var output: VertexOutput;
    var color = layer.u_color;
    var blur = layer.u_style0.x; var opacity = layer.u_style0.y; var gapwidth = layer.u_style0.z; var width = layer.u_style0.w;
    var offset = layer.u_style1.x; var floorwidth = layer.u_style1.y;
    ${evaluations}
    let antialiasing = 1.0 / tile.u_translation_ratio.w / 2.0;
    let data = vec4<f32>(input.a_data);
    let extrude = data.xy - vec2<f32>(128.0);
    let direction = floatMod(data.z, 4.0) - 1.0;
    let linesofar = (floor(data.z / 4.0) + data.w * 64.0) * 2.0;
    let rawPosition = vec2<f32>(input.a_pos_normal);
    let pos = floor(rawPosition * 0.5);
    var normal = rawPosition - 2.0 * pos;
    normal.y = normal.y * 2.0 - 1.0;
    output.normal = normal;
    gapwidth *= 0.5;
    let halfwidth = width * 0.5;
    offset *= -1.0;
    let inset = gapwidth + select(0.0, antialiasing, gapwidth > 0.0);
    let outset = gapwidth + halfwidth * select(1.0, 2.0, gapwidth > 0.0) + select(antialiasing, 0.0, halfwidth == 0.0);
    let dist = outset * extrude / 63.0;
    let directionU = 0.5 * direction;
    let directionT = 1.0 - abs(directionU);
    let baseOffset = offset * extrude / 63.0 * normal.y;
    let offsetVector = vec2<f32>(baseOffset.x * directionT - baseOffset.y * directionU, baseOffset.x * directionU + baseOffset.y * directionT);
    let translated = pos + offsetVector / tile.u_translation_ratio.z + tile.u_translation_ratio.xy;
    let extruded = translated + dist / tile.u_translation_ratio.z;
    let projectedWithoutExtrude = tile.u_matrix * vec4<f32>(translated, 0.0, 1.0);
    var projectedWithExtrude = tile.u_matrix * vec4<f32>(extruded, 0.0, 1.0);
    let withoutPerspective = length(dist);
    let withPerspective = length((projectedWithExtrude.xy - projectedWithoutExtrude.xy) / projectedWithExtrude.w * tile.u_units_to_pixels.xy);
    output.gammaScale = withoutPerspective / max(withPerspective, 0.000001);
    projectedWithExtrude.z = (projectedWithExtrude.z + projectedWithExtrude.w) * 0.5;
    output.position = projectedWithExtrude;
    output.width2 = vec2<f32>(outset, inset);
    output.color = color * opacity * layer.u_style1.z;
    output.tilePosition = extruded;
    output.blur = blur;
    ${dashed ? `
    let patternScaleAX = tile.u_units_to_pixels.z / layer.u_dash_from.w / tile.u_dash_scale.x;
    let patternScaleAY = -layer.u_dash_from.z / 2.0 / tile.u_dash_scale.w;
    let patternScaleBX = tile.u_units_to_pixels.z / layer.u_dash_to.w / tile.u_dash_scale.y;
    let patternScaleBY = -layer.u_dash_to.z / 2.0 / tile.u_dash_scale.w;
    output.texA = vec2<f32>(linesofar * patternScaleAX / floorwidth, normal.y * patternScaleAY + (layer.u_dash_from.y + 0.5) / tile.u_dash_scale.w);
    output.texB = vec2<f32>(linesofar * patternScaleBX / floorwidth, normal.y * patternScaleBY + (layer.u_dash_to.y + 0.5) / tile.u_dash_scale.w);
    output.floorwidth = floorwidth;
    ` : ''}
    return output;
}
${TILE_CLIPPING_WGSL}
@fragment fn fragmentMain(input: VertexOutput) -> @location(0) vec4<f32> {
    if (isTilePositionClipped(input.tilePosition)) { discard; }
    let distance = length(input.normal) * input.width2.x;
    let blurWidth = (input.blur + 1.0 / tile.u_translation_ratio.w) * input.gammaScale;
    var alpha = clamp(min(distance - (input.width2.y - blurWidth), input.width2.x - distance) / max(blurWidth, 0.000001), 0.0, 1.0);
    ${dashed ? `
    let sdfDistanceA = textureSample(DashTexture, DashSampler, input.texA).r;
    let sdfDistanceB = textureSample(DashTexture, DashSampler, input.texB).r;
    let sdfDistance = mix(sdfDistanceA, sdfDistanceB, tile.u_units_to_pixels.w);
    let sdfGamma = (tile.u_dash_scale.z / 256.0 / tile.u_translation_ratio.w) / min(layer.u_dash_from.w, layer.u_dash_to.w);
    alpha *= smoothstep(0.5 - sdfGamma / input.floorwidth, 0.5 + sdfGamma / input.floorwidth, sdfDistance);
    ` : ''}
    return input.color * alpha;
}
`;
}

function getPipeline(backend: LumaRendererBackend, attributes: PaintAttribute[], dashed: boolean): LinePipeline {
    let cache = pipelineCaches.get(backend);
    if (!cache) {
        cache = new globalThis.Map();
        pipelineCaches.set(backend, cache);
    }
    const key = `${dashed ? 'dash' : 'solid'}:${attributes.map((attribute) => `${attribute.property}:${attribute.kind}`).join(',')}`;
    const cached = cache.get(key);
    if (cached) return cached;

    const device = backend.device;
    const packing = device.type === 'webgpu' ? 'wgsl-uniform' : 'std140';
    const shaderLayout = createShaderLayout(attributes, dashed, device.type === 'webgpu', packing);
    let vertexShader;
    let fragmentShader;
    if (device.type === 'webgpu') {
        const shader = backend.registerResource(device.createShader({source: createWGSL(attributes, dashed)}));
        vertexShader = shader;
        fragmentShader = shader;
    } else {
        const source = createGLSL(attributes, dashed);
        vertexShader = backend.registerResource(device.createShader({language: 'glsl', stage: 'vertex', source: source.vertex}));
        fragmentShader = backend.registerResource(device.createShader({language: 'glsl', stage: 'fragment', source: source.fragment}));
    }
    const bufferLayout: BufferLayout[] = [
        {
            name: 'buffer0',
            byteStride: 8,
            attributes: [
                {attribute: 'a_pos_normal', format: 'sint16x2', byteOffset: 0},
                {attribute: 'a_data', format: 'uint8x4', byteOffset: 4}
            ]
        },
        ...attributes.map((attribute, index) => createBufferLayout(`buffer${index + 1}`, attribute.vertexBuffer, 0))
    ];
    const pipeline = backend.registerResource(device.createRenderPipeline({
        id: `maplibre-line-${key}`,
        vs: vertexShader,
        fs: fragmentShader,
        vertexEntryPoint: 'vertexMain',
        fragmentEntryPoint: 'fragmentMain',
        shaderLayout,
        bufferLayout,
        topology: 'triangle-list',
        colorAttachmentFormats: [device.preferredColorFormat],
        depthStencilAttachmentFormat: 'depth24plus',
        parameters: {
            cullMode: 'none',
            depthWriteEnabled: false,
            depthCompare: 'less-equal',
            blend: true,
            blendColorOperation: 'add',
            blendAlphaOperation: 'add',
            blendColorSrcFactor: 'one',
            blendColorDstFactor: 'one-minus-src-alpha',
            blendAlphaSrcFactor: 'one',
            blendAlphaDstFactor: 'one-minus-src-alpha'
        }
    }));
    const result = {pipeline, shaderLayout};
    cache.set(key, result);
    return result;
}

function getLineAtlasResources(backend: LumaRendererBackend, painter: Painter): LineAtlasResources {
    let resources = lineAtlasCaches.get(backend);
    if (!resources) {
        const sampler = backend.registerResource(backend.device.createSampler({
            addressModeU: 'repeat', addressModeV: 'repeat', minFilter: 'linear', magFilter: 'linear'
        }));
        const texture = backend.registerResource(backend.device.createTexture({
            width: painter.lineAtlas.width,
            height: painter.lineAtlas.height,
            format: 'r8unorm',
            data: painter.lineAtlas.data,
            sampler
        }));
        resources = {texture, sampler};
        lineAtlasCaches.set(backend, resources);
        painter.lineAtlas.dirty = false;
    } else if (painter.lineAtlas.dirty) {
        resources.texture.writeData(painter.lineAtlas.data);
        painter.lineAtlas.dirty = false;
    }
    return resources;
}

function getColorData(color: Color): [number, number, number, number] {
    return [color.r, color.g, color.b, color.a];
}

/** Draws planar solid and constant-dash line layers using existing line bucket geometry. */
export function drawLumaLine(painter: Painter, tileManager: TileManager, layer: LineStyleLayer, coordinates: OverscaledTileID[], renderOptions: RenderOptions): void {
    if (painter.renderPass !== 'translucent') return;
    const backend = painter.rendererBackend as LumaRendererBackend;
    const packing = backend.device.type === 'webgpu' ? 'wgsl-uniform' : 'std140';
    if ((renderOptions.isRenderingGlobe && !painter.rendererBackend.supportsGlobe()) ||
        (renderOptions.isRenderingToTexture && !painter.rendererBackend.supportsRenderToTexture())) {
        backend.warnUnsupported(layer.id, 'line outside planar rendering');
        return;
    }
    if (layer.paint.get('line-pattern').constantOr(null) || layer.paint.get('line-gradient')) {
        backend.warnUnsupported(layer.id, 'patterned or gradient line');
        return;
    }
    const opacity = layer.paint.get('line-opacity');
    const width = layer.paint.get('line-width');
    const layerOpacity = layer.paint.get('line-layer-opacity');
    if (opacity.constantOr(1) === 0 || width.constantOr(1) === 0 || layerOpacity === 0) return;

    const dashProperty = layer.paint.get('line-dasharray');
    const dashValue = dashProperty.constantOr(null);
    const hasDash = Boolean(dashProperty.constantOr(1 as any));
    if (hasDash && !dashValue) backend.warnUnsupported(layer.id, 'data-driven line dasharray; rendering as solid');
    const dashed = Boolean(dashValue);
    const crossfade = layer.getCrossfadeParameters();
    const round = layer.layout.get('line-cap').constantOr(null) === 'round';
    const dashFrom = dashed ? painter.lineAtlas.getDash(dashValue.from, round) : null;
    const dashTo = dashed ? painter.lineAtlas.getDash(dashValue.to, round) : null;
    const atlas = dashed ? getLineAtlasResources(backend, painter) : null;
    const color = layer.paint.get('line-color').constantOr(Color.transparent);
    const constantWidth = width.constantOr(1);
    const floorwidth = (layer.paint as any).get('line-floorwidth').constantOr(constantWidth);
    const layerData = LINE_LAYER_UNIFORM_BLOCK.pack({
        u_color: getColorData(color),
        u_style0: [
            layer.paint.get('line-blur').constantOr(0),
            opacity.constantOr(1),
            layer.paint.get('line-gap-width').constantOr(0),
            constantWidth
        ],
        u_style1: [layer.paint.get('line-offset').constantOr(0), floorwidth, layerOpacity, 0],
        u_dash_from: dashed ? [0, dashFrom.y, dashFrom.height, dashFrom.width] : [0, 0, 0, 0],
        u_dash_to: dashed ? [0, dashTo.y, dashTo.height, dashTo.width] : [0, 0, 0, 0]
    }, packing);
    const layerUniforms = backend.writeUniforms(layerData);

    for (const coordinate of coordinates) {
        const tile = tileManager.getTile(coordinate);
        const bucket = tile.getBucket(layer) as LineBucket;
        if (!bucket?.layoutVertexBuffer?.lumaBuffer || !bucket.indexBuffer?.lumaBuffer) continue;
        const configuration = bucket.programConfigurations.get(layer.id);
        const attributes = configuration.getPaintAttributes({zoom: painter.transform.zoom})
            .filter((attribute) => LINE_PROPERTIES.includes(attribute.property as typeof LINE_PROPERTIES[number]));
        const {pipeline, shaderLayout} = getPipeline(backend, attributes, dashed);
        const dashUniformValues = dashed ?
            lineSDFUniformValues(painter, tile, layer, painter.transform.getPixelScale(), crossfade) : null;
        const uniformValues = dashUniformValues || lineUniformValues(painter, tile, layer, painter.transform.getPixelScale());
        const projectionData = painter.transform.getProjectionData({overscaledTileID: coordinate, applyGlobeMatrix: false, applyTerrainMatrix: false});
        const factors0 = [0, 0, 0, 0];
        const factors1 = [0, 0, 0, 0];
        for (const attribute of attributes) {
            const propertyIndex = LINE_PROPERTIES.indexOf(attribute.property as typeof LINE_PROPERTIES[number]);
            if (propertyIndex >= 0) (propertyIndex < 4 ? factors0 : factors1)[propertyIndex % 4] = attribute.interpolationFactor;
        }
        const tileData = LINE_TILE_UNIFORM_BLOCK.pack({
            u_matrix: projectionData.mainMatrix,
            u_translation_ratio: [
                ...(uniformValues.u_translation as [number, number]),
                uniformValues.u_ratio as number,
                uniformValues.u_device_pixel_ratio as number
            ],
            u_units_to_pixels: [
                ...(uniformValues.u_units_to_pixels as [number, number]),
                dashUniformValues?.u_tileratio as number || 0,
                dashUniformValues?.u_mix as number || 0
            ],
            u_dash_scale: [
                dashUniformValues?.u_crossfade_from as number || 0,
                dashUniformValues?.u_crossfade_to as number || 0,
                painter.lineAtlas.width,
                painter.lineAtlas.height
            ],
            u_factors0: factors0,
            u_factors1: factors1,
            ...getTileClippingUniformValues(coordinate, coordinates)
        }, packing);
        const tileUniforms = backend.writeUniforms(tileData);
        const vertexBuffers = [bucket.layoutVertexBuffer, ...attributes.map((attribute) => attribute.vertexBuffer)];
        for (const segment of bucket.segments.get()) {
            const vertexArray = getVertexArray(backend.device, `${pipeline.id}-${segment.vertexOffset}`, shaderLayout, vertexBuffers, bucket.indexBuffer, segment.vertexOffset);
            const depth = 1 - ((1 + painter.currentLayer) * painter.numSublayers) * painter.depthEpsilon;
            backend.getRenderPass().setParameters({viewport: [0, 0, painter.width, painter.height, depth, depth]});
            drawIndexed(pipeline, backend.getRenderPass(), vertexArray, segment, {
                Tile: tileUniforms,
                Layer: layerUniforms,
                ...(atlas ? {DashSampler: atlas.sampler, DashTexture: atlas.texture} : {})
            });
        }
    }
}
