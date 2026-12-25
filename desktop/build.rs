fn main() {
    println!("cargo:rerun-if-changed=../server/openvisio.ico");
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows") {
        let mut resource = winresource::WindowsResource::new();
        resource.set_icon("../server/openvisio.ico");
        resource.set("ProductName", "OpenVisio");
        resource.set("FileDescription", "OpenVisio");
        if let Err(error) = resource.compile() {
            panic!("Could not add the icon to the program: {error}");
        }
    }
}
