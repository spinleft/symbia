//! Platform boundary of the anonymous GPUI reader.
use super::Reader;
use gpui::{App, Context, Window};
use symbia_client::{ChangePage, Endpoint, Failure, Page, Route};

#[cfg(target_family = "wasm")]
use wasm_bindgen::{JsCast, JsValue, closure::Closure};
#[cfg(target_family = "wasm")]
fn window() -> web_sys::Window {
    web_sys::window().expect("website window")
}
#[cfg(target_family = "wasm")]
pub fn send(name: &str) {
    if let Ok(event) = web_sys::Event::new(name) {
        let _ = window().dispatch_event(&event);
    }
}

pub fn navigate(_path: &str) {
    #[cfg(target_family = "wasm")]
    if let Ok(history) = window().history() {
        let _ = history.push_state_with_url(&JsValue::NULL, "", Some(_path));
    }
}

pub fn rollback() -> bool {
    #[cfg(target_family = "wasm")]
    if let Ok(history) = window().history() {
        return history.back().is_ok();
    }
    false
}
pub fn connect(_cx: &mut Context<Reader>) {
    #[cfg(target_family = "wasm")]
    {
        let mut app = _cx.to_async();
        let view = _cx.weak_entity();
        let listener = Closure::wrap(Box::new(move || {
            let _ = view.update(&mut app, |reader, cx| {
                if let Ok(path) = window().location().href()
                    && let Some((_, location)) = Endpoint::parse(&path)
                {
                    reader.state.restore(location);
                    reader.load(cx);
                } else {
                    let _ = window().location().reload();
                }
            });
        }) as Box<dyn FnMut()>);
        if window()
            .add_event_listener_with_callback("popstate", listener.as_ref().unchecked_ref())
            .is_ok()
        {
            // A browser GPUI instance owns exactly one window for the document lifetime.
            listener.forget();
        }
        let mut app = _cx.to_async();
        let view = _cx.weak_entity();
        let purge = Closure::wrap(Box::new(move || {
            let _ = view.update(&mut app, |reader, cx| reader.dismiss_private(cx));
        }) as Box<dyn FnMut()>);
        if let Some(doc) = window().document() {
            let callback = purge.as_ref().unchecked_ref();
            let _ = doc.add_event_listener_with_callback("visibilitychange", callback);
            let _ = window().add_event_listener_with_callback("storage", callback);
            let _ = window().add_event_listener_with_callback("pagehide", callback);
            purge.forget();
        }
    }
}
pub fn ready(_window: &mut Window) {
    #[cfg(target_family = "wasm")]
    _window.on_next_frame(|window, _| window.on_next_frame(|_, _| send("symbia:paint")));
}

pub fn read_setting(key: &str) -> Option<String> {
    #[cfg(target_family = "wasm")]
    return window().local_storage().ok()??.get_item(key).ok()?;
    #[cfg(not(target_family = "wasm"))]
    std::env::var(key.replace('-', "_").to_uppercase()).ok()
}
pub fn save_setting(_key: &str, _value: &str) {
    #[cfg(target_family = "wasm")]
    if let Ok(Some(storage)) = window().local_storage() {
        let _ = storage.set_item(_key, _value);
    }
}

pub fn visible() -> bool {
    #[cfg(target_family = "wasm")]
    return window().document().is_some_and(|doc| !doc.hidden());
    #[cfg(not(target_family = "wasm"))]
    true
}
pub fn reduced_motion() -> bool {
    #[cfg(target_family = "wasm")]
    return window()
        .match_media("(prefers-reduced-motion: reduce)")
        .ok()
        .flatten()
        .is_some_and(|m| m.matches());
    #[cfg(not(target_family = "wasm"))]
    {
        read_setting("symbia-reduced-motion").as_deref() == Some("true")
    }
}
pub fn open(app: &mut App, url: String) {
    #[cfg(target_family = "wasm")]
    {
        let _ = app;
        let _ = window().location().assign(&url);
    }
    #[cfg(not(target_family = "wasm"))]
    app.open_url(&url);
}

#[derive(Clone)]
pub struct Transport {
    pub(super) api: Endpoint,
    #[cfg(not(target_family = "wasm"))]
    pub(super) runtime: std::sync::Arc<tokio::runtime::Runtime>,
}
impl Transport {
    pub fn new(api: Endpoint) -> Self {
        Self {
            api,
            #[cfg(not(target_family = "wasm"))]
            runtime: std::sync::Arc::new(
                tokio::runtime::Builder::new_multi_thread()
                    .worker_threads(2)
                    .enable_all()
                    .build()
                    .expect("network workers"),
            ),
        }
    }
    pub fn absolute(&self, path: &str) -> Option<String> {
        self.api.absolute(path)
    }
    pub async fn page(&self, route: Route) -> Result<Page, Failure> {
        #[cfg(not(target_family = "wasm"))]
        {
            let api = self.api.clone();
            let task = self.runtime.spawn(async move { api.fetch(&route).await });
            struct Abort(tokio::task::AbortHandle);
            impl Drop for Abort {
                fn drop(&mut self) {
                    self.0.abort();
                }
            }
            let _cancel = Abort(task.abort_handle());
            task.await.map_err(|_| Failure::Network)?
        }
        #[cfg(target_family = "wasm")]
        self.api.fetch(&route).await
    }
    pub async fn poll(
        &self,
        cursor: String,
        instance: Option<String>,
    ) -> Result<ChangePage, Failure> {
        #[cfg(not(target_family = "wasm"))]
        {
            let api = self.api.clone();
            self.runtime
                .spawn(async move { api.changes(&cursor, instance.as_deref()).await })
                .await
                .map_err(|_| Failure::Network)?
        }
        #[cfg(target_family = "wasm")]
        self.api.changes(&cursor, instance.as_deref()).await
    }
}
