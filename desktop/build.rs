/// Runs without administrator rights, on Windows 10 and 11, with the system's current controls.
const MANIFEST: &str = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<assembly xmlns="urn:schemas-microsoft-com:asm.v1" manifestVersion="1.0">
  <trustInfo xmlns="urn:schemas-microsoft-com:asm.v3">
    <security><requestedPrivileges><requestedExecutionLevel level="asInvoker" uiAccess="false"/></requestedPrivileges></security>
  </trustInfo>
  <compatibility xmlns="urn:schemas-microsoft-com:compatibility.v1">
    <application><supportedOS Id="{8e0f7a12-bfb3-4fe8-b9a5-48fd50a15a9a}"/></application>
  </compatibility>
  <dependency><dependentAssembly>
    <assemblyIdentity type="win32" name="Microsoft.Windows.Common-Controls" version="6.0.0.0" processorArchitecture="*" publicKeyToken="6595b64144ccf1df" language="*"/>
  </dependentAssembly></dependency>
</assembly>
"#;

fn main() {
    println!("cargo:rerun-if-changed=../server/openvisio.ico");
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows") {
        // A program that does not say what it is and who made it looks suspicious to virus scanners.
        let mut resource = winresource::WindowsResource::new();
        resource.set_icon("../server/openvisio.ico");
        resource.set_manifest(MANIFEST);
        resource.set("ProductName", "OpenVisio");
        resource.set("FileDescription", "OpenVisio diagram editor");
        resource.set("CompanyName", "OpenVisio contributors");
        resource.set("LegalCopyright", "OpenVisio contributors, MIT license");
        resource.set("OriginalFilename", "OpenVisio.exe");
        resource.set("InternalName", "OpenVisio");
        if let Err(error) = resource.compile() {
            panic!("Could not add the icon to the program: {error}");
        }
    }
}
