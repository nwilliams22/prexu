use std::collections::VecDeque;
use std::sync::Arc;

use axum::extract::ws::{Message, WebSocket};
use futures::{SinkExt, StreamExt};
use tokio::sync::mpsc;
use tokio::time::{interval_at, Duration, Instant};
use tracing::{debug, info, warn};

use crate::access::NOT_AUTHORIZED;
use crate::client_limits::ClientKey;
use crate::listener::ConnectionSlot;
use crate::messages::{ClientMessage, ServerMessage};
use crate::plex_auth::{self, AuthFailure};
use crate::session;
use crate::state::{ConnectionHandle, SharedState};

/// Max messages per connection within the rate limit window.
const RATE_LIMIT_MAX: usize = 30;
/// Rate limit window duration.
const RATE_LIMIT_WINDOW: Duration = Duration::from_secs(1);

/// Handle a single WebSocket connection.
///
/// `pre_auth_slot` counts this connection against the listener's
/// unauthenticated-connection caps; it is released once auth finishes.
pub async fn handle_connection(
    ws: WebSocket,
    state: SharedState,
    pre_auth_slot: Option<ConnectionSlot>,
    client: ClientKey,
) {
    let (mut ws_sender, mut ws_receiver) = ws.split();
    // Writer channel carries `Arc<String>` so session broadcasts share one
    // allocation across all participants (see `session::broadcast_to_session`).
    let (tx, mut rx) = mpsc::channel::<Arc<String>>(crate::state::CHANNEL_CAPACITY);

    // Phase 1: Auth handshake (must receive auth within 10 seconds)
    let auth_result = tokio::time::timeout(Duration::from_secs(10), async {
        while let Some(Ok(msg)) = ws_receiver.next().await {
            if let Message::Text(text) = msg {
                if let Ok(ClientMessage::Auth { plex_token, .. }) = serde_json::from_str(&text) {
                    return Some(plex_token);
                }
            }
        }
        None
    })
    .await;

    let token = match auth_result {
        Ok(Some(t)) => t,
        _ => {
            let err = ServerMessage::AuthError {
                reason: "Auth timeout or invalid auth message".into(),
            };
            if let Ok(json) = serde_json::to_string(&err) {
                let _ = ws_sender.send(Message::Text(json.into())).await;
            }
            return;
        }
    };

    // Validate the Plex token server-side and, on a friends-only relay,
    // check friendship. Every refusal but rate limiting reads the same.
    let record = match plex_auth::authenticate(&state, &token, &client).await {
        Ok(record) => record,
        Err(failure) => {
            let reason = match failure {
                AuthFailure::Denied(_) => NOT_AUTHORIZED,
                AuthFailure::RateLimited => "Too many authentication attempts; try again later",
            };
            let err = ServerMessage::AuthError {
                reason: reason.into(),
            };
            if let Ok(json) = serde_json::to_string(&err) {
                let _ = ws_sender.send(Message::Text(json.into())).await;
            }
            return;
        }
    };

    drop(pre_auth_slot);

    let username = record.identity.username;
    let thumb = record.identity.thumb;

    info!("User authenticated via Plex token");
    debug!(user = %username, "[relay:auth] authenticated user");

    // Register connection
    {
        let _guard = state
            .session_operations
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        let old = state.connections.insert(
            username.clone(),
            ConnectionHandle {
                plex_username: username.clone(),
                plex_thumb: thumb.clone(),
                session_id: None,
                sender: tx.clone(),
            },
        );
        if let Some(old) = old {
            if let Some(session_id) = old.session_id {
                if let Some(session) = state.sessions.get(&session_id) {
                    if let Some(mut participant) = session.participants.get_mut(&username) {
                        if participant.sender.same_channel(&old.sender) {
                            participant.sender = tx.clone();
                            if let Some(mut conn) = state.connections.get_mut(&username) {
                                conn.session_id = Some(session_id);
                            }
                        }
                    }
                }
            }
            debug!(user = %username, "Superseded previous connection");
        }
    }

    // Send auth_ok
    let auth_ok = ServerMessage::AuthOk {
        plex_username: username.clone(),
    };
    if let Ok(json) = serde_json::to_string(&auth_ok) {
        let _ = tx.try_send(Arc::new(json));
    }

    // Check and enqueue under the session lock, so cancellation either filters
    // this invite or queues invite_revoked after it (never before a stale replay).
    if let Some(invites) = state.pending_invites.take(&username) {
        for invite in invites {
            let Some(session) = state.sessions.get(&invite.session_id) else {
                continue;
            };
            if !session.invited.contains(&username) || session.removed.contains(&username) {
                continue;
            }
            let msg = ServerMessage::PendingInvites {
                invites: vec![invite],
            };
            if let Ok(json) = serde_json::to_string(&msg) {
                let _ = tx.try_send(Arc::new(json));
            }
        }
    }

    // Phase 2: Spawn writer task (channel rx → WebSocket)
    let mut writer_handle = tokio::spawn(async move {
        while let Some(msg) = rx.recv().await {
            // `msg` is `Arc<String>`; borrow the inner str for the frame so a
            // shared broadcast payload is not cloned again on the way out.
            if ws_sender
                .send(Message::Text(msg.as_str().into()))
                .await
                .is_err()
            {
                break;
            }
        }
    });

    // Phase 3: Reader loop with keepalive and rate limiting.
    // `interval()` fires its first tick immediately; start one full period out
    // so a keepalive Pong never races the first broadcast on a freshly-connected
    // socket (prexu-waec — flaky WS integration tests). 30s cadence thereafter.
    let mut keepalive = interval_at(
        Instant::now() + state.keepalive_interval,
        state.keepalive_interval,
    );
    let state_clone = state.clone();
    let username_clone = username.clone();
    let thumb_clone = thumb.clone();
    let mut msg_timestamps: VecDeque<Instant> = VecDeque::new();

    // Friends-only relays re-check an open socket, so unfriending also ends a
    // connection that is already up (see `state::ACCESS_RECHECK_INTERVAL`).
    let friends_only = state.owner_plex_uuid.is_some();
    let mut recheck = interval_at(
        Instant::now() + state.access_recheck_interval,
        state.access_recheck_interval,
    );

    let mut last_activity = Instant::now();
    loop {
        tokio::select! {
            msg = ws_receiver.next() => {
                if matches!(&msg, Some(Ok(_))) {
                    last_activity = Instant::now();
                }
                match msg {
                    Some(Ok(Message::Text(text))) => {
                        // A replaced socket must not mutate the live connection's session.
                        if !state_clone.connections.get(&username_clone)
                            .is_some_and(|conn| conn.sender.same_channel(&tx)) {
                            break;
                        }
                        // Rate limiting: sliding window
                        let now = Instant::now();
                        while msg_timestamps.front().is_some_and(|t| now.duration_since(*t) > RATE_LIMIT_WINDOW) {
                            msg_timestamps.pop_front();
                        }
                        if msg_timestamps.len() >= RATE_LIMIT_MAX {
                            warn!(user = %username_clone, "Rate limit exceeded, disconnecting");
                            let err = ServerMessage::AuthError {
                                reason: "Rate limit exceeded".into(),
                            };
                            if let Ok(json) = serde_json::to_string(&err) {
                                let _ = tx.try_send(Arc::new(json));
                            }
                            break;
                        }
                        msg_timestamps.push_back(now);

                        if let Ok(ClientMessage::Invite { target_username, .. }) =
                            serde_json::from_str::<ClientMessage>(&text)
                        {
                            match check_invite(&state_clone, &token, &client, &target_username).await {
                                InviteCheck::Allowed => {}
                                InviteCheck::Refused(reason) => {
                                    send_json(&tx, &ServerMessage::SessionError { reason: reason.into() });
                                    continue;
                                }
                                InviteCheck::Revoked => {
                                    send_json(&tx, &ServerMessage::AuthError { reason: NOT_AUTHORIZED.into() });
                                    break;
                                }
                            }
                        }

                        handle_client_message(
                            &state_clone,
                            &username_clone,
                            &thumb_clone,
                            &text,
                            &tx,
                        );
                    }
                    Some(Ok(Message::Close(_))) | Some(Err(_)) | None => break,
                    _ => {} // Ignore binary, ping/pong handled by axum
                }
            }
            _ = tokio::time::sleep_until(last_activity + state.read_idle_timeout) => {
                warn!(user = %username_clone, "WebSocket read idle timeout, disconnecting");
                break;
            }
            _ = recheck.tick(), if friends_only => {
                match plex_auth::authenticate(&state_clone, &token, &client).await {
                    Err(AuthFailure::Denied(denial)) if denial.is_definite() => {
                        info!("[relay:auth] open connection no longer authorized; closing");
                        send_json(&tx, &ServerMessage::AuthError { reason: NOT_AUTHORIZED.into() });
                        break;
                    }
                    // plex.tv trouble or a rate limit says nothing about the
                    // account; keep the socket and try again next tick.
                    _ => {}
                }
            }
            _ = keepalive.tick() => {
                let pong = ServerMessage::Pong;
                if let Ok(json) = serde_json::to_string(&pong) {
                    if tx.try_send(Arc::new(json)).is_err() {
                        break;
                    }
                }
            }
        }
    }

    // Cleanup on disconnect
    info!("User disconnected");
    debug!(user = %username, "[relay:conn] disconnected user");
    {
        let _guard = state
            .session_operations
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        if let Some((_, handle)) = state
            .connections
            .remove_if(&username, |_, conn| conn.sender.same_channel(&tx))
        {
            session::leave_session_for_disconnect(&state, &username, &handle);
        } else {
            debug!(user = %username, "Skipping cleanup of superseded connection");
        }
    }
    // Let the writer flush what is queued (an auth_error saying why the
    // socket closes) before tearing it down. Session participants may still
    // hold a sender clone, so bound the wait rather than wait for the channel
    // to close.
    drop(tx);
    let _ = tokio::time::timeout(Duration::from_millis(250), &mut writer_handle).await;
    writer_handle.abort();
}

