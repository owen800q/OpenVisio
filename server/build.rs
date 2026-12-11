use std::path::Path;

fn main() {
    let dist = Path::new(env!("CARGO_MANIFEST_DIR")).join("../apps/web/dist");
    println!("cargo:rerun-if-changed={}", dist.display());
    if !dist.join("index.html").exists() {
        panic!(
            "The web app has not been built: {} is missing.\n\
             Run `npm ci && npm run build` in the repository root first.",
            dist.join("index.html").display()
        );
    }
}
