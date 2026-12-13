//! Shared drawings: several people edit one drawing at once.
//!
//! A shared drawing is a Yjs document. The server does not read it: it keeps
//! the list of updates that browsers send, stores them in a file, and passes
//! each new update to everyone else in the drawing. Yjs in each browser merges
//! them, in any order, into the same drawing.
//!
//! Files, in the data folder:
//!   <id>.ydoc  the updates, each as a 4-byte little-endian length and the bytes
//!   <id>.json  name, who shared it, the owner key, when it was made
//!
//! The browser that shared a drawing holds its owner key. Only the owner can
//! make the link view-only, replace the link, or stop sharing.
//!
//! WebSocket messages (`/api/shares/<id>/live`):
//!   binary 0x01 + update       a change, both ways
//!   binary 0x02 + u32 + state  from a browser: the whole document, replacing
//!                              the first <u32> stored updates (compaction)
//!   text   JSON                hello, welcome, synced, join, leave, presence, error

use std::collections::HashMap;
use std::io::Write;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};

use axum::{
    body::Body,
    extract::{
        ws::{Message, WebSocket, WebSocketUpgrade},
        Path, Query, State,
    },
    http::{header, HeaderMap, StatusCode},
    response::{IntoResponse, Redirect, Response},
};
use serde_json::{json, Value};
use tokio::sync::broadcast;

use crate::{json_error, AppState};

/// Largest single message from a browser.
const MAX_MESSAGE: usize = 16 * 1024 * 1024;
/// Largest stored drawing, all updates together.
const MAX_DRAWING: usize = 64 * 1024 * 1024;
/// Past this many stored updates, the next browser to join is asked for a compacted copy.
const COMPACT_AFTER: usize = 200;

const ID_ALPHABET: &[u8] = b"abcdefghjkmnpqrstuvwxyz23456789";

pub struct Shares {
    dir: PathBuf,
    rooms: Mutex<HashMap<String, Arc<Room>>>,
    next_conn: AtomicU64,
}

#[derive(Clone)]
struct Peer {
    name: String,
    color: String,
    page: String,
    /// What the browser last said about itself: pointer, selection, view. Passed on as it is.
    state: Value,
    /// Holds the owner key.
    owner: bool,
}

/// Largest presence state passed on, as JSON text.
const MAX_PRESENCE: usize = 4096;

struct RoomData {
    updates: Vec<Arc<Vec<u8>>>,
    bytes: usize,
    peers: HashMap<u64, Peer>,
    /// People with the link can look but not change anything; the owner still can.
    view_only: bool,
}

/// Sender id for messages from the server itself, which go to everyone.
const SERVER: u64 = 0;

struct Room {
    id: String,
    data: Mutex<RoomData>,
    /// (sender, message): every connection sends on what others sent.
    tx: broadcast::Sender<(u64, Message)>,
}

fn random_text(len: usize) -> String {
    let mut bytes = vec![0u8; len];
    getrandom::fill(&mut bytes).expect("the system has no random source");
    bytes.iter().map(|b| ID_ALPHABET[*b as usize % ID_ALPHABET.len()] as char).collect()
}

fn valid_id(id: &str) -> bool {
    id.len() == 12 && id.bytes().all(|b| ID_ALPHABET.contains(&b))
}

fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

fn clip(text: &str, max: usize) -> String {
    text.trim().chars().filter(|c| !c.is_control()).take(max).collect()
}

fn encode_updates(updates: &[Arc<Vec<u8>>]) -> Vec<u8> {
    let mut out = Vec::new();
    for u in updates {
        out.extend_from_slice(&(u.len() as u32).to_le_bytes());
        out.extend_from_slice(u);
    }
    out
}

