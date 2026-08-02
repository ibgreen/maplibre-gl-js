# luma.gl renderer evaluation

## Status and purpose

This document records an experimental evaluation of `@luma.gl/core` as a shared WebGL2 and WebGPU implementation layer for MapLibre GL JS. It is not an adoption proposal and does not replace the graphics modernization roadmap in [issue #7640](https://github.com/maplibre/maplibre-gl-js/issues/7640).

The prototype is best understood as early evidence for roadmap Phase 5.1, **Surface Comparison and Prototype**. Its backend-neutral upload and uniform work may also inform Phase 2, **Drawable Rendering Architecture**, and Phase 4, **WebGPU Backend**.

The evaluation uses the backend-neutral luma `Device` API from `@luma.gl/core`. It does not use `@luma.gl/engine`. The `@luma.gl/webgl` and `@luma.gl/webgpu` packages are loaded only by the optional `maplibre-gl/luma` entry to supply device adapters.

## Relationship to the graphics modernization roadmap

The intended order of work remains:

1. Modernize the WebGL2 renderer and shaders.
2. Introduce Drawables and uniform-buffer infrastructure.
3. Add instanced rendering where it is beneficial.
4. Establish a direct WebGPU backend with explicit lifecycle and resource ownership.
5. Evaluate whether luma can share enough of the two backend implementations to justify adoption.

This prototype deliberately runs ahead of that sequence to answer specific Phase 5 questions. Work extracted from it should use the terminology and contracts selected by the earlier roadmap phases. In particular, the experimental `DrawFunctions` seam should converge with the planned Drawable architecture rather than become a competing public renderer SPI.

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

## Boundaries to preserve

- Keep luma imports confined to the optional entry and its chunks.
- Keep the renderer factory opaque and experimental while the evaluation is active.
- Do not expose luma resources through stable MapLibre APIs.
- Keep CPU bucket formats independent of the selected GPU backend.
- Share layout descriptions and lifecycle contracts, not accidental behavior from the legacy WebGL implementation.
- Treat the roadmap Drawable contract as authoritative when it becomes available.
- Preserve explicit device selection: automatic mode may fall back, while explicit WebGL2 and WebGPU modes must fail rather than silently switch APIs.

## Proposed extraction order

1. **Initialization invariant:** make WebGPU initialization independent of any WebGL context and enforce this in a browser test.
2. **Drawable bridge:** translate the experimental draw table into the Phase 2 Drawable contract, starting with background.
3. **Shared UBO ABI:** connect the prototype's typed uniform layouts to the Phase 2.1 WebGL2 UBO implementation.
4. **Render-pass contract:** align frame lifecycle, stencil clipping, and render-to-texture with Phase 4.2.
5. **Dual resource ownership:** evolve the upload seam into Phase 4.3 buffer, texture, revision, and destruction infrastructure.
6. **Layer sequence:** validate background, fill, circle, and line in the Phase 4.4 through 4.7 order before proposing later layer work.

Each extraction should be reviewable and useful without requiring MapLibre to adopt luma. Luma-specific code should remain in the optional entry until the Phase 5 evaluation reaches an explicit adopt, partially adopt, or retain-direct-backends decision.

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
