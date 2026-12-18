//! SSE plumbing (owner: server). Each client gets an unbounded queue of preformatted frames
//! (Node buffers without limit); the lab actor writes, the response body drains.

use bytes::Bytes;
use http_body::{Body, Frame};
use indexmap::IndexMap;
use std::convert::Infallible;
use std::pin::Pin;
use std::task::{Context, Poll};
use tokio::sync::mpsc;

pub type ClientId = u64;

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
        (self.next, SseBody { rx })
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
#[derive(Debug)]
pub struct SseBody {
    rx: mpsc::UnboundedReceiver<Bytes>,
}

impl Body for SseBody {
    type Data = Bytes;
    type Error = Infallible;
    fn poll_frame(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Option<Result<Frame<Bytes>, Infallible>>> {
        self.rx.poll_recv(cx).map(|o| o.map(|b| Ok(Frame::data(b))))
    }
}
