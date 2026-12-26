//! Open a non-focused test window, load real anonymous data and verify that
//! two native frames draw after the actual rows arrive.
use gpui::{AppContext, Bounds, WindowBounds, WindowOptions, px, size};
use std::{cell::Cell, rc::Rc, time::Duration};
use symbia_client::Endpoint;
use symbia_ui::Reader;

fn main() {
    let address = std::env::args()
        .nth(1)
        .unwrap_or_else(|| "http://127.0.0.1:3320/".to_owned());
    let (api, location) = Endpoint::parse(&address).expect("valid test URL");
    let painted = Rc::new(Cell::new(false));
    let result = painted.clone();
    gpui_platform::application()
        .with_quit_mode(gpui::QuitMode::LastWindowClosed)
        .run(move |cx| {
            let bounds = Bounds::centered(None, size(px(1000.), px(700.)), cx);
            let opening = cx.open_window(
                WindowOptions {
                    window_bounds: Some(WindowBounds::Windowed(bounds)),
                    focus: false,
                    show: false,
                    ..Default::default()
                },
                move |w, cx| {
                    let reader = cx.new(|cx| Reader::new(api, location, w, cx));
                    w.observe(&reader, cx, move |reader, w, cx| {
                        if let Some(count) = reader.read(cx).visible_rows() {
                            println!("Anonymous data loaded, drawing {count} rows.");
                            w.draw(cx).clear(cx);
                            w.draw(cx).clear(cx);
                            result.set(true);
                            w.remove_window();
                        }
                    })
                    .detach();
                    reader
                },
            );
            cx.spawn(async move |cx| {
                if opening.await.is_err() {
                    cx.update(|cx| cx.quit());
                }
                cx.background_executor()
                    .timer(Duration::from_secs(20))
                    .await;
                cx.update(|cx| cx.quit());
            })
            .detach();
        });
    assert!(painted.get(), "GPUI did not draw the loaded view");
    println!("Native public reader loaded data and reached its second frame.");
}
