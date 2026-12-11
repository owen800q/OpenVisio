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

    // Windows: give openvisio.exe the app icon. The check is on the target, so
    // cross-compiling works too.
    println!("cargo:rerun-if-changed=openvisio.ico");
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows") {
        let mut resource = winresource::WindowsResource::new();
        resource.set_icon("openvisio.ico");
        resource.set("ProductName", "OpenVisio");
        resource.set("FileDescription", "OpenVisio server");
        if let Err(error) = resource.compile() {
            panic!("Could not add the icon to openvisio.exe: {error}");
        }
    }
}
