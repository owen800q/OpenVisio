//! The web view inside the Rune window: WebView2 on Windows, WKWebView on macOS.

use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use rune::{AppHandle, NativeView};
use wry::dpi::{LogicalPosition, LogicalSize};
use wry::{NewWindowResponse, PageLoadEvent, Rect, WebContext, WebView, WebViewBuilder};

use crate::Desk;
use crate::address;

/// What the page sends once it has drawn itself.
pub const DRAWN: &str = "drawn";

/// Gives the page a way to hand over a finished file, so saving asks where to put it,
/// and reports the page's first picture. A page that is not the editor has no `#root`.
const BRIDGE: &str = "window.openvisioDesktop = {
  save(name, data) { window.ipc.postMessage(JSON.stringify({ name, data })); }
};
(function wait() {
  const root = document.getElementById('root');
  const drawn = root ? root.childElementCount > 0 : document.readyState === 'complete';
  if (!drawn) return requestAnimationFrame(wait);
  requestAnimationFrame(() => requestAnimationFrame(() => window.ipc.postMessage('drawn')));
})();";

pub struct Web {
    view: WebView,
    /// The server the page may stay on; read by the navigation handler.
    server: Arc<Mutex<String>>,
    _context: WebContext,
}

fn rect(size: (f32, f32)) -> Rect {
    Rect {
        position: LogicalPosition::new(0.0, 0.0).into(),
        size: LogicalSize::new(f64::from(size.0.max(1.0)), f64::from(size.1.max(1.0))).into(),
    }
}

/// Where WebView2 keeps the page's storage. macOS chooses its own place.
fn storage() -> Option<PathBuf> {
    std::env::var_os("LOCALAPPDATA").map(|dir| PathBuf::from(dir).join("OpenVisio").join("WebView"))
}

fn open_outside(app: &AppHandle<Desk>, link: String) {
    app.update(move |_: &mut Desk, tx| {
        // Only http, https and mailto links are accepted here.
        let _ = tx.open_url(&link);
    });
}

impl Web {
    /// Builds the web view inside `slot`, which must already be in a window.
    pub fn open(slot: &NativeView, size: (f32, f32), server: &str, page: &str, app: AppHandle<Desk>) -> Result<Self, String> {
        let allowed = Arc::new(Mutex::new(server.to_string()));
        let mut context = WebContext::new(storage());
        let (stay, elsewhere, popup, loaded, files) = (allowed.clone(), app.clone(), app.clone(), app.clone(), app);
        let [_, red, green, blue] = crate::view::PAGE.to_be_bytes();
        let sender = allowed.clone();
        let view = WebViewBuilder::new_with_web_context(&mut context)
            .with_url(page)
            .with_bounds(rect(size))
            .with_background_color((red, green, blue, 255))
            .with_focused(true)
            .with_clipboard(true)
            .with_accept_first_mouse(true)
            .with_initialization_script_for_main_only(BRIDGE, true)
            .with_navigation_handler(move |link| {
                let stays = address::stays_on(&stay.lock().unwrap(), &link);
                if !stays {
                    open_outside(&elsewhere, link);
                }
                stays
            })
            .with_new_window_req_handler(move |link, _| {
                open_outside(&popup, link);
                NewWindowResponse::Deny
            })
            .with_on_page_load_handler(move |event, _| {
                if matches!(event, PageLoadEvent::Finished) {
                    loaded.update(|s: &mut Desk, _| s.loaded());
                }
            })
            .with_ipc_handler(move |request| {
                if !address::stays_on(&sender.lock().unwrap(), &request.uri().to_string()) {
                    return;
                }
                let message = request.into_body();
                files.update(move |s: &mut Desk, tx| s.receive(&message, tx));
            })
            .build_as_child(slot)
            .map_err(|error| error.to_string())?;
        Ok(Self { view, server: allowed, _context: context })
    }

    pub fn go(&self, server: &str, page: &str) -> Result<(), String> {
        *self.server.lock().unwrap() = server.to_string();
        self.view.load_url(page).map_err(|error| error.to_string())
    }

    /// Rune resizes the view's frame; on Windows the page inside has to be told as well.
    pub fn fit(&self, size: (f32, f32)) {
        let _ = self.view.set_bounds(rect(size));
    }
}
