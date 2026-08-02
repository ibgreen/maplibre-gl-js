import {Color} from '@maplibre/maplibre-gl-style-spec';

import {premultiplyAlpha} from '../util/image.ts';
import {translatePosition} from '../util/util.ts';
import {evaluateSizeForZoom} from '../symbol/symbol_size.ts';
import {createBufferLayout, drawIndexed, getVertexArray} from './luma_resources.ts';
import type {LumaRendererBackend} from './luma_renderer_backend.ts';
import {defineUniformBlock, type UniformPacking} from '../render/uniform_abi.ts';

import type {AttributeShaderType, RenderPipeline, Sampler, ShaderLayout, Texture} from '@luma.gl/core';
import type {PaintAttribute} from '../data/program_configuration.ts';
import type {SymbolBucket, SymbolBuffers} from '../data/bucket/symbol_bucket.ts';
import type {Painter, RenderOptions} from '../render/painter.ts';
import type {SymbolStyleLayer} from '../style/style_layer/symbol_style_layer.ts';
import type {Tile} from '../tile/tile.ts';
import type {TileManager} from '../tile/tile_manager.ts';
import type {OverscaledTileID} from '../tile/tile_id.ts';
import type {CrossTileID, VariableOffset} from '../symbol/placement.ts';
import type {VertexBuffer} from '../webgl/vertex_buffer.ts';

const TEXT_PROPERTIES = ['text-color', 'text-opacity', 'text-halo-color', 'text-halo-width', 'text-halo-blur'] as const;
const ICON_PROPERTIES = ['icon-color', 'icon-opacity', 'icon-halo-color', 'icon-halo-width', 'icon-halo-blur'] as const;

const ATTRIBUTE_LOCATIONS: Record<string, number> = {
    'text-color': 5,
    'text-opacity': 6,
    'text-halo-color': 7,
    'text-halo-width': 8,
    'text-halo-blur': 9,
    'icon-color': 5,
    'icon-opacity': 6,
    'icon-halo-color': 7,
    'icon-halo-width': 8,
    'icon-halo-blur': 9
};

const SHADER_NAMES: Record<string, string> = {
    'text-color': 'fill_color',
    'text-opacity': 'opacity',
    'text-halo-color': 'halo_color',
    'text-halo-width': 'halo_width',
    'text-halo-blur': 'halo_blur',
    'icon-color': 'fill_color',
    'icon-opacity': 'opacity',
    'icon-halo-color': 'halo_color',
    'icon-halo-width': 'halo_width',
    'icon-halo-blur': 'halo_blur'
};

const SYMBOL_TILE_UNIFORM_BLOCK = defineUniformBlock('tile', {
    u_matrix: 'mat4x4<f32>',
    u_viewport: 'vec4<f32>',
    u_translation_texsize: 'vec4<f32>',
    u_size: 'vec4<f32>',
    u_factors0: 'vec4<f32>',
    u_factors1: 'vec4<f32>'
} as const);

const SYMBOL_LAYER_UNIFORM_BLOCK = defineUniformBlock('layer', {
    u_fill_color: 'vec4<f32>',
    u_halo_color: 'vec4<f32>',
    u_style: 'vec4<f32>'
} as const);

type SymbolPipeline = {pipeline: RenderPipeline; shaderLayout: ShaderLayout};
type SymbolAtlasResources = {
    glyphTexture?: Texture;
    imageTexture?: Texture;
    destroyed: boolean;
    destroy(): void;
};

const pipelineCaches = new WeakMap<LumaRendererBackend, globalThis.Map<string, SymbolPipeline>>();
const atlasCaches = new WeakMap<Tile, SymbolAtlasResources>();
const samplerCaches = new WeakMap<LumaRendererBackend, Sampler>();

function getAttributeType(attribute: PaintAttribute): AttributeShaderType {
    if (attribute.valueType === 'color') return attribute.kind === 'composite' ? 'vec4<f32>' : 'vec2<f32>';
    return attribute.kind === 'composite' ? 'vec2<f32>' : 'f32';
}