fn decode_updates(bytes: &[u8]) -> Vec<Arc<Vec<u8>>> {
    let mut out = Vec::new();
    let mut at = 0;
    // A write cut short by a crash leaves a partial last entry; it is skipped.
    while at + 4 <= bytes.len() {
        let len = u32::from_le_bytes([bytes[at], bytes[at + 1], bytes[at + 2], bytes[at + 3]]) as usize;
        at += 4;
        if at + len > bytes.len() {
            break;
        }
        out.push(Arc::new(bytes[at..at + len].to_vec()));
        at += len;
    }
    out
}

impl Shares {
    pub fn new(dir: PathBuf) -> Self {
        Shares { dir, rooms: Mutex::new(HashMap::new()), next_conn: AtomicU64::new(1) }
    }

    pub fn dir(&self) -> &std::path::Path {
        &self.dir
    }

    fn doc_path(&self, id: &str) -> PathBuf {
        self.dir.join(format!("{id}.ydoc"))
    }

    fn meta_path(&self, id: &str) -> PathBuf {
        self.dir.join(format!("{id}.json"))
    }

    fn read_meta(&self, id: &str) -> Option<Value> {
        let text = std::fs::read_to_string(self.meta_path(id)).ok()?;
        serde_json::from_str(&text).ok()
    }

    /// The room for a drawing, loaded from disk when nobody is in it yet.
    fn room(&self, id: &str) -> Option<Arc<Room>> {
        let mut rooms = self.rooms.lock().unwrap();
        if let Some(room) = rooms.get(id) {
            return Some(room.clone());
        }
        let bytes = std::fs::read(self.doc_path(id)).ok()?;
        let view_only = self.read_meta(id).is_some_and(|m| m["access"] == "view");
        let updates = decode_updates(&bytes);
        let total = updates.iter().map(|u| u.len()).sum();
        let (tx, _) = broadcast::channel(1024);
        let room = Arc::new(Room {
            id: id.to_string(),
            data: Mutex::new(RoomData { updates, bytes: total, peers: HashMap::new(), view_only }),
            tx,
        });
        rooms.insert(id.to_string(), room.clone());
        Some(room)
    }

    fn append(&self, id: &str, update: &[u8]) -> std::io::Result<()> {
        let mut file = std::fs::OpenOptions::new().append(true).create(true).open(self.doc_path(id))?;
        let mut entry = Vec::with_capacity(update.len() + 4);
        entry.extend_from_slice(&(update.len() as u32).to_le_bytes());
        entry.extend_from_slice(update);
        file.write_all(&entry)
    }

    fn rewrite(&self, id: &str, updates: &[Arc<Vec<u8>>]) -> std::io::Result<()> {
        let tmp = self.dir.join(format!("{id}.ydoc.tmp"));
        std::fs::write(&tmp, encode_updates(updates))?;
        std::fs::rename(tmp, self.doc_path(id))
    }

    /// Forget a room once its last person has left; the file stays.
    fn leave(&self, room: &Arc<Room>, conn: u64) {
        let mut rooms = self.rooms.lock().unwrap();
        let mut data = room.data.lock().unwrap();
        data.peers.remove(&conn);
        if data.peers.is_empty() {
            rooms.remove(&room.id);
        }
    }
}

#[derive(serde::Deserialize)]
pub struct CreateQuery {
    name: Option<String>,
    owner: Option<String>,
}

/// `GET /api/share`: is sharing turned on?
pub async fn config(State(state): State<Arc<AppState>>) -> Response {
    let body = json!({ "enabled": state.shares.is_some() });
    crate::json(StatusCode::OK, body.to_string())
}

