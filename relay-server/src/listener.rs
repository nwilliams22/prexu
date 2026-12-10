//! Accept loop for the relay, shared by the TLS and plaintext listeners.
//!
//! Protects the relay against slow-loris style resource exhaustion:
//!
//! - A TLS handshake that does not finish within [`TLS_HANDSHAKE_TIMEOUT`]
//!   is dropped.
//! - An HTTP/1 request head that is not complete within
//!   [`HEADER_READ_TIMEOUT`] closes the connection. hyper starts this timer
//!   as soon as it waits for a request, so a connection that never sends a
//!   byte (or idles between keep-alive requests) is closed too.
//! - At most [`MAX_CONNECTIONS`] connections, and at most
//!   [`MAX_CONNECTIONS_PER_IP`] from one address, may be in their
//!   unauthenticated phase at once. A connection holds its slot through the
//!   TLS handshake and HTTP phase; a WebSocket upgrade carries the slot into
//!   the WebSocket handler, which releases it once Plex authentication
//!   finishes. Connections over the cap are closed immediately on accept.

use std::convert::Infallible;
use std::net::{IpAddr, SocketAddr};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use axum::Router;
use dashmap::DashMap;
use hyper_util::rt::{TokioIo, TokioTimer};
use tokio::io::{AsyncRead, AsyncWrite};
use tokio::net::TcpListener;
use tokio::sync::{OwnedSemaphorePermit, Semaphore};
use tokio_rustls::TlsAcceptor;
use tracing::{debug, warn};

/// Time allowed for a client to complete the TLS handshake.
pub const TLS_HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(10);
/// Time allowed for a client to send a complete HTTP request head,
/// measured from when the server starts waiting for it.
pub const HEADER_READ_TIMEOUT: Duration = Duration::from_secs(10);
/// Global cap on connections that have not finished authenticating.
pub const MAX_CONNECTIONS: usize = 1024;
/// Per-address cap on connections that have not finished authenticating.
pub const MAX_CONNECTIONS_PER_IP: usize = 32;

/// Timeouts and connection caps applied by [`serve`].
#[derive(Debug, Clone)]
pub struct ListenerLimits {
    pub tls_handshake_timeout: Duration,
    pub header_read_timeout: Duration,
    pub max_connections: usize,
    /// `None` disables the per-address cap, which is required behind a
    /// reverse proxy where every connection shares the proxy's address.
    pub max_connections_per_ip: Option<usize>,
}

impl Default for ListenerLimits {
    fn default() -> Self {
        Self {
            tls_handshake_timeout: TLS_HANDSHAKE_TIMEOUT,
            header_read_timeout: HEADER_READ_TIMEOUT,
            max_connections: MAX_CONNECTIONS,
            max_connections_per_ip: Some(MAX_CONNECTIONS_PER_IP),
        }
    }
}

/// Counts unauthenticated connections globally and per address.
#[derive(Clone)]
pub struct ConnectionLimiter {
    global: Arc<Semaphore>,
    per_ip: Arc<DashMap<IpAddr, usize>>,
    per_ip_max: Option<usize>,
}

impl ConnectionLimiter {
    pub fn new(max_connections: usize, max_connections_per_ip: Option<usize>) -> Self {
        Self {
            global: Arc::new(Semaphore::new(max_connections)),
            per_ip: Arc::new(DashMap::new()),
            per_ip_max: max_connections_per_ip,
        }
    }

    /// Reserve a slot for a connection from `ip`, or `None` when a cap is hit.
    pub fn try_acquire(&self, ip: IpAddr) -> Option<ConnectionSlot> {
        let permit = self.global.clone().try_acquire_owned().ok()?;
        if let Some(max) = self.per_ip_max {
            let mut count = self.per_ip.entry(ip).or_insert(0);
            if *count >= max {
                return None;
            }
            *count += 1;
        }
        Some(ConnectionSlot {
            _permit: permit,
            ip,
            per_ip: self.per_ip_max.map(|_| self.per_ip.clone()),
        })
    }

