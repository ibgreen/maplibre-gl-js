import {Color} from '@maplibre/maplibre-gl-style-spec';

import {circleUniformValues} from '../webgl/program/circle_program.ts';
import {translatePosition} from '../util/util.ts';
import {createBufferLayout, drawIndexed, getVertexArray} from './luma_resources.ts';
import type {LumaRendererBackend} from './luma_renderer_backend.ts';

import type {AttributeShaderType, BufferLayout, RenderPipeline, ShaderLayout} from '@luma.gl/core';
import type {CircleBucket} from '../data/bucket/circle_bucket.ts';
import type {PaintAttribute} from '../data/program_configuration.ts';
import type {Segment} from '../data/segment.ts';
import type {Painter, RenderOptions} from '../render/painter.ts';
import type {CircleStyleLayer} from '../style/style_layer/circle_style_layer.ts';
import type {TileManager} from '../tile/tile_manager.ts';
import type {OverscaledTileID} from '../tile/tile_id.ts';

const CIRCLE_PROPERTIES = [
    'circle-color',
    'circle-radius',
    'circle-blur',
    'circle-opacity',
    'circle-stroke-color',
    'circle-stroke-width',
    'circle-stroke-opacity'
] as const;

const ATTRIBUTE_LOCATIONS: Record<string, number> = {
    'circle-color': 1,
    'circle-radius': 2,
    'circle-blur': 3,
    'circle-opacity': 4,
    'circle-stroke-color': 5,
    'circle-stroke-width': 6,
    'circle-stroke-opacity': 7
};

const SHADER_NAMES: Record<string, string> = {
    'circle-color': 'color',
    'circle-radius': 'radius',
    'circle-blur': 'blur',
    'circle-opacity': 'opacity',
    'circle-stroke-color': 'stroke_color',
    'circle-stroke-width': 'stroke_width',
    'circle-stroke-opacity': 'stroke_opacity'
};

type CirclePipeline = {pipeline: RenderPipeline; shaderLayout: ShaderLayout};
type CircleDrawState = {
    sortKey: number;
    segment: Segment;
    bucket: CircleBucket<CircleStyleLayer>;
    attributes: PaintAttribute[];
    matrix: ArrayLike<number>;
    drawableData: Float32Array;
    propsData: Float32Array;
};

const pipelineCaches = new WeakMap<LumaRendererBackend, globalThis.Map<string, CirclePipeline>>();

function getAttributeType(attribute: PaintAttribute): AttributeShaderType {
    if (attribute.valueType === 'color') return attribute.kind === 'composite' ? 'vec4<f32>' : 'vec2<f32>';
    return attribute.kind === 'composite' ? 'vec2<f32>' : 'f32';
}

function getGLSLAttributeType(attribute: PaintAttribute): string {
    if (attribute.valueType === 'color') return attribute.kind === 'composite' ? 'vec4' : 'vec2';
    return attribute.kind === 'composite' ? 'vec2' : 'float';
}

function createShaderLayout(attributes: PaintAttribute[]): ShaderLayout {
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
            {name: 'Drawable', type: 'uniform', group: 0, location: 0},
            {name: 'Props', type: 'uniform', group: 0, location: 1}
        ]
    };
}

function createEvaluation(attribute: PaintAttribute, language: 'glsl' | 'wgsl'): string {
    const name = SHADER_NAMES[attribute.property];
    const factor = `factors${Math.floor(CIRCLE_PROPERTIES.indexOf(attribute.property as typeof CIRCLE_PROPERTIES[number]) / 4)}.${'xyzw'[CIRCLE_PROPERTIES.indexOf(attribute.property as typeof CIRCLE_PROPERTIES[number]) % 4]}`;
    if (language === 'glsl') {
        if (attribute.valueType === 'color') {
            return attribute.kind === 'composite' ?
                `${name} = mix(decodeColor(a_${name}.xy), decodeColor(a_${name}.zw), u_${factor});` :
                `${name} = decodeColor(a_${name});`;
        }
        return attribute.kind === 'composite' ?
            `${name} = mix(a_${name}.x, a_${name}.y, u_${factor});` :
            `${name} = a_${name};`;
    }
    if (attribute.valueType === 'color') {
        return attribute.kind === 'composite' ?
            `${name} = mix(decodeColor(input.a_${name}.xy), decodeColor(input.a_${name}.zw), drawable.${factor});` :
            `${name} = decodeColor(input.a_${name});`;
    }
    return attribute.kind === 'composite' ?
        `${name} = mix(input.a_${name}.x, input.a_${name}.y, drawable.${factor});` :
        `${name} = input.a_${name};`;
}