/// `POST /api/shares?name=..&owner=..` with the first state of the document as the body.
pub async fn create(
    State(state): State<Arc<AppState>>,
    Query(query): Query<CreateQuery>,
    headers: HeaderMap,
    body: Body,
) -> Response {
    let Some(shares) = &state.shares else {
        return json_error(StatusCode::NOT_FOUND, "Sharing is turned off on this server.");
    };
    // A web page elsewhere cannot send this content type without asking first (CORS).
    let is_binary = headers
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .is_some_and(|v| v.trim().eq_ignore_ascii_case("application/octet-stream"));
    if !is_binary {
        return json_error(StatusCode::UNSUPPORTED_MEDIA_TYPE, "Send application/octet-stream.");
    }
    let Ok(bytes) = axum::body::to_bytes(body, MAX_MESSAGE).await else {
        return json_error(StatusCode::PAYLOAD_TOO_LARGE, "The drawing is too large to share.");
    };
    if bytes.is_empty() {
        return json_error(StatusCode::BAD_REQUEST, "The drawing is empty.");
    }
    if let Err(error) = std::fs::create_dir_all(&shares.dir) {
        eprintln!("Cannot create {}: {error}", shares.dir.display());
        return json_error(StatusCode::INTERNAL_SERVER_ERROR, "The server cannot store shared drawings.");
    }
    let mut id = random_text(12);
    while shares.doc_path(&id).exists() {
        id = random_text(12);
    }
    let owner_key = random_text(32);
    let meta = json!({
        "name": clip(query.name.as_deref().unwrap_or(""), 200),
        "ownerName": clip(query.owner.as_deref().unwrap_or(""), 60),
        "ownerKey": owner_key,
        "access": "edit",
        "created": now_ms(),
    });
    let written = std::fs::write(shares.meta_path(&id), meta.to_string())
        .and_then(|_| shares.rewrite(&id, &[Arc::new(bytes.to_vec())]));
    if let Err(error) = written {
        eprintln!("Cannot store shared drawing {id}: {error}");
        return json_error(StatusCode::INTERNAL_SERVER_ERROR, "The server could not store the drawing.");
    }
    crate::json(StatusCode::OK, json!({ "id": id, "ownerKey": owner_key }).to_string())
}

/// `GET /api/shares/<id>`: what the join dialog shows before connecting.
pub async fn info(State(state): State<Arc<AppState>>, Path(id): Path<String>) -> Response {
    let Some(shares) = &state.shares else {
        return json_error(StatusCode::NOT_FOUND, "Sharing is turned off on this server.");
    };
    let meta = if valid_id(&id) { shares.read_meta(&id) } else { None };
    match meta {
        Some(meta) => crate::json(
            StatusCode::OK,
            json!({ "id": id, "name": meta["name"], "ownerName": meta["ownerName"] }).to_string(),
        ),
        None => json_error(StatusCode::NOT_FOUND, "This shared drawing does not exist, or sharing was stopped."),
    }
}

/// `GET /d/<id>`: the link people send each other. The app itself lives at `/`.
pub async fn link(Path(id): Path<String>) -> Response {
    if !valid_id(&id) {
        return (StatusCode::NOT_FOUND, "Not found.").into_response();
    }
    Redirect::to(&format!("/?d={id}")).into_response()
}

/// `GET /api/shares/<id>/live`: the WebSocket for one drawing.
pub async fn live(State(state): State<Arc<AppState>>, Path(id): Path<String>, ws: WebSocketUpgrade) -> Response {
    let Some(shares) = state.shares.clone() else {
        return json_error(StatusCode::NOT_FOUND, "Sharing is turned off on this server.");
    };
    if !valid_id(&id) || shares.read_meta(&id).is_none() {
        return json_error(StatusCode::NOT_FOUND, "This shared drawing does not exist.");
    }
    ws.max_message_size(MAX_MESSAGE).on_upgrade(move |socket| async move {
        session(shares, id, socket).await;
    })
}

fn owner_key_matches(meta: &Value, key: Option<&str>) -> bool {
    let Some(expected) = meta["ownerKey"].as_str() else { return false };
    let Some(key) = key else { return false };
    // Compare every byte, so the time taken does not tell how much was right.
    expected.len() == key.len() && expected.bytes().zip(key.bytes()).fold(0u8, |acc, (a, b)| acc | (a ^ b)) == 0
}

