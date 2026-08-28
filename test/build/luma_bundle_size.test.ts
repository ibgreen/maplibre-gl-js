import {beforeAll, describe, expect, test} from 'vitest';
import expectedSizes from './luma_bundle_size.json' assert {type: 'json'};
import {
    measureLumaBundleSizes,
    type LumaBundleScenario,
    type LumaBundleSizeReport
} from './luma_bundle_size';

const SCENARIOS: LumaBundleScenario[] = [
    'classic',
    'luma-webgl',
    'luma-webgpu',
    'luma-both',
    'luma-only-webgl',
    'luma-only-webgpu',
    'luma-only-both'
];

// Reductions are always accepted. These budgets catch material growth while allowing
// small changes from Rolldown, compression libraries, and unrelated MapLibre code.
const RAW_INCREASE_BUDGET = 10_000;
const GZIP_INCREASE_BUDGET = 2_000;
const BROTLI_INCREASE_BUDGET = 2_000;

describe('luma consumer bundle size', () => {
    let actualSizes: LumaBundleSizeReport;

    beforeAll(async () => {
        actualSizes = await measureLumaBundleSizes();
    }, 60_000);

    for (const scenario of SCENARIOS) {
        test(`${scenario} stays within its bundle-size budget`, () => {
            const actual = actualSizes[scenario];
            const expected = expectedSizes[scenario];
            const hint = 'Review the change, then update luma_bundle_size.json from: npm run bundle-size-luma';

            expect(actual.raw, hint).toBeLessThanOrEqual(expected.raw + RAW_INCREASE_BUDGET);
            expect(actual.gzip, hint).toBeLessThanOrEqual(expected.gzip + GZIP_INCREASE_BUDGET);
            expect(actual.brotli, hint).toBeLessThanOrEqual(expected.brotli + BROTLI_INCREASE_BUDGET);
        });
    }
});
