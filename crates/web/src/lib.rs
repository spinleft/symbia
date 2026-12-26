#![cfg(target_family = "wasm")]
use gpui_platform_web::{CanvasFontFallback, WebBackendPreference, WebPlatform};
use std::rc::Rc;
use wasm_bindgen::prelude::*;

#[wasm_bindgen]
pub fn launch() -> Result<(), JsValue> {
    let browser = web_sys::window().ok_or("window")?.location();
    // Private routes never become public history entries in the Rust client.
    // The workspace bootstrap reads only the current URL after first paint.
    let url = if matches!(
        browser.pathname()?.trim_end_matches('/'),
        "/new"
            | "/ask"
            | "/saved"
            | "/attempts"
            | "/experiences"
            | "/proposals"
            | "/agent"
            | "/automations"
            | "/notifications"
            | "/settings"
            | "/admin"
    ) {
        format!("{}/", browser.origin()?)
    } else {
        browser.href()?
    };
    let (api, location) = symbia_client::Endpoint::parse(&url).ok_or("unsupported page")?;
    gpui_platform::web_init();
    // single_threaded_web() defaults to emoji-only fallback. Use its underlying
    // single-threaded constructor to include the browser's Chinese system fonts.
    let platform = WebPlatform::new_with_backend_and_font_fallback(
        false,
        WebBackendPreference::Auto,
        CanvasFontFallback::EmojiAndCjk,
    );
    let app = gpui::Application::with_platform(Rc::new(platform));
    symbia_ui::launch(app, api, location);
    Ok(())
}
