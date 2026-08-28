/** @internal Classic uniform binding placeholders for the luma-only build. */
class UnsupportedUniform {
    set(_value: unknown): void {}
}

export const Uniform1f: typeof UnsupportedUniform = UnsupportedUniform;
export const Uniform1i: typeof UnsupportedUniform = UnsupportedUniform;
export const Uniform2f: typeof UnsupportedUniform = UnsupportedUniform;
export const Uniform3f: typeof UnsupportedUniform = UnsupportedUniform;
export const Uniform4f: typeof UnsupportedUniform = UnsupportedUniform;
export const UniformColor: typeof UnsupportedUniform = UnsupportedUniform;
