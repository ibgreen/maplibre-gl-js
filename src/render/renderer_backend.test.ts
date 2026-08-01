import {beforeEach, describe, expect, test, vi} from 'vitest';

import {webglDrawFunctions} from '../webgl/draw/index.ts';
import {WebGLRendererBackend} from '../webgl/webgl_renderer_backend.ts';
import {Map} from '../ui/map.ts';
import {createNullGL} from '../util/test/null_gl.ts';
import {beforeMapTest, createStyle} from '../util/test/util.ts';
import {createMapRenderer} from './renderer_backend.ts';
import type {RendererBackendInitialization} from './renderer_backend.ts';

beforeEach(() => {
    beforeMapTest();
    global.fetch = null;
});

function createDeferredInitialization() {
    let resolveInitialization: (initialization: RendererBackendInitialization) => void;
    let rejectInitialization: (error: Error) => void;
    const initialization = new Promise<RendererBackendInitialization>((resolve, reject) => {
        resolveInitialization = resolve;
        rejectInitialization = reject;
    });
    const renderer = createMapRenderer({initialize: () => initialization});
    return {renderer, resolveInitialization, rejectInitialization};
}

describe('asynchronous renderer lifecycle', () => {
    test('queues initial style and resize work until initialization completes', async () => {
        const deferred = createDeferredInitialization();
        const map = new Map({container: document.createElement('div'), style: createStyle(), renderer: deferred.renderer});
        expect(map.painter).toBeUndefined();
        expect(map.style).toBeUndefined();
        const replacementStyle = {...createStyle(), center: [1, 2] as [number, number]};
        map.setStyle(replacementStyle);
        const backend = new WebGLRendererBackend();
        const resize = vi.spyOn(backend, 'resize');

        deferred.resolveInitialization({
            webGLContext: createNullGL(),
            backend,
            drawFunctions: webglDrawFunctions
        });
        await map._rendererInitializationPromise;

        expect(map.painter).toBeDefined();
        expect(map.style).toBeDefined();
        if (!map.style.stylesheet) await map.once('style.load');
        expect(map.style.stylesheet.center).toEqual([1, 2]);
        expect(resize).toHaveBeenCalled();
        const resizeCount = resize.mock.calls.length;
        map.resize();
        expect(resize.mock.calls.length).toBeGreaterThan(resizeCount);
        map.remove();
    });

    test('fires an error event when initialization fails', async () => {
        const deferred = createDeferredInitialization();
        const map = new Map({container: document.createElement('div'), style: null, renderer: deferred.renderer});
        const errorPromise = map.once('error');
        deferred.rejectInitialization(new Error('renderer failed'));
        const event = await errorPromise;
        expect(event.error.message).toBe('renderer failed');
        map.remove();
    });

    test('destroys a late backend when the map is removed during initialization', async () => {
        const deferred = createDeferredInitialization();
        const map = new Map({container: document.createElement('div'), style: null, renderer: deferred.renderer});
        const backend = new WebGLRendererBackend();
        const destroy = vi.spyOn(backend, 'destroy');
        map.remove();

        deferred.resolveInitialization({webGLContext: createNullGL(), backend, drawFunctions: webglDrawFunctions});
        await map._rendererInitializationPromise;
        expect(destroy).toHaveBeenCalledOnce();
        expect(map.painter).toBeUndefined();
    });
});
