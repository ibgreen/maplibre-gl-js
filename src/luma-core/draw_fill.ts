import {Color} from '@maplibre/maplibre-gl-style-spec';

import {translatePosition} from '../util/util.ts';
import {createBufferLayout, drawIndexed, getVertexArray} from './luma_resources.ts';
import type {LumaRendererBackend} from './luma_renderer_backend.ts';
import {
    getTileClippingUniformValues,
    TILE_CLIPPING_GLSL,
    TILE_CLIPPING_WGSL,
    tileClippingUniformTypes
} from './tile_clipping.ts';
import {defineUniformBlock, type UniformPacking} from './uniform_abi.ts';

import type {AttributeShaderType, BufferLayout, RenderPipeline, ShaderLayout} from '@luma.gl/core';
import type {FillBucket} from '../data/bucket/fill_bucket.ts';
import type {PaintAttribute} from '../data/program_configuration.ts';
import type {Painter, RenderOptions} from '../render/painter.ts';
import type {FillStyleLayer} from '../style/style_layer/fill_style_layer.ts';
import type {TileManager} from '../tile/tile_manager.ts';
import type {OverscaledTileID} from '../tile/tile_id.ts';

const FILL_PROPERTIES = ['fill-color', 'fill-opacity', 'fill-outline-color'] as const;

const ATTRIBUTE_LOCATIONS: Record<string, number> = {
    'fill-color': 1,
    'fill-opacity': 2,
    'fill-outline-color': 3
};

const SHADER_NAMES: Record<string, string> = {
    'fill-color': 'color',
    'fill-opacity': 'opacity',
    'fill-outline-color': 'outline_color'
};

const FILL_TILE_UNIFORM_BLOCK = defineUniformBlock('tile', {
    u_matrix: 'mat4x4<f32>',
    u_translate: 'vec2<f32>',
    u_world: 'vec2<f32>',
    u_factors: 'vec4<f32>',
    ...tileClippingUniformTypes
} as const);

const FILL_LAYER_UNIFORM_BLOCK = defineUniformBlock('layer', {
    u_color: 'vec4<f32>',
    u_outline_color: 'vec4<f32>',
    u_values: 'vec4<f32>'
} as const);

type FillPipeline = {pipeline: RenderPipeline; shaderLayout: ShaderLayout};

const pipelineCaches = new WeakMap<LumaRendererBackend, globalThis.Map<string, FillPipeline>>();

function getAttributeType(attribute: PaintAttribute): AttributeShaderType {
    if (attribute.valueType === 'color') return attribute.kind === 'composite' ? 'vec4<f32>' : 'vec2<f32>';
    return attribute.kind === 'composite' ? 'vec2<f32>' : 'f32';
}

function getGLSLAttributeType(attribute: PaintAttribute): string {
    if (attribute.valueType === 'color') return attribute.kind === 'composite' ? 'vec4' : 'vec2';
    return attribute.kind === 'composite' ? 'vec2' : 'float';
}

function createShaderLayout(attributes: PaintAttribute[], packing: UniformPacking): ShaderLayout {
    return {
        attributes: [
            {name: 'a_pos', location: 0, type: 'vec2<i32>'},
            ...attributes.map((attribute) => ({
                name: attribute.name,
                location: ATTRIBUTE_LOCATIONS[attribute.property],
                type: getAttributeType(attribute)
            }))
        ],
        bindings: [
            FILL_TILE_UNIFORM_BLOCK.getBinding(packing),
            FILL_LAYER_UNIFORM_BLOCK.getBinding(packing)
        ]
    };
}

function createEvaluation(attribute: PaintAttribute, language: 'glsl' | 'wgsl'): string {
    const shaderName = SHADER_NAMES[attribute.property];
    const propertyIndex = FILL_PROPERTIES.indexOf(attribute.property as typeof FILL_PROPERTIES[number]);
    const factor = `factors.${'xyzw'[propertyIndex]}`;
    if (language === 'glsl') {
        if (attribute.valueType === 'color') {
            return attribute.kind === 'composite' ?
                `${shaderName} = mix(decodeColor(${attribute.name}.xy), decodeColor(${attribute.name}.zw), u_${factor});` :
                `${shaderName} = decodeColor(${attribute.name});`;
        }
        return attribute.kind === 'composite' ?
            `${shaderName} = mix(${attribute.name}.x, ${attribute.name}.y, u_${factor});` :
            `${shaderName} = ${attribute.name};`;
    }
    if (attribute.valueType === 'color') {
        return attribute.kind === 'composite' ?
            `${shaderName} = mix(decodeColor(input.${attribute.name}.xy), decodeColor(input.${attribute.name}.zw), tile.u_${factor});` :
            `${shaderName} = decodeColor(input.${attribute.name});`;
    }
    return attribute.kind === 'composite' ?
        `${shaderName} = mix(input.${attribute.name}.x, input.${attribute.name}.y, tile.u_${factor});` :
        `${shaderName} = input.${attribute.name};`;
}