function createGLSL(attributes: PaintAttribute[]): {vertex: string; fragment: string} {
    const declarations = attributes.map((attribute) =>
        `layout(location = ${ATTRIBUTE_LOCATIONS[attribute.property]}) in ${getGLSLAttributeType(attribute)} ${attribute.name};`).join('\n');
    const evaluations = attributes.map((attribute) => createEvaluation(attribute, 'glsl')).join('\n    ');
    return {
        vertex: `#version 300 es
precision highp float;
layout(std140) uniform Drawable {
    mat4 u_matrix; vec2 u_extrude_scale; vec2 u_translate;
    float u_camera_to_center_distance; float u_pixel_ratio; float u_scale_with_map; float u_pitch_with_map;
    vec4 u_factors0; vec4 u_factors1;
};
layout(std140) uniform Props {
    vec4 u_color; vec4 u_stroke_color;
    vec4 u_geometry; vec4 u_stroke;
};
layout(location = 0) in ivec2 a_pos;
${declarations}
out vec3 v_data;
out vec4 v_color;
out vec4 v_stroke_color;
out vec3 v_style;
vec2 unpackFloat(float packedValue) {
    float highValue = floor(packedValue / 256.0);
    return vec2(highValue, packedValue - highValue * 256.0);
}
vec4 decodeColor(vec2 encodedColor) { return vec4(unpackFloat(encodedColor.x), unpackFloat(encodedColor.y)) / 255.0; }
void main() {
    vec4 color = u_color; float radius = u_geometry.x; float blur = u_geometry.y; float opacity = u_geometry.z;
    vec4 stroke_color = u_stroke_color; float stroke_width = u_geometry.w; float stroke_opacity = u_stroke.x;
    ${evaluations}
    vec2 raw = vec2(a_pos) + 32768.0;
    vec2 extrude = mod(raw, 8.0) / 7.0 * 2.0 - 1.0;
    vec2 center = floor(raw / 8.0) + u_translate;
    float radius_with_stroke = radius + stroke_width;
    if (u_pitch_with_map > 0.5) {
        vec2 corner = center;
        vec4 projected_center = u_matrix * vec4(center, 0.0, 1.0);
        float pitch_scale = u_scale_with_map > 0.5 ? 1.0 : projected_center.w / u_camera_to_center_distance;
        corner += extrude * u_extrude_scale * radius_with_stroke * pitch_scale;
        gl_Position = u_matrix * vec4(corner, 0.0, 1.0);
    } else {
        gl_Position = u_matrix * vec4(center, 0.0, 1.0);
        if (gl_Position.z / gl_Position.w > 1.0) gl_Position.xy = vec2(10000.0);
        float viewport_scale = u_scale_with_map > 0.5 ? u_camera_to_center_distance : gl_Position.w;
        gl_Position.xy += extrude * radius_with_stroke * u_extrude_scale * viewport_scale;
    }
    float antialias_blur = -max(1.0 / max(u_pixel_ratio * radius_with_stroke, 0.000001), blur);
    v_data = vec3(extrude, antialias_blur);
    v_color = color;
    v_stroke_color = stroke_color;
    v_style = vec3(radius, opacity, stroke_width);
    v_style.z = stroke_width;
    v_color.a *= opacity;
    v_color.rgb *= opacity;
    v_stroke_color *= stroke_opacity;
}
`,
        fragment: `#version 300 es
precision highp float;
in vec3 v_data;
in vec4 v_color;
in vec4 v_stroke_color;
in vec3 v_style;
out vec4 fragColor;
void main() {
    float extrude_length = length(v_data.xy);
    float opacity_t = smoothstep(0.0, v_data.z, extrude_length - 1.0);
    float radius = v_style.x;
    float stroke_width = v_style.z;
    float color_t = stroke_width < 0.01 ? 0.0 : smoothstep(v_data.z, 0.0, extrude_length - radius / (radius + stroke_width));
    fragColor = opacity_t * mix(v_color, v_stroke_color, color_t);
    const float epsilon = 0.5 / 255.0;
    if (all(lessThan(fragColor, vec4(epsilon)))) discard;
}
`
    };
}

