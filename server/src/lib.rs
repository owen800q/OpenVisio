//! OpenVisio server: one executable that serves the web app to a network.
//!
//! The built web app (`apps/web/dist`) is compiled into the binary, so there
//! is nothing else to install or copy. Diagrams are opened in each visitor's
//! browser and reach this server only when someone shares one (`share.rs`).
//!
//! Optionally the server relays the AI agent's requests to one
//! OpenAI-compatible endpoint chosen by whoever runs it (`--ai-url`). That
//! is for endpoints that refuse calls made straight from a browser. The
//! target is fixed at start-up, so the relay cannot be pointed elsewhere.
//!
//! `--ai-client` limits every AI feature (the AI agent, the relay and pairing
//! with Claude Code) to the listed client addresses. Other visitors are told
//! AI is off, so the app hides it, and the AI endpoints refuse them.
//!
//! `main.rs` is the server program (`run`). The desktop app (`desktop/`) runs
//! the same server inside itself, for its own window only (`serve_this_computer`).

mod share;
mod mcp;

use std::net::{IpAddr, SocketAddr};
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use axum::{
    body::Body,
    extract::{ConnectInfo, State},
    http::{header, HeaderMap, HeaderValue, Method, Request, Response, StatusCode},
    middleware::{self, Next},
    routing::{get, post},
    Router,
};
use clap::Parser;
use rust_embed::Embed;

#[derive(Embed)]
#[folder = "../apps/web/dist"]
struct WebApp;

/// Serve the OpenVisio web app.
#[derive(Parser)]
#[command(version, about)]
struct Args {
    /// Address to listen on. 0.0.0.0 accepts connections from other computers;
    /// use 127.0.0.1 to serve this computer only.
    #[arg(long, env = "OPENVISIO_HOST", default_value = "0.0.0.0")]
    host: IpAddr,

    /// Port to listen on.
    #[arg(long, short, env = "OPENVISIO_PORT", default_value_t = 8080)]
    port: u16,

    /// Do not open the app in the browser at start-up. Only Windows opens it;
    /// on other systems the server never does.
    #[arg(long, env = "OPENVISIO_NO_OPEN")]
    no_open: bool,

    /// Base URL of an OpenAI-compatible API, for example https://api.openai.com/v1.
    /// Turns on the AI relay: the app can send its AI requests through this
    /// server to that API, and nowhere else.
    #[arg(long, env = "OPENVISIO_AI_URL")]
    ai_url: Option<String>,

    /// API key the relay adds to every request, so people need no key of
    /// their own. Everyone who can reach this server can then use the key.
    /// Set it in the environment, not on the command line.
    #[arg(long, env = "OPENVISIO_AI_KEY", hide_env_values = true)]
    ai_key: Option<String>,

    /// Model the app suggests when it uses the relay.
    #[arg(long, env = "OPENVISIO_AI_MODEL")]
    ai_model: Option<String>,

    /// PEM file with extra certificate authorities the AI relay trusts, for an
    /// API whose certificate comes from a private (intranet) CA.
    #[arg(long, env = "OPENVISIO_AI_CA_FILE")]
    ai_ca_file: Option<PathBuf>,

    /// Only this client IP address may use AI features: the AI agent, the AI
    /// relay and pairing with Claude Code. Everyone else sees no AI in the app.
    /// Repeat the option or separate addresses with commas to allow several.
    /// Without it, AI is available to everyone. The address is the one this
    /// server sees, so behind a reverse proxy it is the proxy's address.
    #[arg(long = "ai-client", env = "OPENVISIO_AI_CLIENT", value_delimiter = ',', value_name = "IP")]
    ai_clients: Vec<IpAddr>,

    /// Folder for shared drawings. Default: "openvisio-data" next to this program.
    #[arg(long, env = "OPENVISIO_DATA_DIR")]
    data_dir: Option<PathBuf>,

    /// Turn off sharing: drawings then stay in each person's browser only.
    #[arg(long, env = "OPENVISIO_NO_SHARING")]
    no_sharing: bool,

