//! Which OpenVisio the window shows, and which links it may follow.

use std::net::{TcpStream, ToSocketAddrs};
use std::time::Duration;

use url::Url;

/// A team server, and the page to open on it.
#[derive(Clone, Debug, PartialEq)]
pub struct Target {
    /// `http://visio-server:8080`, without a path.
    pub server: String,
    /// The server's start page, or the shared drawing whose link was entered.
    pub page: String,
}

/// Reads what someone typed: a server address, with or without `http://`, or a share link.
pub fn parse(text: &str) -> Result<Target, String> {
    let text = text.trim();
    if text.is_empty() {
        return Err("Enter the address of your team's OpenVisio server, or a share link.".into());
    }
    let full = if text.contains("://") { text.to_string() } else { format!("http://{text}") };
    let not_an_address = || "That is not a web address. It looks like http://visio-server:8080.".to_string();
    let url = Url::parse(&full).map_err(|_| not_an_address())?;
    if !matches!(url.scheme(), "http" | "https") || url.host_str().is_none() || !url.username().is_empty() || url.password().is_some() {
        return Err(not_an_address());
    }
    let server = url.origin().ascii_serialization();
    let link = url.path().strip_prefix("/d/").map(str::to_string).or_else(|| {
        url.query_pairs().find(|(name, _)| name == "d").map(|(_, id)| id.into_owned())
    });
    let page = match link {
        Some(id) if !id.is_empty() && id.bytes().all(|b| b.is_ascii_alphanumeric()) => format!("{server}/?d={id}"),
        Some(_) => return Err("That share link is not complete.".into()),
        None => format!("{server}/"),
    };
    Ok(Target { server, page })
}

/// The part of a server address people recognise: `visio-server:8080`.
pub fn short(server: &str) -> &str {
    server.split_once("://").map_or(server, |(_, rest)| rest)
}

#[cfg_attr(not(any(windows, target_os = "macos")), allow(dead_code))]
/// Whether `link` stays on `server`. Anything else opens in the normal browser.
pub fn stays_on(server: &str, link: &str) -> bool {
    if link == "about:blank" {
        return true;
    }
    match (Url::parse(server), Url::parse(link)) {
        (Ok(server), Ok(link)) => server.origin().is_tuple() && server.origin() == link.origin(),
        _ => false,
    }
}

/// Tries to reach a server, so a wrong address is reported instead of showing an empty window.
pub fn reach(server: &str) -> Result<(), String> {
    let failed = || format!("Could not reach {}. Check the address and your network.", short(server));
    let url = Url::parse(server).map_err(|_| failed())?;
    let host = url.host_str().ok_or_else(failed)?.trim_matches(['[', ']']).to_string();
    let port = url.port_or_known_default().ok_or_else(failed)?;
    let addresses = (host.as_str(), port).to_socket_addrs().map_err(|_| failed())?;
    for address in addresses.take(4) {
        if TcpStream::connect_timeout(&address, Duration::from_secs(4)).is_ok() {
            return Ok(());
        }
    }
    Err(failed())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_server_address() {
        let expected = Target { server: "http://visio-server:8080".into(), page: "http://visio-server:8080/".into() };
        assert_eq!(parse("visio-server:8080").unwrap(), expected);
        assert_eq!(parse(" http://visio-server:8080/ ").unwrap(), expected);
        assert_eq!(parse("https://visio.example").unwrap().server, "https://visio.example");
    }

    #[test]
    fn a_share_link() {
        let page = "http://visio-server:8080/?d=k7f3q9xm2bta";
        assert_eq!(parse("http://visio-server:8080/d/k7f3q9xm2bta").unwrap().page, page);
        assert_eq!(parse(page).unwrap().page, page);
        assert!(parse("http://visio-server:8080/d/").is_err());
        assert!(parse("http://visio-server:8080/d/../x").unwrap().page.ends_with("8080/"));
    }

    #[test]
    fn not_an_address() {
        for text in ["", "  ", "file:///etc/passwd", "javascript:alert(1)", "http://", "http://me:secret@host/"] {
            assert!(parse(text).is_err(), "{text:?} was accepted");
        }
    }

    #[test]
    fn links_that_stay_in_the_window() {
        let server = "http://127.0.0.1:28417";
        assert!(stays_on(server, "http://127.0.0.1:28417/?d=abc"));
        assert!(!stays_on(server, "http://127.0.0.1:8080/"));
        assert!(!stays_on(server, "https://example.com/"));
        assert!(!stays_on(server, "http://127.0.0.1:28417.example.com/"));
    }
}
