import {describe, expect, test} from 'vitest';
import fs from 'fs';

const LUMA_PACKAGES = ['@luma.gl/core', '@luma.gl/webgl', '@luma.gl/webgpu'];

describe('optional luma build', () => {
    test('luma bundle is present and imports its optional peers', () => {
        const lumaBundle = fs.readFileSync('dist/maplibre-gl-luma-dev.mjs', 'utf8');

        expect(lumaBundle.length).toBeGreaterThan(0);
        for (const packageName of LUMA_PACKAGES) {
            expect(lumaBundle).toContain(packageName);
        }
    });

    test('default bundles do not import luma packages', () => {
        const defaultBundles = [
            fs.readFileSync('dist/maplibre-gl-dev.mjs', 'utf8'),
            fs.readFileSync('dist/maplibre-gl-worker-dev.mjs', 'utf8')
        ];

        for (const bundle of defaultBundles) {
            for (const packageName of LUMA_PACKAGES) {
                expect(bundle).not.toContain(packageName);
            }
        }
    });

    test('declarations expose only the experimental factory API', () => {
        const declarations = fs.readFileSync('dist/maplibre-gl-luma.d.ts', 'utf8');

        expect(declarations).toContain('createLumaRenderer');
        expect(declarations).toContain('LumaDeviceType');
        expect(declarations).toContain('LumaRendererOptions');
        expect(declarations).not.toContain('RendererBackend');
        expect(declarations).not.toContain('@luma.gl/');
    });
});
