# luma.gl renderer evaluation

## Status and purpose

This document records an experimental evaluation of `@luma.gl/core` as a shared WebGL2 and WebGPU implementation layer for MapLibre GL JS. It is not an adoption proposal and does not replace the graphics modernization roadmap in [issue #7640](https://github.com/maplibre/maplibre-gl-js/issues/7640).

The prototype is best understood as early evidence for roadmap Phase 5.1, **Surface Comparison and Prototype**. Its backend-neutral upload and uniform work may also inform Phase 2, **Drawable Rendering Architecture**, and Phase 4, **WebGPU Backend**.

The evaluation uses the backend-neutral luma `Device` API from `@luma.gl/core`. It does not use `@luma.gl/engine`. The `@luma.gl/webgl` and `@luma.gl/webgpu` packages are loaded only by the optional `maplibre-gl/luma` entry to supply device adapters.

## At a glance

| Question | Answer |
| --- | --- |
| Does this replace the default renderer? | No. `maplibre-gl` still initializes the existing WebGL2 renderer synchronously. |
| Does the default bundle include luma? | No. Luma and its adapters are optional peers reached only through `maplibre-gl/luma`. |
| Does the WebGPU mode create a compatibility WebGL context? | No. It uploads bucket arrays and renders through a luma WebGPU `Device`. A browser test guards this invariant. |
| Is this complete renderer parity? | No. It is a planar Mercator prototype with explicit unsupported paths. |
| What is most useful to review? | The lifecycle seam, context-free uploads, uniform ABI, resource ownership, shared fixtures, and the comparison with Mark Wilson's earlier branch. |

## Trying the prototype

The optional entry keeps renderer internals opaque:

```ts
import {Map} from 'maplibre-gl';
import {createLumaRenderer} from 'maplibre-gl/luma';

const map = new Map({
    container: 'map',
    style: 'https://demotiles.maplibre.org/style.json',
    renderer: createLumaRenderer({deviceType: 'auto'})
});
```

`deviceType` accepts `auto`, `webgl2`, or `webgpu`. Automatic selection tries WebGPU first and falls back only if initialization fails. Explicit selections never silently change APIs. Renderer initialization may be asynchronous; the existing `load` and `error` events report readiness and failure.

The [renderer lab](https://ibgreen.github.io/maplibre-gl-js/) compares classic WebGL, luma WebGL2, and luma WebGPU with CARTO vector and raster basemaps. To run it locally after installing dependencies:

```sh
npm run build-dev
npx vite demo/luma-pages
```

## Architecture

The prototype separates selection, lifecycle, uploads, and layer drawing without exposing them as public renderer APIs:

```text
Map({renderer})
  └─ Painter
      ├─ RendererBackend       resize, frame/pass lifecycle, capabilities, loss
      ├─ RenderUploadContext   bucket vertex/index buffer creation
      └─ DrawFunctions         style-layer dispatch
          ├─ classic WebGL     existing Context, programs, and draw functions
          └─ luma core         Device, pipelines, bindings, GLSL/WGSL, resources
```

The default path constructs the same WebGL `Context` and draw table as before. The optional path supplies a `LumaRendererBackend`, `LumaUploadContext`, and `lumaDrawFunctions`. Luma-specific schemas and packing stay in `src/luma-core`; renderer-neutral code contains only lifecycle/upload contracts and semantic values that the classic renderer also consumes.

## Relationship to the graphics modernization roadmap

The intended order of work remains:

1. Modernize the WebGL2 renderer and shaders.
2. Introduce Drawables and uniform-buffer infrastructure.
3. Add instanced rendering where it is beneficial.
4. Establish a direct WebGPU backend with explicit lifecycle and resource ownership.
5. Evaluate whether luma can share enough of the two backend implementations to justify adoption.

This prototype deliberately runs ahead of that sequence to answer specific Phase 5 questions. Work extracted from it should use the terminology and contracts selected by the earlier roadmap phases. In particular, the experimental `DrawFunctions` seam should converge with the planned Drawable architecture rather than become a competing public renderer SPI.

## Relationship to ongoing and prior work

The prototype is informed by two related efforts and should be reviewed as a continuation of that work, not as a replacement for it:

- The milestone 2.1 Drawable and UBO design discussed in [PR #7646](https://github.com/maplibre/maplibre-gl-js/pull/7646) is the authority for the eventual JavaScript renderer contract. Birk's more complete design should supersede any incompatible prototype types when it lands. Until then, this branch deliberately does not introduce a competing `Drawable` class or freeze the closed PR's WebGL-specific draft API.
- Mark Wilson's [`mwilsnd/luma` branch](https://github.com/mwilsnd/maplibre-gl-js/tree/luma) is the direct earlier luma prototype and remains an implementation reference. It established useful evidence around core render pipelines, uniform buffers, data-driven paint attributes, bucket resources, blending, depth sublayers, clipping masks, pattern fills, circle ordering, lines, and backgrounds.

The current prototype keeps Mark's strongest architectural direction—using `@luma.gl/core` resources directly and preserving existing bucket data—while isolating luma behind an optional entry, adding a real WebGPU path, and avoiding a WebGL compatibility context. The rewrite is not a judgment that the earlier work was disposable. Before each layer family is considered complete, its behavior should be compared with Mark's branch so that working cases and lessons are not lost.

### Provenance and attribution

This branch was intentionally started from current upstream `main`; it was not rebased onto or cherry-picked from Mark's branch. Most luma implementation files are therefore rewrites for the current MapLibre tree, luma 9.3 API, WebGPU, and context-free resource ownership. Git blame alone will not communicate that lineage.

Review and PR material should explicitly credit Mark's prototype as the prior proof of direction, link the relevant commits below, and distinguish an idea or behavior that was reimplemented from code that was directly retained. If later work carries exact code or shaders forward, preserve authorship in the commit history rather than relying only on this document.

### Mark branch comparison

| Earlier prototype result | Current implementation | Follow-up before parity |
| --- | --- | --- |
| Core pipelines and uniform buffers ([resource ownership](https://github.com/mwilsnd/maplibre-gl-js/commit/f0b7b6993), [composite expressions](https://github.com/mwilsnd/maplibre-gl-js/commit/90fd31ccc)) | Reimplemented with typed GLSL/WGSL block schemas and per-backend packing | Adapt binding ownership and lifetimes to the milestone 2.1 contract |
| Bucket-associated vertex buffers ([commit](https://github.com/mwilsnd/maplibre-gl-js/commit/5130e1645)) | Reimplemented as context-free uploads while preserving bucket CPU arrays | Reconcile registry ownership with the planned Drawable and dual-buffer contracts |
| Circle rendering and ordering ([layer](https://github.com/mwilsnd/maplibre-gl-js/commit/46f700ebd), [sort keys](https://github.com/mwilsnd/maplibre-gl-js/commit/9a2548b92)) | Reimplemented for both devices, including data-driven paint and sort keys | Keep the explicit cross-backend ordering fixture and compare remaining edge cases |
| Blending and depth ([initial](https://github.com/mwilsnd/maplibre-gl-js/commit/bb84052ca), [correction](https://github.com/mwilsnd/maplibre-gl-js/commit/52253c043)) | The same behavioral concerns are represented in luma pipelines and depth sublayers | Add shared classic/luma assertions for every pass and sublayer |
| Fill and pattern work ([fill](https://github.com/mwilsnd/maplibre-gl-js/commit/c59434151), [pattern](https://github.com/mwilsnd/maplibre-gl-js/commit/b2ffa5835)) | Solid/data-driven fill was reimplemented; background patterns work, but fill patterns remain unsupported | Port fill patterns after texture and clipping ownership are settled |
| Line rendering ([commit](https://github.com/mwilsnd/maplibre-gl-js/commit/1f90ad3b8)) | Reimplemented for the demonstrated solid, data-driven, and constant-dash cases | Compare line edge cases and shader behavior before extending patterns and gradients |
| Depth sublayers and clipping masks ([commit](https://github.com/mwilsnd/maplibre-gl-js/commit/50e77e992)) | Depth sublayers are represented; clipping masks are not yet available in context-free WebGPU | Treat clipping as the next render-pass/lifecycle milestone, not a layer-local workaround |
| Background rendering ([commit](https://github.com/mwilsnd/maplibre-gl-js/commit/2191eae1c)) | Solid and patterned backgrounds were reimplemented with shared semantic values | Compare pattern edge cases and projection behavior before parity claims |

### Authority and compatibility rule

Renderer-neutral files in `src/render` are intended to be adaptable inputs to milestone 2.1, not a parallel architecture. If Birk's contract selects different names, binding slots, object ownership, or update lifetimes, the prototype should adapt to it. The luma implementation must remain capable of consuming that contract without requiring the contract to depend on luma.

## Surface comparison

| MapLibre graphics requirement | luma core surface | Prototype evidence | Remaining evaluation gap |
| --- | --- | --- | --- |
| WebGL2 and WebGPU device initialization | `luma.createDevice`, explicit WebGL and WebGPU adapters, `Device.lost` | Explicit and automatic device selection, initialization errors, device loss, and removal during initialization | Confirm initialization policy and error types against the Phase 4.1 contract |
| Canvas and swap-chain sizing | `CanvasContext.setDrawingBufferSize` and current framebuffer access | Resize is handled by the luma backend | Exercise resize, pixel ratio, antialiasing, and context restoration across browsers |
| Frame and render-pass lifecycle | `Device.beginRenderPass`, `RenderPass.end`, `Device.submit` | One on-screen color/depth pass is implemented | Stencil clipping, offscreen passes, multisampling, render-to-texture, and pass dependency ordering |
| Backend-neutral draw description | Core render pipelines, vertex arrays, bindings, and render-pass parameters | Layer draw functions construct cached pipelines and bindings for both devices | Adapt to the Phase 2 Drawable contract and determine which translation belongs in MapLibre versus luma |
| Vertex and index buffers | `Device.createBuffer`, `Buffer.write`, vertex arrays | Existing bucket CPU arrays upload lazily without changing worker formats | Settle the Phase 4.3 dual-buffer ownership contract, revisions, partial updates, and device-loss recovery |
| Uniform buffers | Uniform buffers and buffer-range bindings | Typed, shared uniform layouts drive GLSL and WGSL paths | Adopt the Phase 2.1 UBO ABI, validate dynamic-offset behavior, and remove temporary adapter workarounds |
| Textures and samplers | `Device.createTexture`, `Device.createSampler` | Raster, background patterns, and symbol atlases demonstrate basic uploads and sampling | Immutable allocation, mipmaps, atlas updates, pixel-store semantics, compressed textures, and bounded caches |
| Pipeline and fixed-function state | Render pipelines plus render-pass parameters | Depth, blending, culling, and primitive topology are represented in cached pipelines | Complete stencil state, color masks, polygon offset, sample state, and pipeline cache invalidation |
| Shader portability | Separate GLSL ES 3.00 and WGSL shader modules | Both shader languages share uniform layouts and deterministic binding allocation | Decide whether maintained dual sources, generated WGSL, or another translation strategy is acceptable |
| Resource lifetime | Explicit `destroy` on device resources | Backend and per-bucket registries release buffers, textures, pipelines, and vertex arrays | Central accounting, device-loss reconstruction, style reload stress, and formal ownership in Drawables |
| Instanced rendering | Instance step modes and instanced draws | Available through core but not the focus of the prototype | Align with Phase 3 rather than introducing prototype-specific layouts |
| Debugging and diagnostics | luma resource identifiers, statistics, and logging | Demo logging and resource counts can expose luma work | Define stable performance counters, leak thresholds, and useful MapLibre debug integration |
| Custom layers | Raw core resources can be exposed internally | Not supported | Preserve the existing custom-layer API or design an explicit backend-neutral successor without leaking the renderer SPI |

## What the prototype currently demonstrates

- The standard `maplibre-gl` entry does not import luma packages.
- The optional `maplibre-gl/luma` entry creates a luma WebGL2 or WebGPU device with adapters passed directly to device creation.
- WebGPU initialization does not create or request a WebGL compatibility context.
- Background, fill, circle, line, raster, and an initial symbol path execute through luma core on planar Mercator maps.
- Bucket CPU arrays and worker serialization remain unchanged.
- Shared typed uniform layouts can populate both GLSL uniform blocks and WGSL bindings.
- Backend-owned buffers can be created, updated, and destroyed without a MapLibre WebGL `Context`.
- The same render fixtures exercise the luma WebGL2 and WebGPU paths.

These results demonstrate feasibility, not complete renderer parity. Terrain, globe, sky, clipping-dependent rendering, offscreen and multi-pass layers, debug rendering, and custom layers remain outside the demonstrated scope.

### Current layer coverage

| Layer family | Demonstrated behavior | Known gap |
| --- | --- | --- |
| Background | Solid color, opacity, patterns, pitch, and rotation | Globe and render-to-texture paths |
| Fill | Solid and data-driven color/opacity, outlines, antialiasing, translation, and depth sublayers | Fill patterns and clipping-dependent cases |
| Circle | Data-driven paint, feature state, sort keys, stroke, blur, translation, pitch alignment, map/viewport scale, and geometry variants | Globe, terrain, and clipping-dependent cases |
| Line | Solid and data-driven styling, blur, gaps, caps, and constant dash arrays | Pattern/gradient lines and data-driven dash arrays |
| Raster | Tile sampling, opacity, resampling, brightness, saturation, contrast, and hue rotation | Full fade/crossfade behavior and non-tile image/video/canvas sources |
| Symbol | Point-placed SDF text and SDF/bitmap icons using existing placement buffers | Line placement, complete collision/fade parity, and all symbol edge cases |
| Other families | Unsupported layers are skipped with a warning per layer ID | Heatmap, hillshade, color relief, fill extrusion, custom, sky, atmosphere, terrain, globe, and debug drawing |

### Where the code lives

| Path | Responsibility |
| --- | --- |
| `src/render/draw_functions.ts` | Internal layer-dispatch table shared by renderers |
| `src/render/renderer_backend.ts` | Internal initialization, lifecycle, capability, and loss contract |
| `src/render/upload_context.ts` | Minimal buffer-upload surface used by existing bucket arrays |
| `src/render/background_uniforms.ts` | Background values genuinely shared with classic WebGL |
| `src/luma-core/index.ts` | Optional public entry and device-selection policy |
| `src/luma-core/luma_renderer_backend.ts` | luma device, frame/pass lifecycle, uniform pools, diagnostics, and teardown |
| `src/luma-core/uniform_abi.ts` | luma-specific typed layouts, GLSL/WGSL declarations, and uniform packing |
| `src/luma-core/draw_*.ts` | Per-layer shaders, pipelines, bindings, and draw logic |
| `src/luma-core/luma_resources.ts` | Translation from MapLibre buffers/segments to luma vertex arrays and draws |
| `test/integration/luma` | Cross-device render parity, context-creation, and resource-lifetime tests |
| `demo/luma-pages` | Interactive comparison lab; it is evidence, not a parity claim |

### Temporary adapter workarounds

These are intentionally local and should be deleted when the corresponding luma release makes them unnecessary:

- luma 9.3.6 WebGPU does not preserve buffer-range objects when creating bind groups. WebGPU therefore uses a bounded pool of discrete immutable uniform buffers; WebGL2 uses aligned ranges in reusable uniform arenas.
- WebGPU requires a four-byte minimum stride for the one-byte symbol opacity attribute. `VertexBuffer.setLumaVertexBytePadding` repacks only that buffer without changing worker or bucket formats.
- luma 9.3.6 `WebGPUVertexArray.destroy()` does not update the base resource statistic. The local vertex-array wrapper invokes base teardown so leak tests measure real lifetime correctly.
- Indexed draw options differ between the luma WebGL2 and WebGPU adapters. `drawIndexed` contains the single translation point for segment offsets.
- GLSL ES 3.00 and WGSL remain separate shader sources. Typed block definitions keep their layouts and binding slots synchronized but do not solve long-term shader-source maintenance.

## Boundaries to preserve

- Keep luma imports confined to the optional entry and its chunks.
- Keep the renderer factory opaque and experimental while the evaluation is active.
- Do not expose luma resources through stable MapLibre APIs.
- Keep CPU bucket formats independent of the selected GPU backend.
- Share layout descriptions and lifecycle contracts, not accidental behavior from the legacy WebGL implementation.
- Treat the roadmap Drawable contract as authoritative when it becomes available.
- Preserve explicit device selection: automatic mode may fall back, while explicit WebGL2 and WebGPU modes must fail rather than silently switch APIs.

## Upstream candidate boundaries

The branch contains different classes of work that should not be proposed as one pull request:

| Area | Intended disposition | Review boundary |
| --- | --- | --- |
| Renderer-neutral upload and semantic values in `src/render` | Candidate design input for roadmap Phases 2 and 4 | Must remain useful to the classic renderer and adapt to milestone 2.1 without importing luma |
| Existing WebGL wrappers consuming neutral values | Small migration candidates | No rendering or public API change; existing tests and images remain authoritative |
| `RendererBackend` lifecycle seam | Phase 4 design input | Keep internal until lifecycle, loss, RTT, clipping, and custom-layer requirements are agreed |
| `src/luma-core` and `maplibre-gl/luma` | Phase 5 evaluation code | Keep optional and experimental; do not make upstream infrastructure depend on it |
| Demo and GitHub Pages workflow | Review aid | Present feasibility and gaps accurately; do not imply renderer parity or adoption |

An upstream PR should satisfy all of these guardrails:

1. It is useful without adopting luma and does not add luma to the default bundle or declarations.
2. It preserves the classic renderer's behavior and keeps public renderer internals opaque.
3. It states which roadmap phase and milestone contract it serves.
4. It identifies the corresponding behavior in Mark's branch and whether that behavior is retained, deferred, or intentionally changed.
5. It contains focused ownership, destruction, and render-parity tests appropriate to its scope.
6. It is small enough to rework or discard if the authoritative Drawable contract differs.

## Proposed extraction order

1. **Initialization invariant — demonstrated:** WebGPU initialization is independent of any WebGL context and enforced by a browser test.
2. **Renderer-neutral upload seam — demonstrated:** bucket uploads can target backend-owned resources without requiring a MapLibre WebGL `Context`.
3. **UBO data contract — in evaluation:** luma-local typed layouts generate matching GLSL and WGSL declarations without making renderer-neutral code depend on luma.
4. **Drawable bridge — intentionally deferred:** adapt the experimental draw table only after the authoritative milestone 2.1 contract is available.
5. **Render-pass contract:** align frame lifecycle, stencil clipping, and render-to-texture with Phase 4.2, using Mark's depth and clipping work as a behavioral reference.
6. **Dual resource ownership:** evolve the upload seam into Phase 4.3 buffer, texture, revision, destruction, and device-loss infrastructure.
7. **Layer sequence:** validate background, fill, circle, and line in the Phase 4.4 through 4.7 order before proposing later layer work.

Each extraction should be reviewable and useful without requiring MapLibre to adopt luma. Luma-specific code should remain in the optional entry until the Phase 5 evaluation reaches an explicit adopt, partially adopt, or retain-direct-backends decision.

## Porting another layer

A layer port should be a small vertical slice, not a second rendering architecture. Use this checklist:

1. Record classic behavior and compare the relevant code and fixtures with Mark's branch before changing anything.
2. Reuse existing worker output and bucket CPU arrays. Add a renderer-neutral upload hook only when more than one backend needs it.
3. Keep the uniform schema, packing, shaders, binding allocation, and pipeline cache in `src/luma-core` unless the classic renderer consumes the same semantic value helper.
4. Provide both GLSL ES 3.00 and WGSL from the same typed uniform-block definitions.
5. Include every pipeline-affecting property in the cache key and every segment offset in the vertex-array key.
6. Register backend-global resources with `LumaRendererBackend` and tile-scoped resources with `Tile.registerBackendResource`. Verify replacement and destruction paths.
7. Warn once and skip behavior that the tranche does not implement; do not silently route it through WebGL.
8. Add the same fixture for luma WebGL2 and WebGPU, compare it with the existing expected image or classic renderer, and add a focused lifecycle/resource test where ownership changed.
9. Re-run the WebGPU no-WebGL-context invariant and confirm the normal entry still builds without resolving luma.

Before calling a layer complete, cover literal and data-driven values, transitions, feature/global state where applicable, opaque/translucent passes, ordering, translation/pitch behavior, resize, style reload, tile unload, and device teardown.

## Phase 5 decision criteria

An adoption recommendation should be based on measured evidence:

- reduction in duplicated WebGL2 and WebGPU lifecycle, resource, binding, and pipeline code;
- no loss of MapLibre-required state control or debugging visibility;
- render parity against shared fixtures and thresholds;
- bounded resource counts under navigation, feature-state changes, style reload, and resize;
- acceptable bundle cost with zero luma cost for the default entry;
- competitive CPU frame time, GPU time, allocation rate, and startup time;
- a viable maintenance story for GLSL and WGSL;
- clear ownership of adapter bugs and a tested path for device loss and browser differences.

Until those criteria are satisfied, the appropriate outcome remains an evaluation rather than an architectural commitment.
