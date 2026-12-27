//! SSE plumbing (owner: server). Each client gets a queue of preformatted frames; the lab actor
//! writes, the response body drains.
//!
//! Node buffers a slow client without limit (`res.write`). Here a client that stops reading
//! (suspended tab, sleeping phone on Wi-Fi, a LAN peer with a zero window) is cut once more than
//! [`MAX_QUEUED_BYTES`] of live frames wait for it: its queue is freed at once and its body ends
//! the next time hyper polls it. The initial frames (snapshot, last sys) do not count, so a big
//! snapshot never kicks a healthy client.
//!
//! Disconnects: hyper drops the response body when the peer goes away, and [`SseBody`]'s drop
//! guard runs its `on_drop` hook (the route sets it to send `Cmd::Unsubscribe`), so the lab sees
//! the client leave at once (Node's `req.on('close')`), not on the next write.

use bytes::Bytes;
use http_body::{Body, Frame};
use indexmap::IndexMap;
use std::collections::VecDeque;
use std::convert::Infallible;
use std::pin::Pin;
use std::sync::{Arc, Mutex};
use std::task::{Context, Poll, Waker};

pub type ClientId = u64;

/// Live-frame bytes one client may have waiting before it is dropped as stalled.
pub const MAX_QUEUED_BYTES: usize = 1 << 20;

/// Runs once when the body is dropped (client gone, or the response finished).
pub type DropHook = Box<dyn FnOnce() + Send + Sync>;

#[derive(Debug, Default)]
struct Queue {
    /// (frame, counts toward `live_bytes`)
    q: VecDeque<(Bytes, bool)>,
    live_bytes: usize,
    /// No more frames: the body ends once `q` is drained.
    closed: bool,
    /// The body was dropped (peer gone).
    body_gone: bool,
    waker: Option<Waker>,
}

type Shared = Arc<Mutex<Queue>>;

fn lock(s: &Shared) -> std::sync::MutexGuard<'_, Queue> {
    s.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
}

impl Queue {
    fn wake(&mut self) {
        if let Some(w) = self.waker.take() {
            w.wake();
        }
    }
    fn close(&mut self) {
        self.closed = true;
        self.wake();
    }
    /// Queue one live frame; false when the client is gone or just overflowed (then dropped).
    fn push_live(&mut self, b: Bytes) -> bool {
        if self.body_gone || self.closed {
            return false;
        }
        if self.live_bytes + b.len() > MAX_QUEUED_BYTES {
            self.q.clear();
            self.live_bytes = 0;
            self.close();
            return false;
        }
        self.live_bytes += b.len();
        self.q.push_back((b, true));
        self.wake();
        true
    }
}

/// Connected `/stream` clients, in connect order (JS Set order).
#[derive(Debug, Default)]
pub struct Clients {
    next: ClientId,
    /// queue, and does it get the output of jobs?
    map: IndexMap<ClientId, (Shared, bool)>,
}

impl Clients {
    pub fn new() -> Self {
        Self::default()
    }
    /// Register a client whose queue already holds `initial` frames (written before any live frame).
    /// `output`: may it see what background jobs wrote?
    pub fn add(&mut self, initial: Vec<String>, output: bool) -> (ClientId, SseBody) {
        let q = Queue { q: initial.into_iter().map(|f| (Bytes::from(f), false)).collect(), ..Queue::default() };
        let shared = Arc::new(Mutex::new(q));
        self.next += 1;
        self.map.insert(self.next, (shared.clone(), output));
        (self.next, SseBody { q: shared, on_drop: None })
    }
    /// Returns true when the client was known (the caller then runs sysWatch).
    pub fn remove(&mut self, id: ClientId) -> bool {
        match self.map.shift_remove(&id) {
            Some((s, _)) => {
                lock(&s).close();
                true
            }
            None => false,
        }
    }
    pub fn len(&self) -> usize {
        self.map.len()
    }
    pub fn is_empty(&self) -> bool {
        self.map.is_empty()
    }
    /// Write one frame to every client, or `less` to those that do not get the output of jobs; clients
    /// whose body is gone, or that stalled past [`MAX_QUEUED_BYTES`], are dropped (ids returned).
    pub fn broadcast(&mut self, frame: &str, less: Option<&str>) -> Vec<ClientId> {
        let b = Bytes::copy_from_slice(frame.as_bytes());
        let less = less.map_or(b.clone(), |f| Bytes::copy_from_slice(f.as_bytes()));
        let write = |(s, output): &(Shared, bool)| lock(s).push_live(if *output { b.clone() } else { less.clone() });
        let gone: Vec<ClientId> = self.map.iter().filter(|(_, c)| !write(c)).map(|(id, _)| *id).collect();
        for id in &gone {
            self.map.shift_remove(id);
        }
        gone
    }
    /// `res.end()` for everyone (close()).
    pub fn close_all(&mut self) {
        for (s, _) in self.map.values() {
            lock(s).close();
        }
        self.map.clear();
    }
}

