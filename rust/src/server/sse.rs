//! SSE plumbing (owner: server). Each client gets an unbounded queue of preformatted frames
//! (Node buffers without limit); the lab actor writes, the response body drains.
//!
//! Disconnects: hyper drops the response body when the peer goes away, and [`SseBody`]'s drop
//! guard runs its `on_drop` hook (the route sets it to send `Cmd::Unsubscribe`), so the lab sees
//! the client leave at once (Node's `req.on('close')`), not on the next write.

use bytes::Bytes;
use http_body::{Body, Frame};
use indexmap::IndexMap;
use std::convert::Infallible;
use std::pin::Pin;
use std::task::{Context, Poll};
use tokio::sync::mpsc;

pub type ClientId = u64;

/// Runs once when the body is dropped (client gone, or the response finished).
pub type DropHook = Box<dyn FnOnce() + Send + Sync>;

/// Connected `/stream` clients, in connect order (JS Set order).
#[derive(Debug, Default)]
pub struct Clients {
    next: ClientId,
    map: IndexMap<ClientId, mpsc::UnboundedSender<Bytes>>,
}

impl Clients {
    pub fn new() -> Self {
        Self::default()
    }
    /// Register a client whose queue already holds `initial` frames (written before any live frame).
    pub fn add(&mut self, initial: Vec<String>) -> (ClientId, SseBody) {
        let (tx, rx) = mpsc::unbounded_channel();
        for f in initial {
            let _ = tx.send(Bytes::from(f));
        }
        self.next += 1;
        self.map.insert(self.next, tx);
        (self.next, SseBody { rx, on_drop: None })
    }
    /// Returns true when the client was known (the caller then runs sysWatch).
    pub fn remove(&mut self, id: ClientId) -> bool {
        self.map.shift_remove(&id).is_some()
    }
    pub fn len(&self) -> usize {
        self.map.len()
    }
    pub fn is_empty(&self) -> bool {
        self.map.is_empty()
    }
    /// Write one frame to every client; clients whose body is gone are dropped (ids returned).
    pub fn broadcast(&mut self, frame: &str) -> Vec<ClientId> {
        let b = Bytes::copy_from_slice(frame.as_bytes());
        let gone: Vec<ClientId> =
            self.map.iter().filter(|(_, tx)| tx.send(b.clone()).is_err()).map(|(id, _)| *id).collect();
        for id in &gone {
            self.map.shift_remove(id);
        }
        gone
    }
    /// `res.end()` for everyone (close()).
    pub fn close_all(&mut self) {
        self.map.clear();
    }
}

/// Streaming response body of one `/stream` client. Ends when the lab drops the sender.
pub struct SseBody {
    rx: mpsc::UnboundedReceiver<Bytes>,
    on_drop: Option<DropHook>,
}

impl SseBody {
    /// Run `f` when this body is dropped (the route sends `Cmd::Unsubscribe(id)` from it).
    pub fn on_drop(&mut self, f: impl FnOnce() + Send + Sync + 'static) {
        self.on_drop = Some(Box::new(f));
    }
}

impl std::fmt::Debug for SseBody {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("SseBody").field("rx", &self.rx).field("on_drop", &self.on_drop.is_some()).finish()
    }
}

impl Drop for SseBody {
    fn drop(&mut self) {
        if let Some(f) = self.on_drop.take() {
            f();
        }
    }
}

impl Body for SseBody {
    type Data = Bytes;
    type Error = Infallible;
    fn poll_frame(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Option<Result<Frame<Bytes>, Infallible>>> {
        self.rx.poll_recv(cx).map(|o| o.map(|b| Ok(Frame::data(b))))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use http_body_util::BodyExt;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::Arc;

    #[tokio::test]
    async fn initial_frames_first_then_live_then_end() {
        let mut c = Clients::new();
        let (id, mut body) = c.add(vec!["a".into(), "b".into()]);
        assert_eq!(c.len(), 1);
        assert!(c.broadcast("c").is_empty());
        c.close_all();
        let mut got = Vec::new();
        while let Some(f) = body.frame().await {
            got.push(f.unwrap().into_data().unwrap());
        }
        assert_eq!(got, vec![Bytes::from("a"), Bytes::from("b"), Bytes::from("c")]);
        assert!(!c.remove(id));
    }

    #[test]
    fn drop_guard_runs_once_and_dead_clients_are_pruned() {
        let mut c = Clients::new();
        let (id, mut body) = c.add(Vec::new());
        let hit = Arc::new(AtomicBool::new(false));
        let h = hit.clone();
        body.on_drop(move || h.store(true, Ordering::SeqCst));
        drop(body);
        assert!(hit.load(Ordering::SeqCst));
        assert_eq!(c.broadcast("x"), vec![id]);
        assert!(c.is_empty());
    }
}