/// The drawing's meta file, if `headers` carry its owner key; otherwise the error to answer with.
fn check_owner(shares: &Shares, id: &str, headers: &HeaderMap) -> Result<Value, Response> {
    let meta = if valid_id(id) { shares.read_meta(id) } else { None };
    let Some(meta) = meta else {
        return Err(json_error(StatusCode::NOT_FOUND, "This shared drawing does not exist."));
    };
    let key = headers.get("x-owner-key").and_then(|v| v.to_str().ok());
    if !owner_key_matches(&meta, key) {
        return Err(json_error(StatusCode::FORBIDDEN, "Only the person who shared this drawing can do that."));
    }
    Ok(meta)
}

fn write_meta(shares: &Shares, id: &str, meta: &Value) -> std::io::Result<()> {
    let tmp = shares.dir.join(format!("{id}.json.tmp"));
    std::fs::write(&tmp, meta.to_string())?;
    std::fs::rename(tmp, shares.meta_path(id))
}

/// Tell everyone in the drawing it is closed here, and disconnect them.
fn close_room(shares: &Shares, id: &str, notice: Value) {
    let room = shares.rooms.lock().unwrap().remove(id);
    if let Some(room) = room {
        let _ = room.tx.send((SERVER, text(notice)));
        let _ = room.tx.send((SERVER, Message::Close(None)));
    }
}

#[derive(serde::Deserialize)]
pub struct AccessBody {
    access: String,
}

/// `POST /api/shares/<id>/access` `{"access":"edit"|"view"}`, by the owner.
pub async fn set_access(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
    headers: HeaderMap,
    axum::Json(body): axum::Json<AccessBody>,
) -> Response {
    let Some(shares) = &state.shares else {
        return json_error(StatusCode::NOT_FOUND, "Sharing is turned off on this server.");
    };
    let mut meta = match check_owner(shares, &id, &headers) {
        Ok(meta) => meta,
        Err(response) => return response,
    };
    let view_only = match body.access.as_str() {
        "view" => true,
        "edit" => false,
        _ => return json_error(StatusCode::BAD_REQUEST, "Access must be \"edit\" or \"view\"."),
    };
    meta["access"] = if view_only { "view" } else { "edit" }.into();
    if write_meta(shares, &id, &meta).is_err() {
        return json_error(StatusCode::INTERNAL_SERVER_ERROR, "The server could not save the change.");
    }
    let room = shares.rooms.lock().unwrap().get(&id).cloned();
    if let Some(room) = room {
        room.data.lock().unwrap().view_only = view_only;
        let _ = room.tx.send((SERVER, text(json!({ "t": "access", "access": meta["access"] }))));
    }
    crate::json(StatusCode::OK, json!({ "access": meta["access"] }).to_string())
}

/// `POST /api/shares/<id>/relink`, by the owner: a new address; the old one stops working.
pub async fn relink(State(state): State<Arc<AppState>>, Path(id): Path<String>, headers: HeaderMap) -> Response {
    let Some(shares) = &state.shares else {
        return json_error(StatusCode::NOT_FOUND, "Sharing is turned off on this server.");
    };
    if let Err(response) = check_owner(shares, &id, &headers) {
        return response;
    }
    let mut next = random_text(12);
    while shares.doc_path(&next).exists() {
        next = random_text(12);
    }
    close_room(shares, &id, json!({ "t": "closed", "reason": "relinked" }));
    let moved = std::fs::rename(shares.doc_path(&id), shares.doc_path(&next))
        .and_then(|_| std::fs::rename(shares.meta_path(&id), shares.meta_path(&next)));
    if let Err(error) = moved {
        eprintln!("Cannot move shared drawing {id}: {error}");
        return json_error(StatusCode::INTERNAL_SERVER_ERROR, "The server could not make a new link.");
    }
    crate::json(StatusCode::OK, json!({ "id": next }).to_string())
}