function createGLSL(attributes: PaintAttribute[], outline: boolean): {vertex: string; fragment: string} {
    const declarations = attributes.map((attribute) =>
        `layout(location = ${ATTRIBUTE_LOCATIONS[attribute.property]}) in ${getGLSLAttributeType(attribute)} ${attribute.name};`).join('\n');
    const evaluations = attributes.map((attribute) => createEvaluation(attribute, 'glsl')).join('\n    ');
    return {
        vertex: `#version 300 es
precision highp float;
${FILL_TILE_UNIFORM_BLOCK.glslDeclaration}
${FILL_LAYER_UNIFORM_BLOCK.glslDeclaration}
layout(location = 0) in ivec2 a_pos;
${declarations}
out vec4 v_color;
out vec2 v_tile_position;
${outline ? 'out vec2 v_screen_position;' : ''}
vec2 unpackFloat(float packedValue) {
    float highValue = floor(packedValue / 256.0);
    return vec2(highValue, packedValue - highValue * 256.0);
}
vec4 decodeColor(vec2 encodedColor) { return vec4(unpackFloat(encodedColor.x), unpackFloat(encodedColor.y)) / 255.0; }
void main() {
    vec4 color = u_color; vec4 outline_color = u_outline_color; float opacity = u_values.x;
    ${evaluations}
    vec2 tile_position = vec2(a_pos) + u_translate;
    gl_Position = u_matrix * vec4(tile_position, 0.0, 1.0);
    v_color = ${outline ? 'outline_color' : 'color'} * opacity * u_values.y;
    v_tile_position = tile_position;
    ${outline ? 'v_screen_position = (gl_Position.xy / gl_Position.w + 1.0) * 0.5 * u_world;' : ''}
}
`,
        fragment: `#version 300 es
precision highp float;
${FILL_TILE_UNIFORM_BLOCK.glslDeclaration}
in vec4 v_color;
in vec2 v_tile_position;
${outline ? 'in vec2 v_screen_position;' : ''}
out vec4 fragColor;
${TILE_CLIPPING_GLSL}
void main() {
    if (isTilePositionClipped(v_tile_position)) discard;
    ${outline ? 'float alpha = 1.0 - smoothstep(0.0, 1.0, length(v_screen_position - gl_FragCoord.xy));\n    fragColor = v_color * alpha;' : 'fragColor = v_color;'}
}
`
    };
}

function createWGSL(attributes: PaintAttribute[], outline: boolean): string {
    const attributeFields = attributes.map((attribute) =>
        `@location(${ATTRIBUTE_LOCATIONS[attribute.property]}) ${attribute.name}: ${getAttributeType(attribute)}`).join(',\n    ');
    const evaluations = attributes.map((attribute) => createEvaluation(attribute, 'wgsl')).join('\n    ');
    return `
${FILL_TILE_UNIFORM_BLOCK.wgslDeclaration}
${FILL_LAYER_UNIFORM_BLOCK.wgslDeclaration}
struct VertexInput {
    @location(0) a_pos: vec2<i32>${attributeFields ? `,\n    ${attributeFields}` : ''}
};
struct VertexOutput {
    @builtin(position) position: vec4<f32>,
    @location(0) color: vec4<f32>,
    @location(1) tilePosition: vec2<f32>,
    @location(2) screenPosition: vec2<f32>
};
fn unpackFloat(packedValue: f32) -> vec2<f32> {
    let highValue = floor(packedValue / 256.0);
    return vec2<f32>(highValue, packedValue - highValue * 256.0);
}
fn decodeColor(encodedColor: vec2<f32>) -> vec4<f32> { return vec4<f32>(unpackFloat(encodedColor.x), unpackFloat(encodedColor.y)) / 255.0; }
@vertex fn vertexMain(input: VertexInput) -> VertexOutput {
    var output: VertexOutput;
    var color = layer.u_color; var outline_color = layer.u_outline_color; var opacity = layer.u_values.x;
    ${evaluations}
    let tilePosition = vec2<f32>(input.a_pos) + tile.u_translate;
    var position = tile.u_matrix * vec4<f32>(tilePosition, 0.0, 1.0);
    output.screenPosition = vec2<f32>(
        (position.x / position.w + 1.0) * 0.5 * tile.u_world.x,
        (1.0 - position.y / position.w) * 0.5 * tile.u_world.y);
    position.z = (position.z + position.w) * 0.5;
    output.position = position;
    output.color = ${outline ? 'outline_color' : 'color'} * opacity * layer.u_values.y;
    output.tilePosition = tilePosition;
    return output;
}
${TILE_CLIPPING_WGSL}
@fragment fn fragmentMain(input: VertexOutput) -> @location(0) vec4<f32> {
    if (isTilePositionClipped(input.tilePosition)) { discard; }
    ${outline ? 'let alpha = 1.0 - smoothstep(0.0, 1.0, length(input.screenPosition - input.position.xy));\n    return input.color * alpha;' : 'return input.color;'}
}
`;
}

