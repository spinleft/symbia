# Web fonts

- [IBM Plex Sans Regular](https://github.com/IBM/plex/tree/v6.4.0/IBM-Plex-Sans/fonts/complete/ttf) v6.4.0 is the fallback family requested by GPUI 0.3.0. See [OFL.txt](OFL.txt).
- [Noto Sans SC](https://github.com/google/fonts/tree/main/ofl/notosanssc) is a subset of the variable TTF, instantiated at weight 420 with HarfBuzz via subset-font 2.10.0. The input SHA-256 is `a3041811a78c361b1de50f953c805e0244951c21c5bd412f7232ef0d899af0da`. The subset retains the upstream family name `Noto Sans SC Thin` in the name table. See [NotoSansSC-OFL.txt](NotoSansSC-OFL.txt).
- The subset covers the common GB 2312 level-one Han characters, ASCII, punctuation and extra glyphs from the UI. Missing CJK characters and emoji use the GPUI browser Canvas fallback.

Both are bundled with the WASM application and served from the same origin. No user-provided text is sent to a font service. The native application uses installed fonts.
