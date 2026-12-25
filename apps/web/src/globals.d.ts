declare const __APP_VERSION__: string;

interface Window {
  /** Set by the desktop app (`desktop/src/web.rs`): saves a file, given as base64, where the person chooses. */
  openvisioDesktop?: { save(name: string, data: string): void };
}