/// `DELETE /api/shares/<id>`, by the owner: the drawing is removed from the server.
pub async fn stop(State(state): State<Arc<AppState>>, Path(id): Path<String>, headers: HeaderMap) -> Response {
    let Some(shares) = &state.shares else {
        return json_error(StatusCode::NOT_FOUND, "Sharing is turned off on this server.");
    };
    let meta = match check_owner(shares, &id, &headers) {
        Ok(meta) => meta,
        Err(response) => return response,
    };
    close_room(shares, &id, json!({ "t": "closed", "reason": "stopped", "by": meta["ownerName"] }));
    let _ = std::fs::remove_file(shares.doc_path(&id));
    let _ = std::fs::remove_file(shares.meta_path(&id));
    crate::json(StatusCode::OK, json!({ "stopped": true }).to_string())
}

fn text(value: Value) -> Message {
    Message::Text(value.to_string().into())
}

fn peer_json(conn: u64, peer: &Peer) -> Value {
    json!({ "id": conn, "name": peer.name, "color": peer.color, "page": peer.page, "state": peer.state, "owner": peer.owner })
}

async fn session(shares: Arc<Shares>, id: String, mut socket: WebSocket) {
    // The first message must say who this is.
    let hello = loop {
        match socket.recv().await {
            Some(Ok(Message::Text(t))) => match serde_json::from_str::<Value>(&t) {
                Ok(v) if v["t"] == "hello" => break v,
                _ => return,
            },
            Some(Ok(Message::Ping(_) | Message::Pong(_))) => continue,
            _ => return,
        }
    };
    let color = clip(hello["color"].as_str().unwrap_or(""), 9);
    let peer = Peer {
        name: clip(hello["name"].as_str().unwrap_or("Someone"), 60),
        color: if color.starts_with('#') && color[1..].bytes().all(|b| b.is_ascii_hexdigit()) { color } else { "#6b7580".into() },
        page: clip(hello["page"].as_str().unwrap_or(""), 64),
        state: Value::Null,
        owner: shares.read_meta(&id).is_some_and(|meta| owner_key_matches(&meta, hello["ownerKey"].as_str())),
    };
    let Some(room) = shares.room(&id) else { return };
    let conn = shares.next_conn.fetch_add(1, Ordering::Relaxed);

    // Join under the lock, so no update falls between the copy and the subscription.
    let (mut rx, stored, others, view_only) = {
        let mut data = room.data.lock().unwrap();
        let others: Vec<Value> = data.peers.iter().map(|(c, p)| peer_json(*c, p)).collect();
        data.peers.insert(conn, peer.clone());
        let _ = room.tx.send((conn, text(json!({ "t": "join", "peer": peer_json(conn, &peer) }))));
        (room.tx.subscribe(), data.updates.clone(), others, data.view_only)
    };

    let welcome = json!({
        "t": "welcome",
        "you": conn,
        "peers": others,
        "owner": peer.owner,
        "access": if view_only { "view" } else { "edit" },
    });
    let mut ok = socket.send(text(welcome)).await.is_ok();
    for update in &stored {
        if !ok {
            break;
        }
        let mut frame = Vec::with_capacity(update.len() + 1);
        frame.push(1u8);
        frame.extend_from_slice(update);
        ok = socket.send(Message::Binary(frame.into())).await.is_ok();
    }
    if ok {
        let compact = stored.len() > COMPACT_AFTER;
        ok = socket.send(text(json!({ "t": "synced", "count": stored.len(), "compact": compact }))).await.is_ok();
    }

    while ok {
        tokio::select! {
            incoming = socket.recv() => {
                let Some(Ok(message)) = incoming else { break };
                ok = handle(&shares, &room, conn, peer.owner, &mut socket, message).await;
            }
            outgoing = rx.recv() => match outgoing {
                Ok((_, Message::Close(_))) => {
                    let _ = socket.send(Message::Close(None)).await;
                    break;
                }
                Ok((from, message)) if from != conn => ok = socket.send(message).await.is_ok(),
                Ok(_) => {}
                // Fell too far behind: close, and the browser reconnects and catches up.
                Err(_) => break,
            }
        }
    }

    shares.leave(&room, conn);
    let _ = room.tx.send((conn, text(json!({ "t": "leave", "id": conn }))));
}