/// Outcome of the server-side invite check.
enum InviteCheck {
    Allowed,
    /// Tell the host why; the connection stays up.
    Refused(&'static str),
    /// The host is no longer admitted to this relay.
    Revoked,
}

/// A host may invite only people on their own Plex friends list or in their
/// Plex Home, as plex.tv reports with the host's token — never the client's
/// say-so. Uses the same cached lookup as authentication.
async fn check_invite(
    state: &SharedState,
    token: &str,
    client: &ClientKey,
    target: &str,
) -> InviteCheck {
    match plex_auth::authenticate(state, token, client).await {
        Ok(record) => match record.relations {
            Some(relations) if relations.may_invite(target) => InviteCheck::Allowed,
            // Anyone the operator shares the library with may be invited.
            Some(_) if library_has(state, target).await => InviteCheck::Allowed,
            Some(_) => {
                info!("[relay:invite] rejected: not_friend");
                InviteCheck::Refused("You can only invite people on your Plex friends list")
            }
            None => InviteCheck::Refused("Couldn't check your Plex friends; try again"),
        },
        Err(AuthFailure::Denied(denial)) if denial.is_definite() => InviteCheck::Revoked,
        Err(_) => InviteCheck::Refused("Couldn't check your Plex friends; try again"),
    }
}

/// Whether `username` uses the operator's server (or owns it).
async fn library_has(state: &SharedState, username: &str) -> bool {
    match &state.server_auth {
        Some(auth) => auth
            .directory(&state.http)
            .await
            .is_some_and(|dir| dir.has_username(username)),
        None => false,
    }
}

/// Queue a server message on this connection's writer.
fn send_json(tx: &mpsc::Sender<Arc<String>>, msg: &ServerMessage) {
    if let Ok(json) = serde_json::to_string(msg) {
        let _ = tx.try_send(Arc::new(json));
    }
}

/// Dispatch a parsed client message to the appropriate session handler.
fn handle_client_message(
    state: &SharedState,
    username: &str,
    thumb: &str,
    raw: &str,
    sender: &mpsc::Sender<Arc<String>>,
) {
    let _guard = state
        .session_operations
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    if !state
        .connections
        .get(username)
        .is_some_and(|c| c.sender.same_channel(sender))
    {
        return;
    }
    let msg: ClientMessage = match serde_json::from_str(raw) {
        Ok(m) => m,
        Err(e) => {
            warn!(user = %username, error = %e, "Failed to parse client message");
            return;
        }
    };

    match msg {
        ClientMessage::Auth { .. } => {
            // Already authenticated, ignore duplicate auth
        }

        ClientMessage::StartNow => session::start_now(state, username),
        ClientMessage::RemoveParticipant { plex_username } => {
            session::remove_participant(state, username, &plex_username)
        }
        ClientMessage::CreateSession {
            protocol_version,
            session_id,
            media_title,
            media_rating_key,
            media_type,
        } => {
            session::create_session(
                state,
                session_id,
                protocol_version,
                username,
                thumb,
                media_title,
                media_rating_key,
                media_type,
                sender.clone(),
            );
        }

        ClientMessage::JoinSession { session_id } => {
            session::join_session(state, &session_id, username, thumb, sender.clone());
        }

        ClientMessage::LeaveSession => {
            session::leave_session(state, username);
        }

        ClientMessage::Invite {
            target_username,
            session_id,
        } => {
            session::handle_invite(state, &target_username, &session_id, username, thumb);
        }

        ClientMessage::Play {
            current_time,
            timestamp,
        } => {
            let relay_msg = ServerMessage::Play {
                current_time,
                timestamp,
                from_user: username.to_string(),
            };
            session::relay_playback_event(state, username, &relay_msg);
        }

        ClientMessage::Pause {
            current_time,
            timestamp,
        } => {
            let relay_msg = ServerMessage::Pause {
                current_time,
                timestamp,
                from_user: username.to_string(),
            };
            session::relay_playback_event(state, username, &relay_msg);
        }

        ClientMessage::Seek {
            current_time,
            timestamp,
        } => {
            let relay_msg = ServerMessage::Seek {
                current_time,
                timestamp,
                from_user: username.to_string(),
            };
            session::relay_playback_event(state, username, &relay_msg);
        }

        ClientMessage::Buffering { current_time: _ } => {
            let relay_msg = ServerMessage::Buffering {
                from_user: username.to_string(),
            };
            session::relay_playback_event(state, username, &relay_msg);
        }

        ClientMessage::Ready { current_time } => {
            let relay_msg = ServerMessage::Ready {
                current_time,
                from_user: username.to_string(),
            };
            session::relay_playback_event(state, username, &relay_msg);
        }

        ClientMessage::NewMedia {
            media_rating_key,
            media_title,
            media_type,
        } => {
            session::handle_new_media(
                state,
                username,
                &media_rating_key,
                &media_title,
                &media_type,
            );
        }

        ClientMessage::Ping => {
            let pong = ServerMessage::Pong;
            if let Ok(json) = serde_json::to_string(&pong) {
                let _ = sender.try_send(Arc::new(json));
            }
        }
    }
}