function getPipeline(backend: LumaRendererBackend, attributes: PaintAttribute[], outline: boolean, opaque: boolean): FillPipeline {
    let cache = pipelineCaches.get(backend);
    if (!cache) {
        cache = new globalThis.Map();
        pipelineCaches.set(backend, cache);
    }
    const key = `${outline ? 'outline' : 'fill'}-${opaque ? 'opaque' : 'translucent'}:${attributes.map((attribute) => `${attribute.property}:${attribute.kind}`).join(',')}`;
    const cached = cache.get(key);
    if (cached) return cached;

    const device = backend.device;
    const packing = device.type === 'webgpu' ? 'wgsl-uniform' : 'std140';
    const shaderLayout = createShaderLayout(attributes, packing);
    let vertexShader;
    let fragmentShader;
    if (device.type === 'webgpu') {
        const shader = backend.registerResource(device.createShader({source: createWGSL(attributes, outline)}));
        vertexShader = shader;
        fragmentShader = shader;
    } else {
        const source = createGLSL(attributes, outline);
        vertexShader = backend.registerResource(device.createShader({language: 'glsl', stage: 'vertex', source: source.vertex}));
        fragmentShader = backend.registerResource(device.createShader({language: 'glsl', stage: 'fragment', source: source.fragment}));
    }
    const bufferLayout: BufferLayout[] = [
        {name: 'buffer0', byteStride: 4, attributes: [{attribute: 'a_pos', format: 'sint16x2', byteOffset: 0}]},
        ...attributes.map((attribute, index) => createBufferLayout(`buffer${index + 1}`, attribute.vertexBuffer, 0))
    ];
    const pipeline = backend.registerResource(device.createRenderPipeline({
        id: `maplibre-fill-${key}`,
        vs: vertexShader,
        fs: fragmentShader,
        vertexEntryPoint: 'vertexMain',
        fragmentEntryPoint: 'fragmentMain',
        shaderLayout,
        bufferLayout,
        topology: outline ? 'line-list' : 'triangle-list',
        colorAttachmentFormats: [device.preferredColorFormat],
        depthStencilAttachmentFormat: 'depth24plus',
        parameters: {
            cullMode: outline ? 'none' : 'back',
            frontFace: 'ccw',
            depthWriteEnabled: opaque,
            depthCompare: 'less-equal',
            blend: !opaque,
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

function getColorData(color: Color): [number, number, number, number] {
    return [color.r, color.g, color.b, color.a];
}

function drawFillPart(
    painter: Painter,
    tileManager: TileManager,
    layer: FillStyleLayer,
    coordinates: OverscaledTileID[],
    attributesByBucket: WeakMap<FillBucket, PaintAttribute[]>,
    outline: boolean,
    opaque: boolean
): void {
    const backend = painter.rendererBackend as LumaRendererBackend;
    const packing = backend.device.type === 'webgpu' ? 'wgsl-uniform' : 'std140';
    const fillColor = layer.paint.get('fill-color').constantOr(Color.transparent);
    const outlineColor = layer.paint.get('fill-outline-color').constantOr(null) || fillColor;
    const layerData = FILL_LAYER_UNIFORM_BLOCK.pack({
        u_color: getColorData(fillColor),
        u_outline_color: getColorData(outlineColor),
        u_values: [
            layer.paint.get('fill-opacity').constantOr(1),
            layer.paint.get('fill-layer-opacity'),
            0,
            0
        ]
    }, packing);
    const layerUniforms = backend.writeUniforms(layerData);

    for (const coordinate of coordinates) {
        const tile = tileManager.getTile(coordinate);
        const bucket = tile.getBucket(layer) as FillBucket;
        const indexBuffer = outline ? bucket?.indexBuffer2 : bucket?.indexBuffer;
        const segments = outline ? bucket?.segments2 : bucket?.segments;
        if (!bucket?.layoutVertexBuffer?.lumaBuffer || !indexBuffer?.lumaBuffer || !segments) continue;
        let attributes = attributesByBucket.get(bucket);
        if (!attributes) {
            attributes = bucket.programConfigurations.get(layer.id).getPaintAttributes({zoom: painter.transform.zoom})
                .filter((attribute) => FILL_PROPERTIES.includes(attribute.property as typeof FILL_PROPERTIES[number]));
            attributesByBucket.set(bucket, attributes);
        }
        const {pipeline, shaderLayout} = getPipeline(backend, attributes, outline, opaque);
        const translation = translatePosition(painter.transform, tile, layer.paint.get('fill-translate'), layer.paint.get('fill-translate-anchor'));
        const projectionData = painter.transform.getProjectionData({overscaledTileID: coordinate, applyGlobeMatrix: false, applyTerrainMatrix: false});
        const factors: [number, number, number, number] = [0, 0, 0, 0];
        for (const attribute of attributes) {
            const propertyIndex = FILL_PROPERTIES.indexOf(attribute.property as typeof FILL_PROPERTIES[number]);
            if (propertyIndex >= 0) factors[propertyIndex] = attribute.interpolationFactor;
        }
        const tileData = FILL_TILE_UNIFORM_BLOCK.pack({
            u_matrix: projectionData.mainMatrix,
            u_translate: translation,
            u_world: [painter.width, painter.height],
            u_factors: factors,
            ...getTileClippingUniformValues(coordinate, coordinates)
        }, packing);
        const tileUniforms = backend.writeUniforms(tileData);
        const vertexBuffers = [bucket.layoutVertexBuffer, ...attributes.map((attribute) => attribute.vertexBuffer)];
        for (const segment of segments.get()) {
            const vertexArray = getVertexArray(backend.device, `${pipeline.id}-${segment.vertexOffset}`, shaderLayout, vertexBuffers, indexBuffer, segment.vertexOffset);
            // An implicit outline uses a farther depth so the solid fill hides its
            // inner half. An explicit outline intentionally overlays the fill.
            const sublayer = outline ? (layer.getPaintProperty('fill-outline-color') ? 2 : 0) : 1;
            const depth = 1 - ((1 + painter.currentLayer) * painter.numSublayers + sublayer) * painter.depthEpsilon;
            backend.getRenderPass().setParameters({viewport: [0, 0, painter.width, painter.height, depth, depth]});
            drawIndexed(pipeline, backend.getRenderPass(), vertexArray, segment, {Tile: tileUniforms, Layer: layerUniforms}, outline ? 2 : 3);
        }
    }
}

/** Draws planar solid fill layers using existing fill bucket geometry. */
export function drawLumaFill(painter: Painter, tileManager: TileManager, layer: FillStyleLayer, coordinates: OverscaledTileID[], renderOptions: RenderOptions): void {
    const backend = painter.rendererBackend as LumaRendererBackend;
    if ((renderOptions.isRenderingGlobe && !painter.rendererBackend.supportsGlobe()) ||
        (renderOptions.isRenderingToTexture && !painter.rendererBackend.supportsRenderToTexture())) {
        backend.warnUnsupported(layer.id, 'fill outside planar rendering');
        return;
    }
    if (layer.paint.get('fill-pattern').constantOr(null)) {
        backend.warnUnsupported(layer.id, 'patterned fill');
        return;
    }
    const opacity = layer.paint.get('fill-opacity');
    const layerOpacity = layer.paint.get('fill-layer-opacity');
    if (opacity.constantOr(1) === 0 || layerOpacity === 0) return;

    const color = layer.paint.get('fill-color');
    const opaque = painter.opaquePassEnabledForLayer() && color.constantOr(Color.transparent).a === 1 &&
        opacity.constantOr(0) === 1 && layerOpacity === 1;
    const attributesByBucket = new WeakMap<FillBucket, PaintAttribute[]>();
    if (painter.renderPass === (opaque ? 'opaque' : 'translucent')) {
        drawFillPart(painter, tileManager, layer, coordinates, attributesByBucket, false, opaque);
    }
    if (painter.renderPass === 'translucent' && layer.paint.get('fill-antialias')) {
        drawFillPart(painter, tileManager, layer, coordinates, attributesByBucket, true, false);
    }
}
