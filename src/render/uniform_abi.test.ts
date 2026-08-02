import {describe, expect, test} from 'vitest';

import {defineUniformBlock, uniformBlockSlots} from './uniform_abi.ts';

const testUniformTypes = {
    scalar: 'f32',
    pair: 'vec2<f32>',
    mode: 'i32',
    flags: 'u32',
    direction: 'vec3<f32>',
    matrix: 'mat3x3<f32>',
    colors: ['vec4<f32>', 2]
} as const;

const testUniformValues = {
    scalar: 1.5,
    pair: [2, 3],
    mode: -4,
    flags: 5,
    direction: [6, 7, 8],
    matrix: [9, 10, 11, 12, 13, 14, 15, 16, 17],
    colors: [18, 19, 20, 21, 22, 23, 24, 25]
};

describe('uniform ABI', () => {
    test('assigns stable binding slots by update lifetime', () => {
        expect(uniformBlockSlots).toEqual({
            frame: {name: 'Frame', variableName: 'frame', group: 0, location: 0, lifetime: 'frame'},
            layer: {name: 'Layer', variableName: 'layer', group: 0, location: 1, lifetime: 'layer'},
            tile: {name: 'Tile', variableName: 'tile', group: 0, location: 2, lifetime: 'tile'},
            draw: {name: 'Draw', variableName: 'draw', group: 0, location: 3, lifetime: 'draw'}
        });
    });

    test.each(['std140', 'wgsl-uniform'] as const)('packs deterministic %s layouts', (packing) => {
        const block = defineUniformBlock('draw', testUniformTypes);
        const layout = block.getLayout(packing);
        expect(layout.byteLength).toBe(128);
        expect(Object.fromEntries(Object.entries(layout.fields).map(([name, field]) => [name, field.offset]))).toEqual({
            scalar: 0,
            pair: 2,
            mode: 4,
            flags: 5,
            direction: 8,
            matrix: 12,
            'colors[0]': 24,
            'colors[1]': 28
        });

        const data = block.pack(testUniformValues, packing);
        const floats = new Float32Array(data.buffer, data.byteOffset, data.byteLength / 4);
        const integers = new Int32Array(data.buffer, data.byteOffset, data.byteLength / 4);
        const unsignedIntegers = new Uint32Array(data.buffer, data.byteOffset, data.byteLength / 4);
        expect(floats[0]).toBe(1.5);
        expect([...floats.slice(2, 4)]).toEqual([2, 3]);
        expect(integers[4]).toBe(-4);
        expect(unsignedIntegers[5]).toBe(5);
        expect([...floats.slice(8, 11)]).toEqual([6, 7, 8]);
        expect([...floats.slice(12, 24)]).toEqual([9, 10, 11, 0, 12, 13, 14, 0, 15, 16, 17, 0]);
        expect([...floats.slice(24, 32)]).toEqual([18, 19, 20, 21, 22, 23, 24, 25]);
    });

    test('generates matching GLSL and WGSL declarations and bindings', () => {
        const block = defineUniformBlock('frame', {
            matrix: 'mat4x4<f32>',
            viewport: 'vec2<f32>',
            modes: ['u32', 2]
        } as const);

        expect(block.glslDeclaration).toBe(`layout(std140) uniform Frame {
    mat4 matrix;
    vec2 viewport;
    uint modes[2];
};`);
        expect(block.wgslDeclaration).toBe(`struct FrameUniforms {
    matrix: mat4x4<f32>,
    viewport: vec2<f32>,
    modes: array<u32, 2>,
};
@group(0) @binding(0) var<uniform> frame: FrameUniforms;`);
        expect(block.getBinding('std140')).toEqual({
            type: 'uniform',
            name: 'Frame',
            group: 0,
            location: 0,
            minBindingSize: block.getLayout('std140').byteLength
        });
    });

    test('writes into an arena slice without retaining luma scratch memory', () => {
        const block = defineUniformBlock('draw', testUniformTypes);
        const first = block.pack(testUniformValues, 'std140');
        const second = block.pack({...testUniformValues, scalar: 99}, 'std140');
        expect(new Float32Array(first.buffer)[0]).toBe(1.5);
        expect(new Float32Array(second.buffer)[0]).toBe(99);

        const arena = new Uint8Array(256);
        block.write(arena, 64, testUniformValues, 'std140');
        expect(new Float32Array(arena.buffer)[16]).toBe(1.5);
        expect(() => block.write(arena, 2, testUniformValues, 'std140')).toThrow(/multiple of four/);
        expect(() => block.write(new Uint8Array(64), 0, testUniformValues, 'std140')).toThrow(/requires 128 bytes/);
    });

    test('rejects incomplete and non-portable block definitions', () => {
        const block = defineUniformBlock('layer', {color: 'vec4<f32>', opacity: 'f32'} as const);
        expect(() => block.pack({color: [1, 0, 0, 1]} as never, 'std140')).toThrow(/opacity.*missing/);
        expect(() => defineUniformBlock('layer', {half: 'f16'} as const)).toThrow(/not portable/);
        expect(() => defineUniformBlock('layer', {values: ['f32', 0]} as const)).toThrow(/positive integer/);
    });
});
