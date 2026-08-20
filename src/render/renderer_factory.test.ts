import {beforeEach, describe, expect, test, vi} from 'vitest';

import {Map} from '../ui/map.ts';
import {Painter} from './painter.ts';
import {createNullGL} from '../util/test/null_gl.ts';
import {beforeMapTest, createStyle} from '../util/test/util.ts';
import {createMapRenderer} from './renderer_factory.ts';
import type {RendererFactoryOptions, RendererInitialization} from './renderer_factory.ts';

beforeEach(() => {
    beforeMapTest();
    global.fetch = null;
});

/** Creates a renderer whose completion is controlled by the test. */
function createDeferredRenderer() {
    let resolveInitialization: (initialization: RendererInitialization) => void;
    let rejectInitialization: (error: Error) => void;
    let factoryOptions: RendererFactoryOptions;
    const initialization = new Promise<RendererInitialization>((resolve, reject) => {
        resolveInitialization = resolve;
        rejectInitialization = reject;
    });
    const renderer = createMapRenderer({
        initialize: (options) => {
            factoryOptions = options;
            return initialization;
        }
    });
    return {
        renderer,
        resolveInitialization,
        rejectInitialization,
        getFactoryOptions: () => factoryOptions
    };
}

/** Creates the standard painter used as a stand-in by factory lifecycle tests. */
function createTestPainter(options: RendererFactoryOptions): Painter {
    return new Painter(createNullGL(), options.transform);
}

describe('renderer factory lifecycle', () => {
    test('queues initial style and resize work until initialization completes', async () => {
        const deferred = createDeferredRenderer();
        const map = new Map({container: document.createElement('div'), style: createStyle(), renderer: deferred.renderer});
        expect(map.painter).toBeUndefined();
        expect(map.style).toBeUndefined();
        const replacementStyle = {...createStyle(), center: [1, 2] as [number, number]};
        map.setStyle(replacementStyle);
        await Promise.resolve();

        const painter = createTestPainter(deferred.getFactoryOptions());
        const resize = vi.spyOn(painter, 'resize');
        deferred.resolveInitialization({painter});
        await map._rendererInitializationPromise;

        expect(map.painter).toBe(painter);
        expect(map.style).toBeDefined();
        if (!map.style.stylesheet) await map.once('style.load');
        expect(map.style.stylesheet.center).toEqual([1, 2]);
        expect(resize).toHaveBeenCalled();
        map.remove();
    });

    test('fires an error event when initialization fails', async () => {
        const deferred = createDeferredRenderer();
        const map = new Map({container: document.createElement('div'), style: null, renderer: deferred.renderer});
        const errorPromise = map.once('error');
        deferred.rejectInitialization(new Error('renderer failed'));

        const event = await errorPromise;
        expect(event.error.message).toBe('renderer failed');
        map.remove();
    });

    test('destroys a late painter when the map is removed during initialization', async () => {
        const deferred = createDeferredRenderer();
        const map = new Map({container: document.createElement('div'), style: null, renderer: deferred.renderer});
        await Promise.resolve();
        const painter = createTestPainter(deferred.getFactoryOptions());
        const destroy = vi.spyOn(painter, 'destroy');
        map.remove();

        deferred.resolveInitialization({painter});
        await map._rendererInitializationPromise;
        expect(destroy).toHaveBeenCalledTimes(1);
        expect(map.painter).toBeUndefined();
    });

    test.each(['resolve', 'reject'] as const)('forwards device loss as a map error when the loss promise %ss', async (settlement) => {
        const deferred = createDeferredRenderer();
        const map = new Map({container: document.createElement('div'), style: null, renderer: deferred.renderer});
        await Promise.resolve();
        let settleLoss: (error: Error) => void;
        const lost = new Promise<Error>((resolve, reject) => {
            settleLoss = settlement === 'resolve' ? resolve : reject;
        });
        const errorPromise = map.once('error');
        deferred.resolveInitialization({painter: createTestPainter(deferred.getFactoryOptions()), lost});
        await map._rendererInitializationPromise;
        settleLoss(new Error('device lost'));

        const event = await errorPromise;
        expect(event.error.message).toBe('device lost');
        map.remove();
    });
});
