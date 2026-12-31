//! OpenVisio as a desktop app: a Rune window around the web editor.
//!
//! The app runs the OpenVisio server inside itself, for this computer only, and
//! shows its page in the system's web view. The page keeps the drawing in
//! progress and its settings under the address it is served from, so that
//! address (`PORT`) must stay the same from one start to the next.
//!
//! Sharing needs a server other people can reach, so the strip at the top can
//! switch the window to a team's OpenVisio server instead.

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod address;
mod view;
#[cfg(any(windows, target_os = "macos"))]
mod web;
/// Linux has no web view that Rune can hold yet, so there the window only says so.
#[cfg(not(any(windows, target_os = "macos")))]
#[path = "web_missing.rs"]
mod web;

use std::net::TcpListener;
use std::time::Duration;

use base64::Engine;
use rune::prefs::Prefs;
use rune::{App, AppHandle, AppSpec, FileDialogOptions, NativeView, TextEdit, Tx};

use address::Target;
use web::Web;

const APP_ID: &str = "io.github.owen800q.openvisio";
/// Never change this: drawings in progress are stored under this address.
const PORT: u16 = 28417;
const SERVER_KEY: &str = "team-server";

/// The dialog that asks for a team server.
pub struct Dialog {
    address: TextEdit,
    error: Option<String>,
    checking: bool,
}

pub struct Desk {
    app: Option<AppHandle<Desk>>,
    prefs: Prefs,
    slot: NativeView,
    size: (f32, f32),
    web: Option<Web>,
    /// The page has drawn itself. Until then its view stays out of sight, because
    /// an empty one shows as a black or white area.
    shown: bool,
    /// Opening takes long enough to say so.
    slow: bool,
    /// What the window shows; a team server when `team` is true.
    target: Target,
    team: bool,
    dialog: Option<Dialog>,
    /// Counts dialogs, so a slow check cannot answer a later one.
    asked: u32,
    notice: Option<String>,
    notices: u32,
    /// The editor cannot be shown at all.
    failure: Option<String>,
}

fn this_computer() -> Target {
    let server = format!("http://127.0.0.1:{PORT}");
    Target { page: format!("{server}/"), server }
}

#[derive(serde::Deserialize)]
struct SavedFile {
    name: String,
    /// The bytes, in base64.
    data: String,
}

/// A page-supplied name without folders or characters Windows refuses.
fn file_name(name: &str) -> String {
    let clean: String = name.chars().map(|c| if c.is_control() || "/\\:*?\"<>|".contains(c) { '-' } else { c }).collect();
    let clean = clean.trim().trim_start_matches('.').to_string();
    if clean.is_empty() { "drawing.vsdx".into() } else { clean }
}

impl Desk {
    fn new(prefs: Prefs, failure: Option<String>) -> Self {
        Self {
            app: None,
            prefs,
            slot: NativeView::new(),
            size: (0.0, 0.0),
            web: None,
            shown: false,
            slow: false,
            target: this_computer(),
            team: false,
            dialog: None,
            asked: 0,
            notice: None,
            notices: 0,
            failure,
        }
    }

    /// Runs `f` on this state after `wait`.
    fn later(&self, wait: Duration, f: impl FnOnce(&mut Desk, &mut Tx) + Send + 'static) {
        if let Some(app) = self.app.clone() {
            std::thread::spawn(move || {
                std::thread::sleep(wait);
                app.update(f);
            });
        }
    }

    /// Puts the web view in the window, once the window holds the slot for it.
    fn attach(&mut self, tries: u32) {
        if self.web.is_some() || self.failure.is_some() {
            return;
        }
        let Some(app) = self.app.clone() else { return };
        if !self.slot.in_window() || self.size.0 <= 0.0 {
            if tries == 0 {
                self.failure = Some("The editor could not be placed in the window.".into());
            } else {
                self.later(Duration::from_millis(50), move |s, _| s.attach(tries - 1));
            }
            return;
        }
        match Web::open(&self.slot, self.size, &self.target.server, &self.target.page, app) {
            Ok(web) => {
                self.web = Some(web);
                // If the page never reports, show whatever it has.
                self.later(Duration::from_secs(15), |s, _| s.shown = true);
            }
            Err(error) => self.failure = Some(error),
        }
    }

    /// Opens the team server used last time, or this computer's drawings if it is out of reach.
    fn start(&mut self) {
        self.later(Duration::from_secs(3), |s, _| s.slow = true);
        let saved = self.prefs.get::<String>(SERVER_KEY).and_then(|text| address::parse(&text).ok());
        let (Some(target), Some(app)) = (saved, self.app.clone()) else {
            self.attach(100);
            return;
        };
        std::thread::spawn(move || {
            let reached = address::reach(&target.server);
            app.update(move |s: &mut Desk, _| {
                match reached {
                    Ok(()) => {
                        s.target = target;
                        s.team = true;
                    }
                    Err(error) => s.say(format!("{error} Showing the drawings on this computer.")),
                }
                s.attach(100);
            });
        });
    }

    fn resized(&mut self, size: (f32, f32)) {
        self.size = size;
        if let Some(web) = &self.web {
            web.fit(size);
        }
    }