function getGLSLAttributeType(attribute: PaintAttribute): string {
    if (attribute.valueType === 'color') return attribute.kind === 'composite' ? 'vec4' : 'vec2';
    return attribute.kind === 'composite' ? 'vec2' : 'float';
}

function getProperties(isText: boolean): readonly string[] {
    return isText ? TEXT_PROPERTIES : ICON_PROPERTIES;
}

function createShaderLayout(attributes: PaintAttribute[], webGPU: boolean, packing: UniformPacking): ShaderLayout {
    return {
        attributes: [
            {name: 'a_pos_offset', location: 0, type: webGPU ? 'vec4<i32>' : 'vec4<f32>'},
            {name: 'a_data', location: 1, type: webGPU ? 'vec4<u32>' : 'vec4<f32>'},
            {name: 'a_pixeloffset', location: 2, type: webGPU ? 'vec4<i32>' : 'vec4<f32>'},
            {name: 'a_projected_pos', location: 3, type: 'vec3<f32>'},
            {name: 'a_fade_opacity', location: 4, type: webGPU ? 'u32' : 'f32'},
            ...attributes.map((attribute) => ({
                name: attribute.name,
                location: ATTRIBUTE_LOCATIONS[attribute.property],
                type: getAttributeType(attribute)
            }))
        ],
        bindings: [
            SYMBOL_TILE_UNIFORM_BLOCK.getBinding(packing),
            SYMBOL_LAYER_UNIFORM_BLOCK.getBinding(packing),
            {name: 'AtlasSampler', type: 'sampler', group: 0, location: 4},
            {name: 'AtlasTexture', type: 'texture', group: 0, location: 5}
        ]
    };
}

