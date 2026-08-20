import {
    ShaderBlockWriter,
    makeShaderBlockLayout,
    type CompositeUniformValue,
    type ShaderBlockLayout,
    type UniformBufferBindingLayout,
    type VariableShaderType
} from '@luma.gl/core';

/** Portable uniform-buffer packing supported by the renderer. */
export type UniformPacking = 'std140' | 'wgsl-uniform';

/** A portable uniform field or a fixed-length array of portable fields. */
export type UniformFieldType = VariableShaderType | readonly [VariableShaderType, number];

/** Flat uniform block schema keyed by shader-visible field name. */
export type UniformBlockTypes = Readonly<Record<string, UniformFieldType>>;

/** Values accepted by a uniform block schema. Field names remain strongly typed. */
export type UniformBlockValues<UniformTypes extends UniformBlockTypes> = {
    readonly [Name in keyof UniformTypes]: CompositeUniformValue;
};

/** Update frequency assigned to one stable renderer uniform-buffer slot. */
export type UniformBlockLifetime = 'frame' | 'layer' | 'tile' | 'draw';

type UniformBlockSlot = {
    readonly name: string;
    readonly variableName: string;
    readonly group: number;
    readonly location: number;
    readonly lifetime: UniformBlockLifetime;
};

type UniformBlockSlots = {
    readonly frame: Readonly<{name: 'Frame'; variableName: 'frame'; group: 0; location: 0; lifetime: 'frame'}>;
    readonly layer: Readonly<{name: 'Layer'; variableName: 'layer'; group: 0; location: 1; lifetime: 'layer'}>;
    readonly tile: Readonly<{name: 'Tile'; variableName: 'tile'; group: 0; location: 2; lifetime: 'tile'}>;
    readonly draw: Readonly<{name: 'Draw'; variableName: 'draw'; group: 0; location: 3; lifetime: 'draw'}>;
};

/** Stable renderer uniform-buffer slots shared by GLSL and WGSL pipelines. */
export const uniformBlockSlots: UniformBlockSlots = Object.freeze({
    frame: Object.freeze({name: 'Frame', variableName: 'frame', group: 0, location: 0, lifetime: 'frame'}),
    layer: Object.freeze({name: 'Layer', variableName: 'layer', group: 0, location: 1, lifetime: 'layer'}),
    tile: Object.freeze({name: 'Tile', variableName: 'tile', group: 0, location: 2, lifetime: 'tile'}),
    draw: Object.freeze({name: 'Draw', variableName: 'draw', group: 0, location: 3, lifetime: 'draw'})
} as const satisfies Record<UniformBlockLifetime, UniformBlockSlot>);

/** Name of a stable renderer uniform-buffer slot. */
export type UniformBlockSlotName = keyof typeof uniformBlockSlots;

/** Typed and language-neutral definition of one renderer uniform block. */
export type UniformBlockDefinition<UniformTypes extends UniformBlockTypes> = {
    readonly slot: UniformBlockSlotName;
    readonly name: string;
    readonly variableName: string;
    readonly lifetime: UniformBlockLifetime;
    readonly uniformTypes: UniformTypes;
    readonly glslDeclaration: string;
    readonly wgslDeclaration: string;
    getLayout(packing: UniformPacking): ShaderBlockLayout;
    getBinding(packing: UniformPacking): UniformBufferBindingLayout;
    pack(values: UniformBlockValues<UniformTypes>, packing: UniformPacking): Uint8Array;
    write(target: Uint8Array, byteOffset: number, values: UniformBlockValues<UniformTypes>, packing: UniformPacking): void;
};

/**
 * Defines one portable uniform block using a stable renderer binding slot.
 * The returned definition owns independent std140 and WGSL-uniform writers.
 */
export function defineUniformBlock<const UniformTypes extends UniformBlockTypes>(
    slotName: UniformBlockSlotName,
    uniformTypes: UniformTypes
): UniformBlockDefinition<UniformTypes> {
    const slot = uniformBlockSlots[slotName];
    validateUniformTypes(uniformTypes);

    const layouts: Record<UniformPacking, ShaderBlockLayout> = {
        std140: makeShaderBlockLayout(uniformTypes, {layout: 'std140'}),
        'wgsl-uniform': makeShaderBlockLayout(uniformTypes, {layout: 'wgsl-uniform'})
    };
    const writers: Record<UniformPacking, ShaderBlockWriter> = {
        std140: new ShaderBlockWriter(layouts.std140),
        'wgsl-uniform': new ShaderBlockWriter(layouts['wgsl-uniform'])
    };

    const getLayout = (packing: UniformPacking): ShaderBlockLayout => layouts[packing];
    const getBinding = (packing: UniformPacking): UniformBufferBindingLayout => ({
        type: 'uniform',
        name: slot.name,
        group: slot.group,
        location: slot.location,
        minBindingSize: layouts[packing].byteLength
    });
    const pack = (values: UniformBlockValues<UniformTypes>, packing: UniformPacking): Uint8Array => {
        validateUniformValues(writers[packing], values);
        return writers[packing].getData(values).slice();
    };
    const write = (target: Uint8Array, byteOffset: number, values: UniformBlockValues<UniformTypes>, packing: UniformPacking): void => {
        if (!Number.isInteger(byteOffset) || byteOffset < 0 || byteOffset % 4 !== 0) {
            throw new Error(`Uniform block byte offset must be a non-negative multiple of four: ${byteOffset}`);
        }
        const data = pack(values, packing);
        if (byteOffset + data.byteLength > target.byteLength) {
            throw new Error(`Uniform block '${slot.name}' requires ${data.byteLength} bytes at offset ${byteOffset}, but the target contains ${target.byteLength} bytes`);
        }
        target.set(data, byteOffset);
    };

    return Object.freeze({
        slot: slotName,
        name: slot.name,
        variableName: slot.variableName,
        lifetime: slot.lifetime,
        uniformTypes,
        glslDeclaration: createGLSLDeclaration(slot, uniformTypes),
        wgslDeclaration: createWGSLDeclaration(slot, uniformTypes),
        getLayout,
        getBinding,
        pack,
        write
    });
}