    /// Shows a line in the strip for a while.
    fn say(&mut self, text: String) {
        self.notice = Some(text);
        self.notices += 1;
        let shown = self.notices;
        self.later(Duration::from_secs(12), move |s, _| {
            if s.notices == shown {
                s.notice = None;
            }
        });
    }

    fn go(&mut self, target: Target, team: bool) {
        self.target = target;
        self.team = team;
        self.notice = None;
        let saved = if team { self.prefs.set(SERVER_KEY, &self.target.server) } else { self.prefs.remove(SERVER_KEY) };
        if saved.is_err() {
            self.say("This choice could not be saved for next time.".into());
        }
        if let Some(web) = &self.web
            && let Err(error) = web.go(&self.target.server, &self.target.page)
        {
            self.say(error);
        }
    }

    pub fn use_this_computer(&mut self) {
        self.go(this_computer(), false);
    }

    pub fn ask_for_server(&mut self, tx: &mut Tx) {
        let address = if self.team { self.target.server.clone() } else { String::new() };
        self.asked += 1;
        self.dialog = Some(Dialog { address: TextEdit::new(address), error: None, checking: false });
        tx.focus("server-address", false);
    }

    pub fn close_dialog(&mut self) {
        self.asked += 1;
        self.dialog = None;
    }

    pub fn connect(&mut self) {
        let Some(dialog) = &mut self.dialog else { return };
        if dialog.checking {
            return;
        }
        let target = match address::parse(&dialog.address.text) {
            Ok(target) => target,
            Err(error) => {
                dialog.error = Some(error);
                return;
            }
        };
        dialog.error = None;
        dialog.checking = true;
        let asked = self.asked;
        let Some(app) = self.app.clone() else { return };
        std::thread::spawn(move || {
            let reached = address::reach(&target.server);
            app.update(move |s: &mut Desk, _| {
                if s.asked != asked {
                    return;
                }
                match reached {
                    Ok(()) => {
                        s.close_dialog();
                        s.go(target, true);
                    }
                    Err(error) => {
                        if let Some(dialog) = &mut s.dialog {
                            dialog.checking = false;
                            dialog.error = Some(error);
                        }
                    }
                }
            });
        });
    }

    /// The page loaded. One that cannot report its first picture, such as an error page, gets a moment to draw.
    pub fn loaded(&mut self) {
        if !self.shown {
            self.later(Duration::from_millis(1500), |s, _| s.shown = true);
        }
    }

    /// The page sent something: a file to save, or word that it has drawn itself.
    pub fn receive(&mut self, message: &str, tx: &mut Tx) {
        if message == web::DRAWN {
            self.shown = true;
        } else {
            self.save(message, tx);
        }
    }

    /// The page made a file: ask where to put it.
    fn save(&mut self, message: &str, tx: &mut Tx) {
        let file = serde_json::from_str::<SavedFile>(message).ok();
        let bytes = file.as_ref().and_then(|f| base64::engine::general_purpose::STANDARD.decode(&f.data).ok());
        let (Some(file), Some(bytes)) = (file, bytes) else {
            self.say("The file could not be saved: the editor sent something unreadable.".into());
            return;
        };
        let name = file_name(&file.name);
        let extension = name.rsplit_once('.').map(|(_, e)| e.to_ascii_lowercase()).unwrap_or_default();
        let kind = match extension.as_str() {
            "vsdx" => "Visio drawing",
            "pdf" => "PDF document",
            "png" => "PNG picture",
            "svg" => "SVG picture",
            _ => "File",
        };
        let mut options = FileDialogOptions { title: "Save".into(), file_name: Some(name), ..Default::default() };
        if !extension.is_empty() {
            options = options.filter(kind, &[extension.as_str()]);
        }
        tx.save_file(options, move |s: &mut Desk, answer, _| match answer {
            Ok(Some(path)) => match std::fs::write(&path, &bytes) {
                Ok(()) => s.say(format!("Saved {}", path.display())),
                Err(error) => s.say(format!("Could not save {}: {error}", path.display())),
            },
            Ok(None) => {}
            Err(error) => s.say(format!("Could not show the Save dialog: {error}")),
        });
    }
}

/// Starts the server for this window. The port is taken before the window opens.
fn serve(app: &AppHandle<Desk>, listener: TcpListener) {
    let app = app.clone();
    std::thread::spawn(move || {
        let result = tokio::runtime::Builder::new_multi_thread()
            .worker_threads(2)
            .enable_all()
            .build()
            .map_err(|error| error.to_string())
            .and_then(|runtime| runtime.block_on(openvisio_server::serve_this_computer(listener)));
        if let Err(error) = result {
            app.update(move |s: &mut Desk, _| s.failure = Some(format!("OpenVisio stopped working: {error}")));
        }
    });
}

