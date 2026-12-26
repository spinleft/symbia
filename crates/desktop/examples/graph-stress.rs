// The optional probe is compiled with cargo rustc --cfg graph_readback and
// gpui_platform/test-support. Production desktop builds need neither.
#[allow(unexpected_cfgs)]
fn main() {
    #[cfg(graph_readback)]
    fn pixels(window: &gpui::Window) -> u64 {
        let image = window.render_to_image().expect("GPUI offscreen render");
        let (width, height) = image.dimensions();
        let size = window.viewport_size();
        let scale = window.scale_factor();
        assert_eq!(width, (f32::from(size.width) * scale).round() as u32);
        assert_eq!(height, (f32::from(size.height) * scale).round() as u32);
        // Sample the rendered frame without retaining or exporting any pixels.
        image
            .as_raw()
            .chunks_exact(4)
            .step_by(503)
            .fold(0_u64, |acc, pixel| {
                acc.rotate_left(7) ^ u32::from_le_bytes(pixel.try_into().unwrap()) as u64
            })
    }
    #[cfg(graph_readback)]
    let readback = Some(pixels as fn(&gpui::Window) -> u64);
    #[cfg(not(graph_readback))]
    let readback = None;
    symbia_ui::graph_stress(gpui_platform::application(), readback);
}