/// One message from a browser. False ends the connection.
async fn handle(shares: &Shares, room: &Arc<Room>, conn: u64, owner: bool, socket: &mut WebSocket, message: Message) -> bool {
    match message {
        Message::Binary(bytes) if bytes.first() == Some(&1) && bytes.len() > 1 => {
            let update = bytes[1..].to_vec();
            let refused = {
                let mut data = room.data.lock().unwrap();
                if data.view_only && !owner {
                    Some("This drawing is view only, so your change was not kept.")
                } else if data.bytes + update.len() > MAX_DRAWING {
                    Some("The drawing has reached the server's size limit, so the last change was not kept.")
                } else if let Err(error) = shares.append(&room.id, &update) {
                    eprintln!("Cannot store a change to shared drawing {}: {error}", room.id);
                    Some("The server could not store the last change.")
                } else {
                    data.bytes += update.len();
                    data.updates.push(Arc::new(update));
                    let _ = room.tx.send((conn, Message::Binary(bytes.clone())));
                    None
                }
            };
            match refused {
                Some(reason) => socket.send(text(json!({ "t": "error", "message": reason }))).await.is_ok(),
                None => true,
            }
        }
        Message::Binary(bytes) if bytes.first() == Some(&2) && bytes.len() > 5 => {
            let base = u32::from_le_bytes([bytes[1], bytes[2], bytes[3], bytes[4]]) as usize;
            let snapshot = Arc::new(bytes[5..].to_vec());
            let mut data = room.data.lock().unwrap();
            if base == 0 || base > data.updates.len() || (data.view_only && !owner) {
                return true;
            }
            let mut next = vec![snapshot];
            next.extend(data.updates[base..].iter().cloned());
            if shares.rewrite(&room.id, &next).is_ok() {
                data.bytes = next.iter().map(|u| u.len()).sum();
                data.updates = next;
            }
            true
        }
        Message::Text(t) => {
            let Ok(v) = serde_json::from_str::<Value>(&t) else { return true };
            if v["t"] == "presence" {
                let page = clip(v["page"].as_str().unwrap_or(""), 64);
                let state = match &v["state"] {
                    Value::Object(_) if v["state"].to_string().len() <= MAX_PRESENCE => v["state"].clone(),
                    _ => Value::Null,
                };
                let peer = {
                    let mut data = room.data.lock().unwrap();
                    data.peers.get_mut(&conn).map(|p| {
                        p.page = page;
                        p.state = state;
                        p.clone()
                    })
                };
                if let Some(peer) = peer {
                    let mut out = peer_json(conn, &peer);
                    out["t"] = "presence".into();
                    let _ = room.tx.send((conn, text(out)));
                }
            }
            true
        }
        Message::Close(_) => false,
        _ => true,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stored_updates_read_back() {
        let updates = vec![Arc::new(vec![1, 2, 3]), Arc::new(vec![]), Arc::new(vec![9; 300])];
        let mut bytes = encode_updates(&updates);
        assert_eq!(decode_updates(&bytes), updates);
        bytes.extend_from_slice(&[10, 0, 0, 0, 1]);
        assert_eq!(decode_updates(&bytes), updates, "a cut-off last entry is skipped");
    }

    #[test]
    fn ids_are_checked() {
        let id = random_text(12);
        assert!(valid_id(&id));
        assert!(!valid_id("../etc/passw"));
        assert!(!valid_id("short"));
    }

    #[test]
    fn owner_key_is_checked() {
        let meta = json!({ "ownerKey": "abc123" });
        assert!(owner_key_matches(&meta, Some("abc123")));
        assert!(!owner_key_matches(&meta, Some("abc124")));
        assert!(!owner_key_matches(&meta, Some("abc12")));
        assert!(!owner_key_matches(&meta, None));
        assert!(!owner_key_matches(&json!({}), Some("")));
    }
}
