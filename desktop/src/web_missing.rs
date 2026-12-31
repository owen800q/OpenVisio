//! Stands in for the web view on systems where Rune cannot hold one.

use rune::{AppHandle, NativeView};

use crate::Desk;

pub const DRAWN: &str = "drawn";

pub enum Web {}

impl Web {
    pub fn open(_: &NativeView, _: (f32, f32), _: &str, _: &str, _: AppHandle<Desk>) -> Result<Self, String> {
        Err("The desktop app does not work on Linux yet. Use the OpenVisio server and your browser instead.".into())
    }

    pub fn go(&self, _: &str, _: &str) -> Result<(), String> {
        match *self {}
    }

    pub fn fit(&self, _: (f32, f32)) {
        match *self {}
    }
}