function createWGSL(attributes: PaintAttribute[]): string {
    const declarations = attributes.map((attribute) =>
        `@location(${ATTRIBUTE_LOCATIONS[attribute.property]}) ${attribute.name}: ${getAttributeType(attribute)}`).join(',\n    ');
    const evaluations = attributes.map((attribute) => createEvaluation(attribute, 'wgsl')).join('\n    ');
    return `
struct DrawableUniforms {
    matrix: mat4x4<f32>, extrudeScale: vec2<f32>, translate: vec2<f32>,
    cameraToCenterDistance: f32, pixelRatio: f32, scaleWithMap: f32, pitchWithMap: f32,
    factors0: vec4<f32>, factors1: vec4<f32>
};
struct PropsUniforms {
    color: vec4<f32>, strokeColor: vec4<f32>,
    geometry: vec4<f32>, stroke: vec4<f32>
};
@group(0) @binding(0) var<uniform> drawable: DrawableUniforms;
@group(0) @binding(1) var<uniform> props: PropsUniforms;
struct VertexInput { @location(0) a_pos: vec2<i32>${declarations ? `,\n    ${declarations}` : ''} };
struct VertexOutput {
    @builtin(position) position: vec4<f32>, @location(0) data: vec3<f32>,
    @location(1) color: vec4<f32>, @location(2) strokeColor: vec4<f32>,
    @location(3) style: vec3<f32>
};
fn unpackFloat(packedValue: f32) -> vec2<f32> {
    let highValue = floor(packedValue / 256.0);
    return vec2<f32>(highValue, packedValue - highValue * 256.0);
}
fn decodeColor(encodedColor: vec2<f32>) -> vec4<f32> { return vec4<f32>(unpackFloat(encodedColor.x), unpackFloat(encodedColor.y)) / 255.0; }
fn floatMod(value: vec2<f32>, modulus: f32) -> vec2<f32> { return value - modulus * floor(value / modulus); }
@vertex fn vertexMain(input: VertexInput) -> VertexOutput {
    var output: VertexOutput;
    var color = props.color; var radius = props.geometry.x; var blur = props.geometry.y; var opacity = props.geometry.z;
    var stroke_color = props.strokeColor; var stroke_width = props.geometry.w; var stroke_opacity = props.stroke.x;
    ${evaluations}
    let raw = vec2<f32>(input.a_pos) + vec2<f32>(32768.0);
    let extrude = floatMod(raw, 8.0) / 7.0 * 2.0 - vec2<f32>(1.0);
    let center = floor(raw / 8.0) + drawable.translate;
    let radiusWithStroke = radius + stroke_width;
    var position: vec4<f32>;
    if (drawable.pitchWithMap > 0.5) {
        let projectedCenter = drawable.matrix * vec4<f32>(center, 0.0, 1.0);
        let pitchScale = select(projectedCenter.w / drawable.cameraToCenterDistance, 1.0, drawable.scaleWithMap > 0.5);
        let corner = center + extrude * drawable.extrudeScale * radiusWithStroke * pitchScale;
        position = drawable.matrix * vec4<f32>(corner, 0.0, 1.0);
    } else {
        position = drawable.matrix * vec4<f32>(center, 0.0, 1.0);
        if (position.z / position.w > 1.0) { position.x = 10000.0; position.y = 10000.0; }
        let viewportScale = select(position.w, drawable.cameraToCenterDistance, drawable.scaleWithMap > 0.5);
        position.x += extrude.x * radiusWithStroke * drawable.extrudeScale.x * viewportScale;
        position.y += extrude.y * radiusWithStroke * drawable.extrudeScale.y * viewportScale;
    }
    position.z = (position.z + position.w) * 0.5;
    output.position = position;
    output.data = vec3<f32>(extrude, -max(1.0 / max(drawable.pixelRatio * radiusWithStroke, 0.000001), blur));
    output.color = color * opacity;
    output.strokeColor = stroke_color * stroke_opacity;
    output.style = vec3<f32>(radius, opacity, stroke_width);
    return output;
}
@fragment fn fragmentMain(input: VertexOutput) -> @location(0) vec4<f32> {
    let extrudeLength = length(input.data.xy);
    let opacityT = smoothstep(0.0, input.data.z, extrudeLength - 1.0);
    let radius = input.style.x;
    let strokeWidth = input.style.z;
    let colorT = select(smoothstep(input.data.z, 0.0, extrudeLength - radius / (radius + strokeWidth)), 0.0, strokeWidth < 0.01);
    return opacityT * mix(input.color, input.strokeColor, colorT);
}
`;
}