    /// Allow a browser to pair its open drawing with Claude Code.
    #[arg(long, env = "OPENVISIO_ENABLE_MCP")]
    enable_mcp: bool,

    /// Optional directory for versioned VSDX copies. Requires OPENVISIO_MCP_WORKSPACE_KEY.
    #[arg(long, env = "OPENVISIO_MCP_WORKSPACE", requires = "enable_mcp")]
    mcp_workspace: Option<PathBuf>,
}

struct Relay {
    /// Full URL of the chat completions endpoint.
    url: String,
    key: Option<String>,
    client: reqwest::Client,
}

struct AppState {
    mcp: Option<mcp::Bridge>,
    relay: Option<Relay>,
    model: Option<String>,
    shares: Option<Arc<share::Shares>>,
    /// Client addresses allowed to use AI features; empty allows everyone.
    ai_clients: Vec<IpAddr>,
}

impl AppState {
    fn ai_allowed(&self, client: IpAddr) -> bool {
        ai_allowed(&self.ai_clients, client)
    }
}

/// An IPv4 client reaching an IPv6 socket shows up as ::ffff:a.b.c.d;
/// compare it as the plain IPv4 address it is.
fn ai_allowed(allowed: &[IpAddr], client: IpAddr) -> bool {
    allowed.is_empty() || allowed.iter().any(|ip| ip.to_canonical() == client.to_canonical())
}

/// Refuses AI endpoints to clients that `--ai-client` does not list.
/// `/api/ai` itself stays open so the app can learn that AI is off.
async fn ai_gate(
    State(state): State<Arc<AppState>>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    request: Request<Body>,
    next: Next,
) -> Response<Body> {
    let path = request.uri().path();
    let gated = path.starts_with("/api/ai/") || path == "/api/mcp" || path.starts_with("/api/mcp/") || path == "/mcp";
    if gated && !state.ai_allowed(peer.ip()) {
        return json_error(StatusCode::FORBIDDEN, "AI features are not available from this computer.");
    }
    next.run(request).await
}

/// Largest request the relay accepts and largest answer it passes back.
const MAX_RELAY_REQUEST: usize = 16 * 1024 * 1024;
const MAX_RELAY_RESPONSE: usize = 8 * 1024 * 1024;

// connect-src is open because the AI agent calls the endpoint each person
// configures, straight from their browser.
const CONTENT_SECURITY_POLICY: &str = "default-src 'self'; img-src 'self' data: blob:; \
     style-src 'self' 'unsafe-inline'; connect-src 'self' http: https: ws: wss:; object-src 'none'; \
     base-uri 'self'; frame-ancestors 'self'";

fn respond(status: StatusCode, content_type: &str, cache: &'static str, body: Body) -> Response<Body> {
    let mut response = Response::new(body);
    *response.status_mut() = status;
    let headers = response.headers_mut();
    if let Ok(value) = HeaderValue::from_str(content_type) {
        headers.insert(header::CONTENT_TYPE, value);
    }
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static(cache));
    headers.insert(header::X_CONTENT_TYPE_OPTIONS, HeaderValue::from_static("nosniff"));
    headers.insert(
        header::CONTENT_SECURITY_POLICY,
        HeaderValue::from_static(CONTENT_SECURITY_POLICY),
    );
    response
}

async fn serve(request: Request<Body>) -> Response<Body> {
    if request.method() != Method::GET && request.method() != Method::HEAD {
        return respond(
            StatusCode::METHOD_NOT_ALLOWED,
            "text/plain; charset=utf-8",
            "no-store",
            Body::from("Method not allowed."),
        );
    }
    let path = request.uri().path().trim_start_matches('/');
    let path = if path.is_empty() { "index.html" } else { path };
    match WebApp::get(path) {
        Some(file) => {
            let mime = mime_guess::from_path(path).first_or_octet_stream();
            // Vite puts a content hash in every file name under assets/.
            let cache = if path.starts_with("assets/") {
                "public, max-age=31536000, immutable"
            } else {
                "no-cache"
            };
            respond(StatusCode::OK, mime.as_ref(), cache, Body::from(file.data.into_owned()))
        }
        None => respond(
            StatusCode::NOT_FOUND,
            "text/plain; charset=utf-8",
            "no-store",
            Body::from("Not found."),
        ),
    }
}