function validateUniformTypes(uniformTypes: UniformBlockTypes): void {
    if (Object.keys(uniformTypes).length === 0) throw new Error('Uniform blocks must declare at least one field');
    for (const [name, fieldType] of Object.entries(uniformTypes)) {
        if (!/^[$A-Z_a-z][$\w]*$/.test(name)) throw new Error(`Invalid uniform field name: ${name}`);
        const variableType = isUniformArrayType(fieldType) ? fieldType[0] : fieldType;
        const arrayLength = isUniformArrayType(fieldType) ? fieldType[1] : null;
        if (arrayLength !== null && (!Number.isInteger(arrayLength) || arrayLength <= 0)) {
            throw new Error(`Uniform array '${name}' must have a positive integer length`);
        }
        if (variableType.includes('f16')) throw new Error(`Uniform field '${name}' uses f16, which is not portable to the WebGL2 backend`);
        if (variableType.startsWith('mat') && !variableType.endsWith('<f32>')) {
            throw new Error(`Uniform matrix '${name}' must use f32 components`);
        }
    }
}

function validateUniformValues<UniformTypes extends UniformBlockTypes>(
    writer: ShaderBlockWriter,
    values: UniformBlockValues<UniformTypes>
): void {
    for (const name of Object.keys(values)) {
        if (!(name in writer.layout.uniformTypes)) throw new Error(`Uniform '${name}' is not declared by this block`);
    }
    const flattenedValues = writer.getFlatUniformValues(values);
    for (const name of Object.keys(writer.layout.fields)) {
        if (!(name in flattenedValues)) throw new Error(`Uniform '${name}' is missing from this block write`);
    }
}

function createGLSLDeclaration(slot: UniformBlockSlot, uniformTypes: UniformBlockTypes): string {
    const fields = Object.entries(uniformTypes).map(([name, fieldType]) => {
        if (isUniformArrayType(fieldType)) return `    ${getGLSLType(fieldType[0])} ${name}[${fieldType[1]}];`;
        return `    ${getGLSLType(fieldType)} ${name};`;
    });
    return [`layout(std140) uniform ${slot.name} {`, ...fields, '};'].join('\n');
}

function createWGSLDeclaration(slot: UniformBlockSlot, uniformTypes: UniformBlockTypes): string {
    const structName = `${slot.name}Uniforms`;
    const fields = Object.entries(uniformTypes).map(([name, fieldType]) => {
        const type = isUniformArrayType(fieldType) ? `array<${fieldType[0]}, ${fieldType[1]}>` : fieldType;
        return `    ${name}: ${type},`;
    });
    return [
        `struct ${structName} {`,
        ...fields,
        '};',
        `@group(${slot.group}) @binding(${slot.location}) var<uniform> ${slot.variableName}: ${structName};`
    ].join('\n');
}

function isUniformArrayType(fieldType: UniformFieldType): fieldType is readonly [VariableShaderType, number] {
    return Array.isArray(fieldType);
}

function getGLSLType(variableType: VariableShaderType): string {
    if (variableType === 'f32') return 'float';
    if (variableType === 'i32') return 'int';
    if (variableType === 'u32') return 'uint';

    const vector = /^vec([2-4])<(f32|i32|u32)>$/.exec(variableType);
    if (vector) {
        const prefix = vector[2] === 'f32' ? '' : vector[2] === 'i32' ? 'i' : 'u';
        return `${prefix}vec${vector[1]}`;
    }

    const matrix = /^mat([2-4])x([2-4])<f32>$/.exec(variableType);
    if (matrix) return matrix[1] === matrix[2] ? `mat${matrix[1]}` : `mat${matrix[1]}x${matrix[2]}`;

    throw new Error(`Unsupported portable uniform type: ${variableType}`);
}