function getPipeline(backend: LumaRendererBackend, attributes: PaintAttribute[], depthEnabled: boolean): CirclePipeline {
    let cache = pipelineCaches.get(backend);
    if (!cache) {
        cache = new globalThis.Map();
        pipelineCaches.set(backend, cache);
    }
    const key = `${depthEnabled ? 'depth' : 'nodepth'}:${attributes.map((attribute) => `${attribute.property}:${attribute.kind}`).join(',')}`;
    const cached = cache.get(key);
    if (cached) return cached;

    const device = backend.device;
    const shaderLayout = createShaderLayout(attributes);
    let vertexShader;
    let fragmentShader;
    if (device.type === 'webgpu') {
        const shader = backend.registerResource(device.createShader({source: createWGSL(attributes)}));
        vertexShader = shader;
        fragmentShader = shader;
    } else {
        const source = createGLSL(attributes);
        vertexShader = backend.registerResource(device.createShader({language: 'glsl', stage: 'vertex', source: source.vertex}));
        fragmentShader = backend.registerResource(device.createShader({language: 'glsl', stage: 'fragment', source: source.fragment}));
    }
    const bufferLayout: BufferLayout[] = [
        {name: 'buffer0', byteStride: 4, attributes: [{attribute: 'a_pos', format: 'sint16x2', byteOffset: 0}]},
        ...attributes.map((attribute, index) => createBufferLayout(`buffer${index + 1}`, attribute.vertexBuffer, 0))
    ];
    const pipeline = backend.registerResource(device.createRenderPipeline({
        id: `maplibre-circle-${key}`,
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
            cullMode: 'back',
            frontFace: 'ccw',
            depthWriteEnabled: false,
            depthCompare: depthEnabled ? 'less-equal' : 'always',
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

function getColorData(color: Color): [number, number, number, number] {
    return [color.r, color.g, color.b, color.a];
}

function createPropsData(layer: CircleStyleLayer): Float32Array {
    const color = layer.paint.get('circle-color').constantOr(Color.black);
    const strokeColor = layer.paint.get('circle-stroke-color').constantOr(Color.black);
    const data = new Float32Array(16);
    data.set(getColorData(color), 0);
    data.set(getColorData(strokeColor), 4);
    data.set([
        layer.paint.get('circle-radius').constantOr(5),
        layer.paint.get('circle-blur').constantOr(0),
        layer.paint.get('circle-opacity').constantOr(1),
        layer.paint.get('circle-stroke-width').constantOr(0),
        layer.paint.get('circle-stroke-opacity').constantOr(1)
    ], 8);
    return data;
}

/** Draws complete planar circle bucket geometry and paint data with luma. */
export function drawLumaCircles(painter: Painter, tileManager: TileManager, layer: CircleStyleLayer, coordinates: OverscaledTileID[], renderOptions: RenderOptions): void {
    if (painter.renderPass !== 'translucent') return;
    const backend = painter.rendererBackend as LumaRendererBackend;
    if ((renderOptions.isRenderingGlobe && !painter.rendererBackend.supportsGlobe()) ||
        (renderOptions.isRenderingToTexture && !painter.rendererBackend.supportsRenderToTexture())) {
        backend.warnUnsupported(layer.id, 'circle outside planar rendering');
        return;
    }
    const opacity = layer.paint.get('circle-opacity');
    const strokeWidth = layer.paint.get('circle-stroke-width');
    const strokeOpacity = layer.paint.get('circle-stroke-opacity');
    if (opacity.constantOr(1) === 0 && (strokeWidth.constantOr(1) === 0 || strokeOpacity.constantOr(1) === 0)) return;

    const states: CircleDrawState[] = [];
    const sortFeaturesByKey = !layer.layout.get('circle-sort-key').isConstant();
    const propsData = createPropsData(layer);
    for (const coordinate of coordinates) {
        const tile = tileManager.getTile(coordinate);
        const bucket = tile.getBucket(layer) as CircleBucket<CircleStyleLayer>;
        if (!bucket?.layoutVertexBuffer?.lumaBuffer || !bucket.indexBuffer?.lumaBuffer) continue;
        const configuration = bucket.programConfigurations.get(layer.id);
        const attributes = configuration.getPaintAttributes({zoom: painter.transform.zoom});
        const translate = translatePosition(painter.transform, tile, layer.paint.get('circle-translate'), layer.paint.get('circle-translate-anchor'));
        const uniforms = circleUniformValues(painter, tile, layer, translate, painter.transform.getCircleRadiusCorrection());
        const projectionData = painter.transform.getProjectionData({overscaledTileID: coordinate, applyGlobeMatrix: false, applyTerrainMatrix: false});
        const drawableData = new Float32Array(32);
        drawableData.set(projectionData.mainMatrix, 0);
        drawableData.set(uniforms.u_extrude_scale as [number, number], 16);
        drawableData.set(uniforms.u_translate as [number, number], 18);
        drawableData[20] = uniforms.u_camera_to_center_distance as number;
        drawableData[21] = uniforms.u_device_pixel_ratio as number;
        drawableData[22] = uniforms.u_scale_with_map as number;
        drawableData[23] = uniforms.u_pitch_with_map as number;
        for (const attribute of attributes) {
            const propertyIndex = CIRCLE_PROPERTIES.indexOf(attribute.property as typeof CIRCLE_PROPERTIES[number]);
            if (propertyIndex >= 0) drawableData[24 + propertyIndex] = attribute.interpolationFactor;
        }
        for (const segment of bucket.segments.get()) {
            states.push({sortKey: segment.sortKey || 0, segment, bucket, attributes, matrix: projectionData.mainMatrix, drawableData, propsData});
        }
    }
    if (sortFeaturesByKey) states.sort((left, right) => left.sortKey - right.sortKey);

    const depthEnabled = painter.opaquePassEnabledForLayer();
    for (const state of states) {
        const {pipeline, shaderLayout} = getPipeline(backend, state.attributes, depthEnabled);
        const vertexBuffers = [state.bucket.layoutVertexBuffer, ...state.attributes.map((attribute) => attribute.vertexBuffer)];
        const vertexArray = getVertexArray(backend.device, `${pipeline.id}-${state.segment.vertexOffset}`, shaderLayout, vertexBuffers, state.bucket.indexBuffer, state.segment.vertexOffset);
        const drawable = backend.writeUniforms(state.drawableData);
        const props = backend.writeUniforms(state.propsData);
        const depth = 1 - ((1 + painter.currentLayer) * painter.numSublayers) * painter.depthEpsilon;
        backend.getRenderPass().setParameters({viewport: [0, 0, painter.width, painter.height, depthEnabled ? depth : 0, depthEnabled ? depth : 1]});
        drawIndexed(pipeline, backend.getRenderPass(), vertexArray, state.segment, {Drawable: drawable, Props: props});
    }
}
