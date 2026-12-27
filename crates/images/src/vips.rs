//! Small, dynamically bound subset of the libvips 8.18.8 C API.
//! ABI references: https://github.com/libvips/libvips/tree/v8.18.8/libvips/include/vips
//! Only call typed in-memory loaders. Never pass a filename, loader name or
//! option string from the request to libvips.
use super::{Format, MAX_BYTES, Problem, Result, invalid};
use libloading::Library;
use std::{
    ffi::{c_char, c_int, c_void},
    path::PathBuf,
    ptr,
    sync::LazyLock,
};

type Raw = *mut c_void;
type Load = unsafe extern "C" fn(*const u8, usize, *mut Raw, ...) -> c_int;
type Unary = unsafe extern "C" fn(Raw, *mut Raw, ...) -> c_int;
type WithInt = unsafe extern "C" fn(Raw, *mut Raw, c_int, ...) -> c_int;
type Field = unsafe extern "C" fn(Raw) -> c_int;
type Release = unsafe extern "C" fn(Raw);
const END: *const c_char = ptr::null();
const FAIL_ON_ERROR: c_int = 2;
const SRGB: c_int = 22;
const CMYK: c_int = 15;
const RGB16: c_int = 25;
const GREY16: c_int = 26;

// The single process-lifetime library owner keeps all symbol pointers valid.
// Do not unload a library with active GLib workers, even during shutdown.
struct Vips {
    _library: Library,
    jpeg: Load,
    png: Load,
    webp: Load,
    width: Field,
    height: Field,
    pages: Field,
    format: Field,
    alpha: Field,
    interpretation: Field,
    typeof_: unsafe extern "C" fn(Raw, *const c_char) -> usize,
    profile: unsafe extern "C" fn(Raw, *mut Raw, *const c_char, ...) -> c_int,
    resize: unsafe extern "C" fn(Raw, *mut Raw, f64, ...) -> c_int,
    save: unsafe extern "C" fn(Raw, *mut Raw, *mut usize, ...) -> c_int,
    autorot: Unary,
    premultiply: Unary,
    unpremultiply: Unary,
    cast: WithInt,
    colourspace: WithInt,
    unref: Release,
    free: Release,
    clear: unsafe extern "C" fn(),
}

static CODEC: LazyLock<Option<Vips>> = LazyLock::new(Vips::load);

impl Vips {
    fn load() -> Option<Self> {
        let path = PathBuf::from(std::env::var_os("SYMBIA_VIPS_LIBRARY")?);
        if !path.is_absolute() || !path.is_file() {
            return None;
        }
        let path = path.canonicalize().ok()?;
        // SAFETY: the path is explicit operator configuration and must name
        // a trusted libvips binary, never a user- or upload-controlled file.
        // Symbol declarations follow the C headers for the checked release.
        unsafe {
            #[cfg(windows)]
            let library: Library = {
                use libloading::os::windows::{
                    LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR, LOAD_LIBRARY_SEARCH_SYSTEM32,
                    Library as WinLibrary,
                };
                WinLibrary::load_with_flags(
                    path,
                    LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR | LOAD_LIBRARY_SEARCH_SYSTEM32,
                )
                .ok()?
                .into()
            };
            #[cfg(not(windows))]
            let library = Library::new(path).ok()?;
            macro_rules! symbol {
                ($name:literal) => {
                    *library.get(concat!($name, "\0").as_bytes()).ok()?
                };
            }
            let version: unsafe extern "C" fn(c_int) -> c_int = symbol!("vips_version");
            if (version(0), version(1), version(2)) != (8, 18, 8) {
                return None;
            }
            let init: unsafe extern "C" fn(*const c_char) -> c_int = symbol!("vips_init");
            let cache: unsafe extern "C" fn(c_int) = symbol!("vips_cache_set_max");
            let vips = Vips {
                jpeg: symbol!("vips_jpegload_buffer"),
                png: symbol!("vips_pngload_buffer"),
                webp: symbol!("vips_webpload_buffer"),
                width: symbol!("vips_image_get_width"),
                height: symbol!("vips_image_get_height"),
                pages: symbol!("vips_image_get_n_pages"),
                format: symbol!("vips_image_get_format"),
                alpha: symbol!("vips_image_hasalpha"),
                interpretation: symbol!("vips_image_get_interpretation"),
                typeof_: symbol!("vips_image_get_typeof"),
                profile: symbol!("vips_icc_transform"),
                resize: symbol!("vips_resize"),
                save: symbol!("vips_webpsave_buffer"),
                autorot: symbol!("vips_autorot"),
                premultiply: symbol!("vips_premultiply"),
                unpremultiply: symbol!("vips_unpremultiply"),
                cast: symbol!("vips_cast"),
                colourspace: symbol!("vips_colourspace"),
                unref: symbol!("g_object_unref"),
                free: symbol!("g_free"),
                clear: symbol!("vips_error_clear"),
                _library: library,
            };
            if init(c"symbia".as_ptr()) != 0 {
                return None;
            }
            // Loading from Rust-owned buffers must never outlive the request.
            cache(0);
            Some(vips)
        }
    }
}