fn json(status: StatusCode, body: String) -> Response<Body> {
    respond(status, "application/json", "no-store", Body::from(body))
}

fn json_error(status: StatusCode, message: &str) -> Response<Body> {
    json(
        status,
        serde_json::json!({ "error": { "message": message } }).to_string(),
    )
}

/// Tells the app whether the relay is on. Never includes the key.
async fn ai_config(State(state): State<Arc<AppState>>, ConnectInfo(peer): ConnectInfo<SocketAddr>) -> Response<Body> {
    if !state.ai_allowed(peer.ip()) {
        let body = serde_json::json!({ "allowed": false, "relay": false, "hasKey": false, "model": null });
        return json(StatusCode::OK, body.to_string());
    }
    let body = serde_json::json!({
        "allowed": true,
        "relay": state.relay.is_some(),
        "hasKey": state.relay.as_ref().is_some_and(|r| r.key.is_some()),
        "model": state.model,
    });
    json(StatusCode::OK, body.to_string())
}

/// Passes one chat completion request to the configured endpoint.
async fn ai_relay(State(state): State<Arc<AppState>>, headers: HeaderMap, body: Body) -> Response<Body> {
    let Some(relay) = &state.relay else {
        return json_error(StatusCode::NOT_FOUND, "The AI relay is not turned on for this server.");
    };
    // Requiring JSON keeps other websites from posting here through a visitor's browser.
    let is_json = headers
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .is_some_and(|v| v.trim().to_ascii_lowercase().starts_with("application/json"));
    if !is_json {
        return json_error(StatusCode::UNSUPPORTED_MEDIA_TYPE, "Send application/json.");
    }
    let Ok(bytes) = axum::body::to_bytes(body, MAX_RELAY_REQUEST).await else {
        return json_error(StatusCode::PAYLOAD_TOO_LARGE, "The request is too large.");
    };
    if serde_json::from_slice::<serde_json::Value>(&bytes).is_err() {
        return json_error(StatusCode::BAD_REQUEST, "The request is not valid JSON.");
    }

    let mut request = relay
        .client
        .post(&relay.url)
        .header(header::CONTENT_TYPE, "application/json")
        .body(bytes);
    if let Some(key) = &relay.key {
        request = request.bearer_auth(key);
    } else if let Some(authorization) = headers.get(header::AUTHORIZATION) {
        request = request.header(header::AUTHORIZATION, authorization);
    }
    let mut upstream = match request.send().await {
        Ok(response) => response,
        Err(error) => {
            eprintln!("AI relay: {}", error.without_url());
            return json_error(StatusCode::BAD_GATEWAY, "The AI endpoint could not be reached.");
        }
    };
    let status = StatusCode::from_u16(upstream.status().as_u16()).unwrap_or(StatusCode::BAD_GATEWAY);
    let mut answer = Vec::new();
    loop {
        match upstream.chunk().await {
            Ok(Some(chunk)) => {
                if answer.len() + chunk.len() > MAX_RELAY_RESPONSE {
                    return json_error(StatusCode::BAD_GATEWAY, "The AI endpoint's answer is too large.");
                }
                answer.extend_from_slice(&chunk);
            }
            Ok(None) => break,
            Err(_) => return json_error(StatusCode::BAD_GATEWAY, "The AI endpoint's answer was cut off."),
        }
    }
    respond(status, "application/json", "no-store", Body::from(answer))
}

