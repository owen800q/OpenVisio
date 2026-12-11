//! OpenVisio server: one executable that serves the web app to a network.
//!
//! The built web app (`apps/web/dist`) is compiled into the binary, so there
//! is nothing else to install or copy. Diagrams are opened in each visitor's
//! browser and never reach this server.

use std::net::{IpAddr, SocketAddr};

use axum::{
    body::Body,
    http::{header, HeaderValue, Method, Request, Response, StatusCode},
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
}

const CONTENT_SECURITY_POLICY: &str = "default-src 'self'; img-src 'self' data: blob:; \
     style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'self'; frame-ancestors 'self'";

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

async fn shutdown() {
    let _ = tokio::signal::ctrl_c().await;
}

#[tokio::main]
async fn main() {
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
    println!("Press Ctrl+C to stop.");

    let app = Router::new().fallback(serve);
    if let Err(error) = axum::serve(listener, app).with_graceful_shutdown(shutdown()).await {
        eprintln!("Server error: {error}");
        std::process::exit(1);
    }
}