struct Owned(Raw, Release);
impl Drop for Owned {
    fn drop(&mut self) {
        // SAFETY: each successfully allocated image has one owned reference.
        // Save buffers use g_free, images use g_object_unref.
        unsafe {
            (self.1)(self.0);
        }
    }
}

// A stored WebP is part of the idempotency signature. Preserve the original
// output for every previously accepted upload, but give larger inputs a 4K
// long edge. The pixel cap applies before any reduction at decode time.
fn output_edge(width: i32, height: i32, bytes: usize) -> Result<i32> {
    let pixels = i64::from(width) * i64::from(height);
    if width <= 0 || height <= 0 || pixels > 8192 * 4320 {
        return Err(invalid());
    }
    Ok(if pixels > 16_000_000 || bytes > 1_572_864 {
        3840
    } else {
        1920
    })
}

pub(super) fn encode(bytes: &[u8], kind: Format) -> Result<Vec<u8>> {
    // A detailed 4K WebP can be larger than the incoming file. Retry at
    // the lower resolution rather than rejecting a valid source image.
    match encode_at_most(bytes, kind, 3840) {
        Err(problem) if problem.status == 413 => encode_at_most(bytes, kind, 1920),
        result => result,
    }
}

fn encode_at_most(bytes: &[u8], kind: Format, max_edge: i32) -> Result<Vec<u8>> {
    let v = CODEC
        .as_ref()
        .ok_or_else(|| Problem::new(503, "Image uploads require a verified libvips build"))?;
    let loader = match kind {
        Format::Jpeg => v.jpeg,
        Format::Png => v.png,
        Format::Webp => v.webp,
    };
    // SAFETY: every pipeline value is a live image owned by this scope.
    // bytes stays live through the final lazy evaluation, and all C option
    // lists are typed constants terminated by a null pointer.
    unsafe {
        macro_rules! image {
            ($f:expr, $arg:expr $(,$opt:expr)*)=>{{
                let mut raw=ptr::null_mut();
                if ($f)($arg,&mut raw,$($opt,)*END)!=0 || raw.is_null(){(v.clear)();return Err(invalid());}
                Owned(raw,v.unref)
            }}
        }
        macro_rules! load {
            ($($opt:expr),*)=>{{
                let mut raw=ptr::null_mut();
                if loader(bytes.as_ptr(),bytes.len(),&mut raw,c"fail_on".as_ptr(),FAIL_ON_ERROR,$($opt,)*END)!=0 || raw.is_null(){
                    (v.clear)();return Err(invalid());
                }
                Owned(raw,v.unref)
            }}
        }
        let mut input = load!();
        let width = (v.width)(input.0);
        let height = (v.height)(input.0);
        let edge = output_edge(width, height, bytes.len())?.min(max_edge);
        if (v.pages)(input.0) > 1 {
            return Err(invalid());
        }
        let shrink = f64::from(width.max(height)) / f64::from(edge);
        if kind == Format::Jpeg && shrink >= 2.0 {
            let mut factor = if shrink >= 8.0 {
                8
            } else if shrink >= 4.0 {
                4
            } else {
                2
            };
            if shrink as i32 == factor {
                factor /= 2;
            }
            if factor > 1 {
                input = load!(c"shrink".as_ptr(), factor);
            }
        } else if kind == Format::Webp && shrink > 1.0 {
            input = load!(c"scale".as_ptr(), 1.0 / shrink);
        }
        let space = (v.interpretation)(input.0);
        let embedded = (v.typeof_)(input.0, c"icc-profile-data".as_ptr()) != 0;
        if embedded && space != GREY16 {
            let profile = if space == RGB16 { c"p3" } else { c"srgb" };
            input = image!(
                v.profile,
                input.0,
                profile.as_ptr(),
                c"embedded".as_ptr(),
                1i32,
                c"depth".as_ptr(),
                if space == RGB16 { 16i32 } else { 8i32 },
                c"intent".as_ptr(),
                0i32
            );
        } else if space == CMYK {
            input = image!(
                v.profile,
                input.0,
                c"srgb".as_ptr(),
                c"input_profile".as_ptr(),
                c"cmyk".as_ptr(),
                c"intent".as_ptr(),
                0i32
            );
        }
        let width = (v.width)(input.0);
        let height = (v.height)(input.0);
        let scale = f64::from(width.max(height)) / f64::from(edge);
        let alpha = scale > 1.0 && (v.alpha)(input.0) != 0;
        let format = (v.format)(input.0);
        if alpha {
            input = image!(v.premultiply, input.0);
            input = image!(v.cast, input.0, format);
        }
        if scale > 1.0 {
            input = image!(
                v.resize,
                input.0,
                1.0 / scale.min(width.into()),
                c"vscale".as_ptr(),
                1.0 / scale.min(height.into())
            );
        }
        input = image!(v.autorot, input.0);
        if alpha {
            input = image!(v.unpremultiply, input.0);
            input = image!(v.cast, input.0, format);
        }
        if embedded && space == RGB16 {
            input = image!(
                v.profile,
                input.0,
                c"srgb".as_ptr(),
                c"input_profile".as_ptr(),
                c"p3".as_ptr(),
                c"intent".as_ptr(),
                0i32
            );
        }
        if (v.interpretation)(input.0) != SRGB {
            input = image!(v.colourspace, input.0, SRGB);
        }
        if (v.width)(input.0) > edge || (v.height)(input.0) > edge {
            return Err(invalid());
        }
        let mut bytes = ptr::null_mut();
        let mut size = 0usize;
        if (v.save)(
            input.0,
            &mut bytes,
            &mut size,
            c"keep".as_ptr(),
            0i32,
            c"Q".as_ptr(),
            86i32,
            c"effort".as_ptr(),
            4i32,
            END,
        ) != 0
            || bytes.is_null()
        {
            (v.clear)();
            return Err(invalid());
        }
        let buffer = Owned(bytes, v.free);
        if size == 0 {
            return Err(invalid());
        }
        if size > MAX_BYTES {
            return Err(Problem::new(413, "Encoded image too large"));
        }
        Ok(std::slice::from_raw_parts(buffer.0.cast::<u8>(), size).to_vec())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn handles_8k_in_either_orientation_before_downsampling() {
        assert_eq!(output_edge(8192, 4320, 1024).unwrap(), 3840);
        assert_eq!(output_edge(4320, 8192, 1024).unwrap(), 3840);
        assert_eq!(output_edge(4000, 4000, MAX_BYTES).unwrap(), 3840);
        assert_eq!(output_edge(4000, 4000, 1024).unwrap(), 1920);
        for (w, h) in [(8192, 4321), (0, 256), (1, -1), (i32::MAX, i32::MAX)] {
            assert_eq!(output_edge(w, h, 1024).unwrap_err().status, 422);
        }
    }
}