    /// Number of slots currently held by `ip` (0 when the per-IP cap is off).
    pub fn held_by(&self, ip: IpAddr) -> usize {
        self.per_ip.get(&ip).map(|c| *c).unwrap_or(0)
    }
}

/// A reserved connection slot; released when dropped.
pub struct ConnectionSlot {
    _permit: OwnedSemaphorePermit,
    ip: IpAddr,
    per_ip: Option<Arc<DashMap<IpAddr, usize>>>,
}

impl Drop for ConnectionSlot {
    fn drop(&mut self) {
        if let Some(map) = &self.per_ip {
            map.remove_if_mut(&self.ip, |_, count| {
                *count = count.saturating_sub(1);
                *count == 0
            });
        }
    }
}

/// The connection's slot, shared with request handlers through request
/// extensions so the WebSocket handler can keep it until auth completes.
#[derive(Clone)]
pub struct PreAuthSlot(Arc<Mutex<Option<ConnectionSlot>>>);

impl PreAuthSlot {
    fn new(slot: ConnectionSlot) -> Self {
        Self(Arc::new(Mutex::new(Some(slot))))
    }

    /// Take ownership of the slot. Returns `None` if already taken.
    pub fn take(&self) -> Option<ConnectionSlot> {
        self.0.lock().ok().and_then(|mut s| s.take())
    }
}

/// Accept connections forever, serving `app` over TLS when `tls` is set.
pub async fn serve(
    listener: TcpListener,
    app: Router,
    tls: Option<TlsAcceptor>,
    limits: ListenerLimits,
) {
    let limiter = ConnectionLimiter::new(limits.max_connections, limits.max_connections_per_ip);
    loop {
        let (tcp, remote) = match listener.accept().await {
            Ok(conn) => conn,
            Err(e) => {
                // EMFILE and friends: back off briefly instead of spinning.
                warn!("[relay:listener] accept failed: {}", e);
                tokio::time::sleep(Duration::from_millis(50)).await;
                continue;
            }
        };

        let Some(slot) = limiter.try_acquire(remote.ip()) else {
            debug!(addr = %remote, "[relay:listener] connection cap reached, closing");
            drop(tcp);
            continue;
        };

        let app = app.clone();
        let tls = tls.clone();
        let limits = limits.clone();
        tokio::spawn(async move {
            let slot = PreAuthSlot::new(slot);
            match tls {
                Some(acceptor) => {
                    match tokio::time::timeout(limits.tls_handshake_timeout, acceptor.accept(tcp))
                        .await
                    {
                        Ok(Ok(stream)) => {
                            serve_http(stream, remote, app, slot, &limits).await;
                        }
                        Ok(Err(e)) => {
                            debug!(addr = %remote, "[relay:listener] TLS handshake failed: {}", e);
                        }
                        Err(_) => {
                            debug!(addr = %remote, "[relay:listener] TLS handshake timed out");
                        }
                    }
                }
                None => serve_http(tcp, remote, app, slot, &limits).await,
            }
        });
    }
}

async fn serve_http<I>(
    io: I,
    remote: SocketAddr,
    app: Router,
    slot: PreAuthSlot,
    limits: &ListenerLimits,
) where
    I: AsyncRead + AsyncWrite + Unpin + Send + 'static,
{
    let service = hyper::service::service_fn(move |mut req: hyper::Request<_>| {
        req.extensions_mut().insert(slot.clone());
        req.extensions_mut()
            .insert(axum::extract::ConnectInfo(remote));
        let mut router = app.clone();
        async move {
            let resp: Result<_, Infallible> = tower::Service::call(&mut router, req).await;
            resp
        }
    });

    let mut builder = hyper::server::conn::http1::Builder::new();
    builder
        .timer(TokioTimer::new())
        .header_read_timeout(limits.header_read_timeout);
    if let Err(e) = builder
        .serve_connection(TokioIo::new(io), service)
        .with_upgrades()
        .await
    {
        debug!(addr = %remote, "[relay:listener] connection closed: {}", e);
    }
}