fn main() {
    rune::set_app_id(APP_ID);
    let headless = rune::is_headless();
    if !headless && !rune::single_instance(APP_ID) {
        return;
    }
    let listener = if headless { None } else { Some(TcpListener::bind(("127.0.0.1", PORT))) };
    let (listener, failure) = match listener {
        Some(Ok(listener)) => (Some(listener), None),
        Some(Err(error)) => (
            None,
            Some(format!("OpenVisio needs port {PORT} on this computer, and could not use it ({error}). Close the program that uses it, then start OpenVisio again.")),
        ),
        None => (None, None),
    };
    let prefs = if headless { Prefs::memory() } else { Prefs::open(APP_ID) };

    let spec = AppSpec::<Desk> {
        min_size: Some((800.0, 520.0)),
        scenes: &[
            ("editor", |s| s.shown = true),
            ("opening", |s| s.slow = true),
            ("team", |s| {
                s.target = address::parse("visio-server:8080").unwrap();
                s.team = true;
            }),
            ("dialog", |s| {
                let error = Some("Could not reach visio-server:8080. Check the address and your network.".into());
                s.dialog = Some(Dialog { address: TextEdit::new("visio-server:8080"), error, checking: false });
            }),
            ("failure", |s| s.failure = Some(format!("OpenVisio needs port {PORT} on this computer, and could not use it."))),
        ],
        ..AppSpec::new("OpenVisio", (1360.0, 860.0), || Desk::new(Prefs::memory(), None), view::view)
    };
    #[cfg(windows)]
    rune::set_app_icon_resource(1);
    // A drawing editor wants the room, and a fixed size may not fit a small screen.
    let app = App::new(spec).maximized(true);
    let handle = app.handle();
    if let Some(listener) = listener {
        serve(&handle, listener);
    }
    let ready = handle.clone();
    app.init(move || {
        let mut desk = Desk::new(prefs, failure);
        desk.app = Some(handle);
        desk
    })
    .on_ready(move |_| ready.update(|s: &mut Desk, _| s.start()))
    .run();
}

#[cfg(test)]
mod tests {
    use super::*;
    use rune::{Env, Runtime};

    #[test]
    fn names_from_the_page_cannot_leave_the_folder() {
        assert_eq!(file_name("Order process.vsdx"), "Order process.vsdx");
        assert_eq!(file_name("../../etc/passwd"), "-..-etc-passwd");
        assert_eq!(file_name("C:\\x.vsdx"), "C--x.vsdx");
        assert_eq!(file_name("  "), "drawing.vsdx");
    }

    fn window() -> Runtime<Desk> {
        let mut rt = Runtime::new(Desk::new(Prefs::memory(), None), view::view, (1200.0, 800.0), Env::default());
        rt.frame(1.0 / 60.0);
        rt.state.shown = true;
        rt.invalidate();
        rt.frame(1.0 / 60.0);
        rt
    }

    #[test]
    fn the_page_stays_out_of_sight_until_it_has_drawn_itself() {
        let mut rt = Runtime::new(Desk::new(Prefs::memory(), None), view::view, (1200.0, 800.0), Env::default());
        for _ in 0..3 {
            rt.frame(1.0 / 60.0);
        }
        // It already has its full size, so it draws itself for the window it will fill.
        let full = [0.0, view::STRIP, 1200.0, 800.0 - view::STRIP];
        let views = rt.native_views();
        assert_eq!(views[0].rect, full);
        assert_eq!(views[0].clip, Some([0.0, view::STRIP, 1.0, 1.0]));

        rt.state.shown = true;
        rt.invalidate();
        rt.frame(1.0 / 60.0);
        let views = rt.native_views();
        assert_eq!((views[0].rect, views[0].clip), (full, None));
    }

    fn press(rt: &mut Runtime<Desk>, key: &str) {
        let (x, y) = rt.find(key).unwrap_or_else(|| panic!("no {key}"));
        rt.pointer_down(x, y);
        rt.pointer_up(x, y);
        for _ in 0..30 {
            rt.frame(1.0 / 60.0);
        }
    }

    #[test]
    fn the_editor_fills_the_window_below_the_strip() {
        let rt = window();
        let [x, y, w, h] = rt.native_views()[0].rect;
        assert_eq!((x, y, w, h), (0.0, view::STRIP, 1200.0, 800.0 - view::STRIP));
    }

    #[test]
    fn a_wrong_address_keeps_the_dialog_open_with_a_reason() {
        let mut rt = window();
        press(&mut rt, "ask-server");
        // The editor is a system view above everything Rune draws, so it has to make way.
        assert!(rt.native_views().is_empty());
        press(&mut rt, "connect");
        assert!(rt.state.dialog.as_ref().unwrap().error.is_some());
        press(&mut rt, "cancel");
        assert!(rt.state.dialog.is_none());
        assert_eq!(rt.native_views().len(), 1);
    }

    #[test]
    fn going_back_to_this_computer_forgets_the_server() {
        let mut rt = window();
        rt.state.go(address::parse("visio-server:8080").unwrap(), true);
        assert_eq!(rt.state.prefs.get::<String>(SERVER_KEY).as_deref(), Some("http://visio-server:8080"));
        rt.state.use_this_computer();
        assert_eq!(rt.state.target, this_computer());
        assert!(rt.state.prefs.get::<String>(SERVER_KEY).is_none());
    }
}