fn build_relay(args: &Args) -> Option<Relay> {
    let base = args.ai_url.as_deref()?.trim().trim_end_matches('/');
    if !(base.starts_with("http://") || base.starts_with("https://")) {
        eprintln!("--ai-url must start with http:// or https://");
        std::process::exit(1);
    }
    let mut builder = reqwest::Client::builder()
        .timeout(Duration::from_secs(300))
        // A redirect could send the request, and the key, somewhere else.
        .redirect(reqwest::redirect::Policy::none());
    if let Some(path) = &args.ai_ca_file {
        let certificates = std::fs::read(path)
            .map_err(|error| error.to_string())
            .and_then(|pem| reqwest::Certificate::from_pem_bundle(&pem).map_err(|error| error.to_string()));
        match certificates {
            Ok(certificates) if !certificates.is_empty() => {
                for certificate in certificates {
                    builder = builder.add_root_certificate(certificate);
                }
            }
            Ok(_) => {
                eprintln!("--ai-ca-file {} contains no certificates", path.display());
                std::process::exit(1);
            }
            Err(error) => {
                eprintln!("Cannot read --ai-ca-file {}: {error}", path.display());
                std::process::exit(1);
            }
        }
    }
    let client = builder.build();
    let client = match client {
        Ok(client) => client,
        Err(error) => {
            eprintln!("Cannot set up the AI relay: {error}");
            std::process::exit(1);
        }
    };
    Some(Relay {
        url: format!("{base}/chat/completions"),
        key: args.ai_key.clone().filter(|k| !k.trim().is_empty()),
        client,
    })
}

/// Open the app in the default browser. People start the Windows program by
/// double-clicking it, and then expect to see the app, not a console window.
#[cfg(windows)]
fn open_browser(url: &str) {
    // `start` takes the first quoted argument as a window title, hence the empty one.
    let started = std::process::Command::new("cmd").args(["/C", "start", "", url]).spawn();
    if started.is_err() {
        println!("Could not open the browser; open {url} yourself.");
    }
}

#[cfg(not(windows))]
fn open_browser(_url: &str) {}

async fn shutdown() {
    let _ = tokio::signal::ctrl_c().await;
}

/// The `openvisio` program: read the options, say where the app is, and serve it.
#[tokio::main]
pub async fn run() {
    let args = Args::parse();
    let address = SocketAddr::new(args.host, args.port);
    let listener = match tokio::net::TcpListener::bind(address).await {
        Ok(listener) => listener,
        Err(error) => {
            eprintln!("Cannot listen on {address}: {error}");
            std::process::exit(1);
        }
    };
    println!("OpenVisio {} is running.", env!("CARGO_PKG_VERSION"));
    if args.host.is_unspecified() {
        println!("  On this computer:      http://localhost:{}", args.port);
        println!("  From other computers:  http://<this computer's name or IP>:{}", args.port);
    } else {
        println!("  Open http://{address}");
    }
    let relay = build_relay(&args);
    if let Some(relay) = &relay {
        println!(
            "  AI relay:              {} ({})",
            relay.url,
            if relay.key.is_some() { "with the server's key" } else { "each person brings a key" }
        );
    }
    if !args.ai_clients.is_empty() {
        let list: Vec<String> = args.ai_clients.iter().map(|ip| ip.to_string()).collect();
        println!("  AI features:           only for {}", list.join(", "));
    }
    let shares = if args.no_sharing {
        None
    } else {
        let dir = args.data_dir.clone().unwrap_or_else(|| {
            std::env::current_exe()
                .ok()
                .and_then(|exe| exe.parent().map(|p| p.join("openvisio-data")))
                .unwrap_or_else(|| PathBuf::from("openvisio-data"))
        });
        Some(Arc::new(share::Shares::new(dir)))
    };
    match &shares {
        Some(shares) => println!("  Shared drawings:       {}", shares.dir().display()),
        None => println!("  Sharing:               off"),
    }
    println!("Press Ctrl+C to stop.");

    if !args.no_open {
        let local = if args.host.is_unspecified() || args.host.is_loopback() {
            format!("http://localhost:{}", args.port)
        } else {
            format!("http://{address}")
        };
        open_browser(&local);
    }

    let app = router(&args, relay, shares).into_make_service_with_connect_info::<SocketAddr>();
    if let Err(error) = axum::serve(listener, app).with_graceful_shutdown(shutdown()).await {
        eprintln!("Server error: {error}");
        std::process::exit(1);
    }
}