/// Streaming response body of one `/stream` client. Ends when the lab closes its queue.
pub struct SseBody {
    q: Shared,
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
        f.debug_struct("SseBody").field("q", &self.q).field("on_drop", &self.on_drop.is_some()).finish()
    }
}

impl Drop for SseBody {
    fn drop(&mut self) {
        {
            let mut q = lock(&self.q);
            q.body_gone = true;
            q.q.clear();
            q.waker = None;
        }
        if let Some(f) = self.on_drop.take() {
            f();
        }
    }
}

impl Body for SseBody {
    type Data = Bytes;
    type Error = Infallible;
    fn poll_frame(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Option<Result<Frame<Bytes>, Infallible>>> {
        let mut q = lock(&self.q);
        if let Some((b, live)) = q.q.pop_front() {
            if live {
                q.live_bytes -= b.len();
            }
            return Poll::Ready(Some(Ok(Frame::data(b))));
        }
        if q.closed {
            return Poll::Ready(None);
        }
        q.waker = Some(cx.waker().clone());
        Poll::Pending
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
        let (id, mut body) = c.add(vec!["a".into(), "b".into()], true);
        assert_eq!(c.len(), 1);
        assert!(c.broadcast("c", None).is_empty());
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
        let (id, mut body) = c.add(Vec::new(), true);
        let hit = Arc::new(AtomicBool::new(false));
        let h = hit.clone();
        body.on_drop(move || h.store(true, Ordering::SeqCst));
        drop(body);
        assert!(hit.load(Ordering::SeqCst));
        assert_eq!(c.broadcast("x", None), vec![id]);
        assert!(c.is_empty());
    }

    #[tokio::test]
    async fn who_does_not_get_the_output_of_jobs_gets_the_other_frame() {
        let mut c = Clients::new();
        let ((_, mut here), (_, mut there)) = (c.add(Vec::new(), true), c.add(Vec::new(), false));
        c.broadcast("all", None);
        c.broadcast("full", Some("less"));
        for (body, want) in [(&mut here, "full"), (&mut there, "less")] {
            for w in ["all", want] {
                assert_eq!(body.frame().await.unwrap().unwrap().into_data().unwrap(), w);
            }
        }
    }

    #[tokio::test]
    async fn stalled_client_is_cut_and_its_queue_freed() {
        let mut c = Clients::new();
        let big = "x".repeat(MAX_QUEUED_BYTES); // initial frames do not count
        let (id, mut body) = c.add(vec![big], true);
        let (ok, mut ok_body) = c.add(Vec::new(), true);
        let frame = "y".repeat(64 * 1024);
        let mut cut = Vec::new();
        for _ in 0..(MAX_QUEUED_BYTES / frame.len()) {
            assert!(c.broadcast(&frame, None).is_empty());
            // the healthy client keeps reading
            assert_eq!(ok_body.frame().await.unwrap().unwrap().into_data().unwrap().len(), frame.len());
        }
        cut.extend(c.broadcast(&frame, None));
        assert_eq!(cut, vec![id], "the stalled one goes, the reader stays");
        assert_eq!(c.len(), 1);
        assert_eq!(lock(&body.q).q.len(), 0, "queue freed at once");
        assert!(body.frame().await.is_none(), "its body ends");
        assert!(!c.remove(id));
        assert!(c.remove(ok));
        assert!(ok_body.frame().await.unwrap().is_ok(), "frame queued before remove still drains");
        assert!(ok_body.frame().await.is_none());
    }
}