function createEvaluation(attribute: PaintAttribute, properties: readonly string[], language: 'glsl' | 'wgsl'): string {
    const shaderName = SHADER_NAMES[attribute.property];
    const propertyIndex = properties.indexOf(attribute.property);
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

function createGLSL(attributes: PaintAttribute[], isText: boolean, sdf: boolean): {vertex: string; fragment: string} {
    const properties = getProperties(isText);
    const declarations = attributes.map((attribute) =>
        `layout(location = ${ATTRIBUTE_LOCATIONS[attribute.property]}) in ${getGLSLAttributeType(attribute)} ${attribute.name};`).join('\n');
    const evaluations = attributes.map((attribute) => createEvaluation(attribute, properties, 'glsl')).join('\n    ');
    return {
        vertex: `#version 300 es
precision highp float;
${SYMBOL_TILE_UNIFORM_BLOCK.glslDeclaration}
${SYMBOL_LAYER_UNIFORM_BLOCK.glslDeclaration}
layout(location = 0) in vec4 a_pos_offset;
layout(location = 1) in vec4 a_data;
layout(location = 2) in vec4 a_pixeloffset;
layout(location = 3) in vec3 a_projected_pos;
layout(location = 4) in float a_fade_opacity;
${declarations}
out vec2 v_tex;
out vec4 v_fill_color;
out vec4 v_halo_color;
flat out vec4 v_style;
flat out float v_pixel_ratio;
vec2 unpackFloat(float packedValue) {
    float highValue = floor(packedValue / 256.0);
    return vec2(highValue, packedValue - highValue * 256.0);
}
vec4 decodeColor(vec2 encodedColor) { return vec4(unpackFloat(encodedColor.x), unpackFloat(encodedColor.y)) / 255.0; }
void main() {
    vec4 fill_color = u_fill_color; vec4 halo_color = u_halo_color;
    float opacity = u_style.x; float halo_width = u_style.y; float halo_blur = u_style.z;
    ${evaluations}
    float size = u_size.y;
    float packedSize = floor(a_data.z * 0.5);
    if (u_size.z < 0.5 && u_size.w < 0.5) size = mix(packedSize, a_data.w, u_size.x) / 128.0;
    else if (u_size.z > 0.5 && u_size.w < 0.5) size = packedSize / 128.0;
    vec2 anchor = a_projected_pos.xy + u_translation_texsize.xy;
    vec4 position = u_matrix * vec4(anchor, 0.0, 1.0);
    float perspectiveRatio = clamp(0.5 + 0.5 * u_viewport.z / max(position.w, 0.000001), 0.0, 4.0);
    size *= perspectiveRatio;
    float fontScale = ${isText ? 'size / 24.0' : 'size'};
    vec2 minimumFontScale = a_pixeloffset.zw / 256.0;
    vec2 pixelOffset = a_pixeloffset.xy / 16.0;
    vec2 offset = a_pos_offset.zw / 32.0 * max(minimumFontScale, vec2(fontScale)) + pixelOffset;
    float angle = -a_projected_pos.z;
    float angleSin = sin(angle); float angleCos = cos(angle);
    vec2 rotated = vec2(offset.x * angleCos - offset.y * angleSin, offset.x * angleSin + offset.y * angleCos);
    position.xy += rotated * u_viewport.xy * position.w;
    float currentOpacity = floor(a_fade_opacity / 2.0) / 127.0;
    float targetOpacity = mod(a_fade_opacity, 2.0);
    float fade = clamp(currentOpacity + (targetOpacity > 0.5 ? u_viewport.w : -u_viewport.w), 0.0, 1.0);
    float totalOpacity = opacity * fade;
    if (totalOpacity < 0.01) position = vec4(-2.0, -2.0, -2.0, 1.0);
    gl_Position = position;
    v_tex = a_data.xy / u_translation_texsize.zw;
    v_fill_color = fill_color;
    v_halo_color = halo_color;
    v_style = vec4(totalOpacity, halo_width, halo_blur, max(fontScale, 0.000001));
    v_pixel_ratio = u_style.w;
}
`,
        fragment: `#version 300 es
precision highp float;
uniform sampler2D AtlasTexture;
in vec2 v_tex;
in vec4 v_fill_color;
in vec4 v_halo_color;
flat in vec4 v_style;
flat in float v_pixel_ratio;
out vec4 fragColor;
void main() {
    ${sdf ? `
    float edgeGamma = 0.105 / v_pixel_ratio;
    float gamma = edgeGamma / v_style.w;
    float innerEdge = 0.75;
    float distance = texture(AtlasTexture, v_tex)${isText ? '.r' : '.a'};
    float fillAlpha = smoothstep(innerEdge - gamma, innerEdge + gamma, distance);
    float haloGamma = (v_style.z * 1.19 / 8.0 + edgeGamma) / v_style.w;
    float haloEdge = (6.0 - v_style.y / v_style.w) / 8.0;
    float haloAlpha = min(smoothstep(haloEdge - haloGamma, haloEdge + haloGamma, distance), 1.0 - smoothstep(innerEdge, innerEdge + haloGamma, distance));
    vec4 fill = v_style.x * fillAlpha * v_fill_color;
    vec4 halo = v_style.x * haloAlpha * v_halo_color;
    fragColor = fill + (1.0 - fill.a) * halo;
    ` : 'fragColor = texture(AtlasTexture, v_tex) * v_style.x;'}
}
`
    };
}

function createWGSL(attributes: PaintAttribute[], isText: boolean, sdf: boolean): string {
    const properties = getProperties(isText);
    const attributeFields = attributes.map((attribute) =>
        `@location(${ATTRIBUTE_LOCATIONS[attribute.property]}) ${attribute.name}: ${getAttributeType(attribute)}`).join(',\n    ');
    const evaluations = attributes.map((attribute) => createEvaluation(attribute, properties, 'wgsl')).join('\n    ');
    return `
${SYMBOL_TILE_UNIFORM_BLOCK.wgslDeclaration}
${SYMBOL_LAYER_UNIFORM_BLOCK.wgslDeclaration}
@group(0) @binding(4) var AtlasSampler: sampler;
@group(0) @binding(5) var AtlasTexture: texture_2d<f32>;
struct VertexInput {
    @location(0) a_pos_offset: vec4<i32>,
    @location(1) a_data: vec4<u32>,
    @location(2) a_pixeloffset: vec4<i32>,
    @location(3) a_projected_pos: vec3<f32>,
    @location(4) a_fade_opacity: u32${attributeFields ? `,\n    ${attributeFields}` : ''}
};
struct VertexOutput {
    @builtin(position) position: vec4<f32>, @location(0) textureCoordinate: vec2<f32>,
    @location(1) fillColor: vec4<f32>, @location(2) haloColor: vec4<f32>,
    @location(3) @interpolate(flat) style: vec4<f32>,
    @location(4) @interpolate(flat) pixelRatio: f32
};
fn unpackFloat(packedValue: f32) -> vec2<f32> {
    let highValue = floor(packedValue / 256.0);
    return vec2<f32>(highValue, packedValue - highValue * 256.0);
}
fn decodeColor(encodedColor: vec2<f32>) -> vec4<f32> { return vec4<f32>(unpackFloat(encodedColor.x), unpackFloat(encodedColor.y)) / 255.0; }
@vertex fn vertexMain(input: VertexInput) -> VertexOutput {
    var output: VertexOutput;
    var fill_color = layer.u_fill_color; var halo_color = layer.u_halo_color;
    var opacity = layer.u_style.x; var halo_width = layer.u_style.y; var halo_blur = layer.u_style.z;
    ${evaluations}
    let data = vec4<f32>(input.a_data);
    var size = tile.u_size.y;
    let packedSize = floor(data.z * 0.5);
    if (tile.u_size.z < 0.5 && tile.u_size.w < 0.5) { size = mix(packedSize, data.w, tile.u_size.x) / 128.0; }
    else if (tile.u_size.z > 0.5 && tile.u_size.w < 0.5) { size = packedSize / 128.0; }
    let anchor = input.a_projected_pos.xy + tile.u_translation_texsize.xy;
    var position = tile.u_matrix * vec4<f32>(anchor, 0.0, 1.0);
    let perspectiveRatio = clamp(0.5 + 0.5 * tile.u_viewport.z / max(position.w, 0.000001), 0.0, 4.0);
    size *= perspectiveRatio;
    let fontScale = ${isText ? 'size / 24.0' : 'size'};
    let minimumFontScale = vec2<f32>(input.a_pixeloffset.zw) / 256.0;
    let pixelOffset = vec2<f32>(input.a_pixeloffset.xy) / 16.0;
    let offset = vec2<f32>(input.a_pos_offset.zw) / 32.0 * max(minimumFontScale, vec2<f32>(fontScale)) + pixelOffset;
    let angle = -input.a_projected_pos.z;
    let angleSin = sin(angle); let angleCos = cos(angle);
    let rotated = vec2<f32>(offset.x * angleCos - offset.y * angleSin, offset.x * angleSin + offset.y * angleCos);
    position.x += rotated.x * tile.u_viewport.x * position.w;
    position.y += rotated.y * tile.u_viewport.y * position.w;
    let packedOpacity = f32(input.a_fade_opacity);
    let currentOpacity = floor(packedOpacity / 2.0) / 127.0;
    let targetOpacity = packedOpacity - 2.0 * floor(packedOpacity / 2.0);
    let fade = clamp(currentOpacity + select(-tile.u_viewport.w, tile.u_viewport.w, targetOpacity > 0.5), 0.0, 1.0);
    let totalOpacity = opacity * fade;
    if (totalOpacity < 0.01) { position = vec4<f32>(-2.0, -2.0, -2.0, 1.0); }
    position.z = (position.z + position.w) * 0.5;
    output.position = position;
    output.textureCoordinate = data.xy / tile.u_translation_texsize.zw;
    output.fillColor = fill_color;
    output.haloColor = halo_color;
    output.style = vec4<f32>(totalOpacity, halo_width, halo_blur, max(fontScale, 0.000001));
    output.pixelRatio = layer.u_style.w;
    return output;
}
@fragment fn fragmentMain(input: VertexOutput) -> @location(0) vec4<f32> {
    ${sdf ? `
    let edgeGamma = 0.105 / input.pixelRatio;
    let gamma = edgeGamma / input.style.w;
    let innerEdge = 0.75;
    let distance = textureSample(AtlasTexture, AtlasSampler, input.textureCoordinate)${isText ? '.r' : '.a'};
    let fillAlpha = smoothstep(innerEdge - gamma, innerEdge + gamma, distance);
    let haloGamma = (input.style.z * 1.19 / 8.0 + edgeGamma) / input.style.w;
    let haloEdge = (6.0 - input.style.y / input.style.w) / 8.0;
    let haloAlpha = min(smoothstep(haloEdge - haloGamma, haloEdge + haloGamma, distance), 1.0 - smoothstep(innerEdge, innerEdge + haloGamma, distance));
    let fill = input.style.x * fillAlpha * input.fillColor;
    let halo = input.style.x * haloAlpha * input.haloColor;
    return fill + (1.0 - fill.a) * halo;
    ` : 'return textureSample(AtlasTexture, AtlasSampler, input.textureCoordinate) * input.style.x;'}
}
`;
}

function getPipeline(
    backend: LumaRendererBackend,
    attributes: PaintAttribute[],
    isText: boolean,
    sdf: boolean,
    vertexBuffers: VertexBuffer[]
): SymbolPipeline {
    let cache = pipelineCaches.get(backend);
    if (!cache) {
        cache = new globalThis.Map();
        pipelineCaches.set(backend, cache);
    }
    const key = `${isText ? 'text' : 'icon'}-${sdf ? 'sdf' : 'bitmap'}:${attributes.map((attribute) => `${attribute.property}:${attribute.kind}`).join(',')}`;
    const cached = cache.get(key);
    if (cached) return cached;

    const device = backend.device;
    const packing = device.type === 'webgpu' ? 'wgsl-uniform' : 'std140';
    const shaderLayout = createShaderLayout(attributes, device.type === 'webgpu', packing);
    let vertexShader;
    let fragmentShader;
    if (device.type === 'webgpu') {
        const shader = backend.registerResource(device.createShader({source: createWGSL(attributes, isText, sdf)}));
        vertexShader = shader;
        fragmentShader = shader;
    } else {
        const source = createGLSL(attributes, isText, sdf);
        vertexShader = backend.registerResource(device.createShader({language: 'glsl', stage: 'vertex', source: source.vertex}));
        fragmentShader = backend.registerResource(device.createShader({language: 'glsl', stage: 'fragment', source: source.fragment}));
    }
    const pipeline = backend.registerResource(device.createRenderPipeline({
        id: `maplibre-symbol-${key}`,
        vs: vertexShader,
        fs: fragmentShader,
        vertexEntryPoint: 'vertexMain',
        fragmentEntryPoint: 'fragmentMain',
        shaderLayout,
        bufferLayout: vertexBuffers.map((buffer, index) => createBufferLayout(`buffer${index}`, buffer, 0)),
        topology: 'triangle-list',
        colorAttachmentFormats: [device.preferredColorFormat],
        depthStencilAttachmentFormat: 'depth24plus',
        parameters: {
            cullMode: 'back', frontFace: 'ccw', depthWriteEnabled: false, depthCompare: 'less-equal',
            blend: true, blendColorOperation: 'add', blendAlphaOperation: 'add',
            blendColorSrcFactor: 'one', blendColorDstFactor: 'one-minus-src-alpha',
            blendAlphaSrcFactor: 'one', blendAlphaDstFactor: 'one-minus-src-alpha'
        }
    }));
    const result = {pipeline, shaderLayout};
    cache.set(key, result);
    return result;
}

function getSampler(backend: LumaRendererBackend): Sampler {
    let sampler = samplerCaches.get(backend);
    if (!sampler) {
        sampler = backend.registerResource(backend.device.createSampler({
            addressModeU: 'clamp-to-edge', addressModeV: 'clamp-to-edge', minFilter: 'linear', magFilter: 'linear'
        }));
        samplerCaches.set(backend, sampler);
    }
    return sampler;
}

function getAtlasResources(backend: LumaRendererBackend, tile: Tile): SymbolAtlasResources {
    let resources = atlasCaches.get(tile);
    if (resources && !resources.destroyed) return resources;
    const sampler = getSampler(backend);
    resources = {
        destroyed: false,
        destroy() {
            this.glyphTexture?.destroy();
            this.imageTexture?.destroy();
            this.destroyed = true;
        }
    };
    if (tile.glyphAtlasImage?.width && tile.glyphAtlasImage.height) {
        resources.glyphTexture = backend.device.createTexture({
            width: tile.glyphAtlasImage.width,
            height: tile.glyphAtlasImage.height,
            format: 'r8unorm',
            data: tile.glyphAtlasImage.data,
            sampler
        });
    }
    if (tile.imageAtlas?.image?.width && tile.imageAtlas.image.height) {
        resources.imageTexture = backend.device.createTexture({
            width: tile.imageAtlas.image.width,
            height: tile.imageAtlas.image.height,
            format: 'rgba8unorm',
            data: premultiplyAlpha(tile.imageAtlas.image.data),
            sampler
        });
    }
    tile.registerBackendResource(resources);
    atlasCaches.set(tile, resources);
    return resources;
}

function getColorData(color: Color): [number, number, number, number] {
    return [color.r, color.g, color.b, color.a];
}

function drawSymbolBuffers(
    painter: Painter,
    layer: SymbolStyleLayer,
    coordinate: OverscaledTileID,
    tile: Tile,
    bucket: SymbolBucket,
    buffers: SymbolBuffers,
    isText: boolean
): void {
    if (!buffers?.segments.get().length || !buffers.hasVisibleVertices || !buffers.layoutVertexBuffer?.lumaBuffer ||
        !buffers.dynamicLayoutVertexBuffer?.lumaBuffer || !buffers.opacityVertexBuffer?.lumaBuffer || !buffers.indexBuffer?.lumaBuffer) return;
    const backend = painter.rendererBackend as LumaRendererBackend;
    const packing = backend.device.type === 'webgpu' ? 'wgsl-uniform' : 'std140';
    const atlasResources = getAtlasResources(backend, tile);
    const sdf = isText || bucket.sdfIcons;
    const atlasTexture = isText ? atlasResources.glyphTexture : atlasResources.imageTexture;
    if (!atlasTexture) return;

    const properties = getProperties(isText);
    const configuration = buffers.programConfigurations.get(layer.id);
    const attributes = configuration.getPaintAttributes({zoom: painter.transform.zoom})
        .filter((attribute) => properties.includes(attribute.property));
    const vertexBuffers = [
        buffers.layoutVertexBuffer,
        buffers.dynamicLayoutVertexBuffer,
        buffers.opacityVertexBuffer,
        ...attributes.map((attribute) => attribute.vertexBuffer)
    ];
    const {pipeline, shaderLayout} = getPipeline(backend, attributes, isText, sdf, vertexBuffers);

    const sizeData = isText ? bucket.textSizeData : bucket.iconSizeData;
    const size = evaluateSizeForZoom(sizeData, painter.transform.zoom);
    const translation = translatePosition(
        painter.transform,
        tile,
        layer.paint.get(isText ? 'text-translate' : 'icon-translate'),
        layer.paint.get(isText ? 'text-translate-anchor' : 'icon-translate-anchor')
    );
    const textureSize: [number, number] = isText ?
        [tile.glyphAtlasImage.width, tile.glyphAtlasImage.height] :
        [tile.imageAtlas.image.width, tile.imageAtlas.image.height];
    const projectionData = painter.transform.getProjectionData({overscaledTileID: coordinate, applyGlobeMatrix: false, applyTerrainMatrix: false});
    const factors0 = [0, 0, 0, 0];
    const factors1 = [0, 0, 0, 0];
    for (const attribute of attributes) {
        const propertyIndex = properties.indexOf(attribute.property);
        if (propertyIndex >= 0) (propertyIndex < 4 ? factors0 : factors1)[propertyIndex % 4] = attribute.interpolationFactor;
    }
    const tileData = SYMBOL_TILE_UNIFORM_BLOCK.pack({
        u_matrix: projectionData.mainMatrix,
        u_viewport: [
            2 / painter.width,
            -2 / painter.height,
            painter.transform.cameraToCenterDistance,
            painter.options.fadeDuration ? painter.symbolFadeChange : 1
        ],
        u_translation_texsize: [...translation, ...textureSize],
        u_size: [
            size.uSizeT,
            size.uSize,
            Number(sizeData.kind === 'constant' || sizeData.kind === 'source'),
            Number(sizeData.kind === 'constant' || sizeData.kind === 'camera')
        ],
        u_factors0: factors0,
        u_factors1: factors1
    }, packing);

    const prefix = isText ? 'text' : 'icon';
    const fillColor = (layer.paint as any).get(`${prefix}-color`).constantOr(Color.black);
    const haloColor = (layer.paint as any).get(`${prefix}-halo-color`).constantOr(Color.transparent);
    const layerData = SYMBOL_LAYER_UNIFORM_BLOCK.pack({
        u_fill_color: getColorData(fillColor),
        u_halo_color: getColorData(haloColor),
        u_style: [
            (layer.paint as any).get(`${prefix}-opacity`).constantOr(1),
            (layer.paint as any).get(`${prefix}-halo-width`).constantOr(0),
            (layer.paint as any).get(`${prefix}-halo-blur`).constantOr(0),
            painter.pixelRatio
        ]
    }, packing);

    const sampler = getSampler(backend);
    for (const segment of buffers.segments.get()) {
        const vertexArray = getVertexArray(backend.device, `${pipeline.id}-${segment.vertexOffset}`, shaderLayout, vertexBuffers, buffers.indexBuffer, segment.vertexOffset);
        const tileUniforms = backend.writeUniforms(tileData);
        const layerUniforms = backend.writeUniforms(layerData);
        const depth = 1 - ((1 + painter.currentLayer) * painter.numSublayers) * painter.depthEpsilon;
        backend.getRenderPass().setParameters({viewport: [0, 0, painter.width, painter.height, depth, depth]});
        drawIndexed(pipeline, backend.getRenderPass(), vertexArray, segment, {
            Tile: tileUniforms,
            Layer: layerUniforms,
            AtlasSampler: sampler,
            AtlasTexture: atlasTexture
        });
    }
}

/** Draws planar point-placed text and icon symbols using existing placement buffers. */
export function drawLumaSymbols(
    painter: Painter,
    tileManager: TileManager,
    layer: SymbolStyleLayer,
    coordinates: OverscaledTileID[],
    _variableOffsets: {[_ in CrossTileID]: VariableOffset},
    renderOptions: RenderOptions
): void {
    if (painter.renderPass !== 'translucent') return;
    const backend = painter.rendererBackend as LumaRendererBackend;
    if ((renderOptions.isRenderingGlobe && !painter.rendererBackend.supportsGlobe()) ||
        (renderOptions.isRenderingToTexture && !painter.rendererBackend.supportsRenderToTexture())) {
        backend.warnUnsupported(layer.id, 'symbol outside planar rendering');
        return;
    }
    if (layer.layout.get('symbol-placement') !== 'point') {
        backend.warnUnsupported(layer.id, 'line-placed symbol');
        return;
    }

    for (const coordinate of coordinates) {
        const tile = tileManager.getTile(coordinate);
        const bucket = tile.getBucket(layer) as SymbolBucket;
        if (!bucket) continue;
        if (layer.paint.get('icon-opacity').constantOr(1) !== 0) drawSymbolBuffers(painter, layer, coordinate, tile, bucket, bucket.icon, false);
        if (layer.paint.get('text-opacity').constantOr(1) !== 0) drawSymbolBuffers(painter, layer, coordinate, tile, bucket, bucket.text, true);
    }
}