fn router(args: &Args, relay: Option<Relay>, shares: Option<Arc<share::Shares>>) -> Router {
    let mcp = args.enable_mcp.then(|| mcp::Bridge::new(args.mcp_workspace.clone()));
    let state = Arc::new(AppState { mcp, relay, model: args.ai_model.clone(), shares, ai_clients: args.ai_clients.clone() });
    Router::new()
        .route("/mcp", post(mcp::rpc))
        .route("/api/mcp", get(mcp::config))
        .route("/api/mcp/live", get(mcp::live))
        .route("/api/mcp/workspace/{id}", post(mcp::save))
        .route("/api/share", get(share::config))
        .route("/api/shares", post(share::create))
        .route("/api/shares/{id}", get(share::info).delete(share::stop))
        .route("/api/shares/{id}/access", post(share::set_access))
        .route("/api/shares/{id}/relink", post(share::relink))
        .route("/api/shares/{id}/live", get(share::live))
        .route("/d/{id}", get(share::link))
        .route("/api/ai", get(ai_config))
        .route("/api/ai/chat/completions", post(ai_relay))
        .fallback(serve)
        .layer(middleware::from_fn_with_state(state.clone(), ai_gate))
        .with_state(state)
}

/// Serve the app to this computer only, for the desktop app's own window.
///
/// Sharing is off, because a link to this computer is of no use to anyone
/// else. The AI and MCP options are read from the same `OPENVISIO_*`
/// environment variables as the server program's.
pub async fn serve_this_computer(listener: std::net::TcpListener) -> Result<(), String> {
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();
    listener.set_nonblocking(true).map_err(|e| e.to_string())?;
    let listener = tokio::net::TcpListener::from_std(listener).map_err(|e| e.to_string())?;
    let args = Args::try_parse_from(["openvisio"]).map_err(|e| e.to_string())?;
    let relay = build_relay(&args);
    let app = router(&args, relay, None).layer(middleware::from_fn_with_state(port, own_address_only));
    axum::serve(listener, app.into_make_service_with_connect_info::<SocketAddr>())
        .await
        .map_err(|e| e.to_string())
}

/// Refuses requests made under any other name. Otherwise a website could point
/// its own domain at 127.0.0.1 and read this server through the person's browser.
async fn own_address_only(State(port): State<u16>, request: Request<Body>, next: Next) -> Response<Body> {
    let host = request.headers().get(header::HOST).and_then(|v| v.to_str().ok()).unwrap_or("");
    if !is_own_address(host, port) {
        return json_error(StatusCode::FORBIDDEN, "This server only answers the OpenVisio desktop app.");
    }
    next.run(request).await
}

fn is_own_address(host: &str, port: u16) -> bool {
    host == format!("127.0.0.1:{port}") || host == format!("localhost:{port}")
}

#[cfg(test)]
mod tests {
    use super::{ai_allowed, is_own_address};
    use std::net::IpAddr;

    fn ip(s: &str) -> IpAddr {
        s.parse().unwrap()
    }

    #[test]
    fn everyone_when_no_client_is_set() {
        assert!(ai_allowed(&[], ip("10.0.0.7")));
    }

    #[test]
    fn only_listed_clients() {
        let allowed = [ip("192.168.1.20"), ip("fd00::5")];
        assert!(ai_allowed(&allowed, ip("192.168.1.20")));
        assert!(ai_allowed(&allowed, ip("fd00::5")));
        assert!(!ai_allowed(&allowed, ip("192.168.1.21")));
        assert!(!ai_allowed(&allowed, ip("127.0.0.1")));
    }

    #[test]
    fn ipv4_through_an_ipv6_socket() {
        assert!(ai_allowed(&[ip("192.168.1.20")], ip("::ffff:192.168.1.20")));
        assert!(ai_allowed(&[ip("::ffff:192.168.1.20")], ip("192.168.1.20")));
    }

    #[test]
    fn the_desktop_server_answers_only_to_its_own_address() {
        assert!(is_own_address("127.0.0.1:28417", 28417));
        assert!(is_own_address("localhost:28417", 28417));
        assert!(!is_own_address("evil.example:28417", 28417));
        assert!(!is_own_address("127.0.0.1:8080", 28417));
        assert!(!is_own_address("", 28417));
    }
}
