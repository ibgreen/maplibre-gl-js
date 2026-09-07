/**
 * luma.gl 9.4's canvas-context declarations use the current WebGPU output
 * configuration type. TypeScript's native-preview DOM library has not exposed
 * that name yet, although it does expose the constituent WebGPU types.
 */
interface GPUCanvasConfigurationOut extends Required<Omit<GPUCanvasConfiguration, 'toneMapping'>> {
    viewFormats: GPUTextureFormat[];
    toneMapping?: GPUCanvasToneMapping;
}
