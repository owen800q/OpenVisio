//! What Rune draws: the strip above the editor, and the team server dialog.

use rune::tok::{self, radius, space, type_};
use rune::{Color, Cx, El, Tx, col, el, row, spacer, text, text_input};

use crate::{Desk, address};

/// The editor page's own background, so nothing flashes when the page appears.
pub const PAGE: u32 = 0xe7ecf0;
/// Height of the strip above the editor.
pub const STRIP: f32 = 34.0;
/// On macOS the strip is also the title bar, so it leaves room for the window's three buttons.
const LEFT: f32 = if cfg!(target_os = "macos") { 82.0 } else { 12.0 };

fn button(key: &'static str, label: &'static str, main: bool, on_press: impl Fn(&mut Desk, &mut Tx) + 'static) -> El {
    let t = tok::theme(false);
    row()
        .key(key)
        .role("button")
        .label(label)
        .focusable(true)
        .h(24.0)
        .px(space::S3)
        .center()
        .radius(radius::SM)
        .fill(if main { tok::accent(0, false) } else { t.card })
        .border(1.0, if main { Color::TRANSPARENT } else { t.card_border })
        .hover(t.hover)
        .press(t.press)
        .on_press(on_press)
        .child(text(label).font(type_::LABEL).color(if main { Color::WHITE } else { t.text }).a11y_hidden())
}

fn strip(s: &Desk) -> El {
    let t = tok::theme(false);
    let place = if s.team {
        format!("Team server: {}", address::short(&s.target.server))
    } else {
        "Drawings on this computer".to_string()
    };
    let mut strip = row()
        .key("strip")
        .w_full()
        .h(STRIP)
        .pl(LEFT)
        .pr(space::S3)
        .gap(space::S3)
        .window_drag()
        .center_y()
        .fill(t.card)
        .child(text(place).key("place").font(type_::LABEL).color(t.text));
    if let Some(notice) = &s.notice {
        strip = strip.child(text(notice.clone()).key("notice").role("status").font(type_::LABEL).color(t.text_secondary));
    }
    strip = strip.child(spacer());
    if s.team {
        strip = strip.child(button("this-computer", "Use this computer", false, |s, _| s.use_this_computer()));
    }
    let ask = if s.team { "Change server or open a link…" } else { "Connect to a team server…" };
    strip.child(button("ask-server", ask, false, |s, tx| s.ask_for_server(tx)))
}

fn dialog(s: &Desk) -> Option<El> {
    let dialog = s.dialog.as_ref()?;
    let t = tok::theme(false);
    let field = text_input(&dialog.address, type_::BODY)
        .single_line()
        .key("server-address")
        .label("Server address or share link")
        .placeholder("http://visio-server:8080", t.text_secondary)
        .color(t.text)
        .w_full()
        .padding(space::S2)
        .radius(radius::SM)
        .fill(t.bg)
        .border(1.0, t.card_border)
        .on_edit(|s: &mut Desk| &mut s.dialog.get_or_insert_with(|| crate::Dialog { address: Default::default(), error: None, checking: false }).address)
        .on_submit(|s: &mut Desk, _: &mut Tx| s.connect());
    let mut card = col()
        .key("server-dialog")
        .role("dialog")
        .label("Connect to a team server")
        .w(460.0)
        .padding(20.0)
        .gap(space::S3)
        .radius(radius::MD)
        .fill(t.card)
        .border(1.0, t.card_border)
        .modal(true, |s: &mut Desk| s.close_dialog())
        .child(text("Connect to a team server").font(type_::TITLE).color(t.text))
        .child(
            text("Enter the address of your team's OpenVisio server, or paste a share link. You can share drawings and edit together there. The drawing you have open now stays on this computer.")
                .font(type_::BODY)
                .color(t.text_secondary)
                .w_full()
                .wrap(),
        )
        .child(field);
    if let Some(error) = &dialog.error {
        card = card.child(text(error.clone()).key("server-error").role("alert").font(type_::BODY).color(Color::srgb(0xb3261e)).w_full().wrap());
    }
    let connect = if dialog.checking { "Connecting…" } else { "Connect" };
    card = card.child(
        row()
            .w_full()
            .gap(space::S2)
            .child(spacer())
            .child(button("cancel", "Cancel", false, |s, _| s.close_dialog()))
            .child(button("connect", connect, true, |s, _| s.connect())),
    );
    Some(col().key("server-layer").absolute(0.0, 0.0).w_full().h_full().center().child(card))
}

/// The web view's place. The view has to be in the window, and somewhere in sight, to load
/// and draw its page. So until the page has drawn itself, it has its full size but only one
/// pixel of it shows.
fn page(s: &Desk) -> El {
    let frame = el().absolute(0.0, 0.0).clip_rounded(0.0);
    let web = el().native_view(&s.slot);
    if s.shown {
        frame.key("page").w_full().h_full().child(web.key("web").w_full().h_full())
    } else {
        // Rune animates a change of size. A new key makes this a new element, which has its size at once.
        let (w, h) = s.size;
        frame.key("page-waiting").size(1.0, 1.0).child(web.key(format!("web-{w}x{h}")).absolute(0.0, 0.0).size(w, h))
    }
}

/// Says what the window is waiting for. It is there from the first frame on, because the
/// window cannot draw while the system sets up the web view, which takes long the first time.
fn opening(s: &Desk) -> Option<El> {
    let t = tok::theme(false);
    (!s.shown).then(|| {
        col().key("opening").absolute(0.0, 0.0).w_full().h_full().center().child(text("Opening OpenVisio…").role("status").font(type_::BODY).color(t.text_secondary))
    })
}

pub fn view(s: &Desk, _: &mut Cx<Desk>) -> El {
    let t = tok::theme(false);
    let editor = match &s.failure {
        Some(failure) => col()
            .key("failure")
            .w_full()
            .grow(1.0)
            .center()
            .child(text(failure.clone()).role("alert").font(type_::BODY).color(t.text).w(480.0).wrap()),
        None => el()
            .key("editor")
            .w_full()
            .grow(1.0)
            .min_h(0.0)
            .fill(Color::srgb(PAGE))
            .on_layout(|s: &mut Desk, [_, _, w, h]| s.resized((w, h)))
            .child(page(s))
            .children(opening(s)),
    };
    let window = col().w_full().h_full().fill(t.bg).child(strip(s)).child(editor);
    match dialog(s) {
        Some(dialog) => window.child(dialog),
        None => window,
    }
}
