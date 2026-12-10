//! Protocol-v2 state machine tests use synthetic identities and a paused clock.
//! No Plex account, media library, or external service is contacted.
use prexu_relay::{
    messages::ServerMessage,
    session::*,
    state::{AppState, ConnectionHandle, SharedState},
};
use serde_json::Value;
use std::{sync::Arc, time::Duration};
use tokio::sync::mpsc;

type Receiver = mpsc::Receiver<Arc<String>>;
fn connect(state: &SharedState, name: &str) -> Receiver {
    let (sender, rx) = mpsc::channel(256);
    state.connections.insert(
        name.into(),
        ConnectionHandle {
            plex_username: name.into(),
            plex_thumb: String::new(),
            session_id: None,
            sender,
        },
    );
    rx
}
fn sender(state: &SharedState, name: &str) -> mpsc::Sender<Arc<String>> {
    state.connections.get(name).unwrap().sender.clone()
}
fn setup() -> (SharedState, Receiver, Receiver) {
    let state = Arc::new(
        AppState::new()
            .with_public_url("wss://relay.example/ws")
            .unwrap(),
    );
    let host = connect(&state, "host");
    let guest = connect(&state, "guest");
    create_session(
        &state,
        "room".into(),
        2,
        "host",
        "",
        "Fixture".into(),
        "1".into(),
        "movie".into(),
        sender(&state, "host"),
    );
    (state, host, guest)
}
fn join(state: &SharedState, name: &str) {
    join_session(state, "room", name, "", sender(state, name));
}
fn ready(state: &SharedState, name: &str) {
    relay_playback_event(
        state,
        name,
        &ServerMessage::Ready {
            current_time: 0.0,
            from_user: name.into(),
        },
    );
}
fn disconnect(state: &SharedState, name: &str) {
    let (_, handle) = state.connections.remove(name).unwrap();
    leave_session_for_disconnect(state, name, &handle);
}
fn drain(rx: &mut Receiver) -> Vec<Value> {
    std::iter::from_fn(|| rx.try_recv().ok())
        .map(|s| serde_json::from_str(&s).unwrap())
        .collect()
}
fn latest_state(rx: &mut Receiver) -> Value {
    drain(rx)
        .into_iter()
        .rev()
        .find(|v| v["type"] == "session_state")
        .unwrap()
}

#[tokio::test(start_paused = true)]
async fn lobby_waits_for_every_invitee_and_starts_once() {
    let (s, mut host, _) = setup();
    handle_invite(&s, "guest", "room", "host", "");
    ready(&s, "host");
    let snapshot = latest_state(&mut host);
    assert_eq!(snapshot["phase"], "lobby");
    assert_eq!(snapshot["participants"][0]["state"], "invited");
    join(&s, "guest");
    assert_eq!(
        latest_state(&mut host)["participants"][0]["state"],
        "joined-buffering"
    );
    ready(&s, "guest");
    let messages = drain(&mut host);
    assert_eq!(
        messages
            .iter()
            .filter(|v| v["type"] == "session_started")
            .count(),
        1
    );
    assert_eq!(messages.last().unwrap()["phase"], "playback");
    ready(&s, "guest");
    assert!(!drain(&mut host)
        .iter()
        .any(|v| v["type"] == "session_started"));
}

#[tokio::test(start_paused = true)]
async fn only_host_can_start_now_with_missing_invitees() {
    let (s, mut host, mut guest) = setup();
    handle_invite(&s, "missing", "room", "host", "");
    handle_invite(&s, "guest", "room", "host", "");
    join(&s, "guest");
    start_now(&s, "guest");
    assert_eq!(drain(&mut guest).last().unwrap()["type"], "session_error");
    assert!(!s.sessions.get("room").unwrap().started);
    start_now(&s, "host");
    assert_eq!(latest_state(&mut host)["phase"], "playback");
}

#[tokio::test(start_paused = true)]
async fn kick_blocks_rejoin_until_host_reinvites() {
    let (s, mut host, mut guest) = setup();
    handle_invite(&s, "guest", "room", "host", "");
    join(&s, "guest");
    remove_participant(&s, "guest", "host");
    assert!(s
        .sessions
        .get("room")
        .unwrap()
        .participants
        .contains_key("host"));
    remove_participant(&s, "host", "guest");
    assert!(drain(&mut guest)
        .iter()
        .any(|v| v["type"] == "participant_removed"));
    join(&s, "guest");
    assert_eq!(drain(&mut guest).last().unwrap()["type"], "session_error");
    assert!(s.connections.get("guest").unwrap().session_id.is_none());
    handle_invite(&s, "guest", "room", "host", "");
    join(&s, "guest");
    assert_eq!(
        latest_state(&mut host)["participants"]
            .as_array()
            .unwrap()
            .len(),
        2
    );
}

#[tokio::test(start_paused = true)]
async fn host_drop_pauses_and_rejoin_resumes_frozen_clock() {
    let (s, _, mut guest) = setup();
    handle_invite(&s, "guest", "room", "host", "");
    join(&s, "guest");
    start_now(&s, "host");
    tokio::time::advance(Duration::from_secs(10)).await;
    disconnect(&s, "host");
    let messages = drain(&mut guest);
    assert!(messages
        .iter()
        .any(|v| v["type"] == "pause" && v["current_time"] == 10.0));
    let snapshot = messages.last().unwrap();
    assert_eq!(snapshot["host_away"], true);
    assert_eq!(snapshot["playing"], false);
    relay_playback_event(
        &s,
        "guest",
        &ServerMessage::Play {
            current_time: 90.0,
            timestamp: 0,
            from_user: "guest".into(),
        },
    );
    tokio::time::advance(Duration::from_secs(59)).await;
    let mut host = connect(&s, "host");
    join(&s, "host");
    let snapshot = latest_state(&mut host);
    assert_eq!(snapshot["host_away"], false);
    assert_eq!(snapshot["playing"], true);
    assert_eq!(snapshot["current_time"], 10.0);
    tokio::time::advance(Duration::from_secs(2)).await;
    cleanup_disconnected(&s);
    assert!(s.sessions.contains_key("room"));
}

#[tokio::test(start_paused = true)]
async fn host_timeout_destroys_and_clears_guest_membership() {
    let (s, _, mut guest) = setup();
    handle_invite(&s, "guest", "room", "host", "");
    join(&s, "guest");
    disconnect(&s, "host");
    tokio::time::advance(Duration::from_secs(60)).await;
    cleanup_disconnected(&s);
    assert!(!s.sessions.contains_key("room"));
    assert!(s.connections.get("guest").unwrap().session_id.is_none());
    assert!(drain(&mut guest)
        .iter()
        .any(|v| v["type"] == "session_destroyed"));
    let mut host = connect(&s, "host");
    join(&s, "host");
    assert_eq!(drain(&mut host).last().unwrap()["type"], "session_error");
}

#[tokio::test(start_paused = true)]
async fn guest_reconnect_restores_slot_at_current_clock_without_pausing() {
    let (s, mut host, _) = setup();
    handle_invite(&s, "guest", "room", "host", "");
    join(&s, "guest");
    start_now(&s, "host");
    disconnect(&s, "guest");
    let snapshot = latest_state(&mut host);
    assert_eq!(snapshot["playing"], true);
    assert_eq!(snapshot["participants"][0]["state"], "reconnecting");
    tokio::time::advance(Duration::from_secs(119)).await;
    let mut guest = connect(&s, "guest");
    join(&s, "guest");
    let snapshot = latest_state(&mut guest);
    assert_eq!(snapshot["current_time"], 119.0);
    assert_eq!(snapshot["participants"].as_array().unwrap().len(), 2);
    tokio::time::advance(Duration::from_secs(2)).await;
    cleanup_disconnected(&s);
    assert!(s
        .sessions
        .get("room")
        .unwrap()
        .participants
        .contains_key("guest"));
}

#[tokio::test(start_paused = true)]
async fn guest_timeout_emits_left_but_keeps_playback() {
    let (s, mut host, _) = setup();
    handle_invite(&s, "guest", "room", "host", "");
    join(&s, "guest");
    start_now(&s, "host");
    disconnect(&s, "guest");
    tokio::time::advance(Duration::from_secs(120)).await;
    cleanup_disconnected(&s);
    assert!(drain(&mut host)
        .iter()
        .any(|v| v["type"] == "participant_left" && v["plex_username"] == "guest"));
    let session = s.sessions.get("room").unwrap();
    assert!(session.playing);
    assert!(!session.participants.contains_key("guest"));
}

#[tokio::test(start_paused = true)]
async fn late_buffering_does_not_pause_and_new_media_resets_lobby() {
    let (s, mut host, _) = setup();
    start_now(&s, "host");
    tokio::time::advance(Duration::from_secs(23)).await;
    handle_invite(&s, "guest", "room", "host", "");
    join(&s, "guest");
    relay_playback_event(
        &s,
        "guest",
        &ServerMessage::Buffering {
            from_user: "guest".into(),
        },
    );
    let snapshot = latest_state(&mut host);
    assert_eq!(snapshot["playing"], true);
    assert_eq!(snapshot["current_time"], 23.0);
    handle_new_media(&s, "guest", "2", "Next", "episode");
    assert_eq!(s.sessions.get("room").unwrap().media_rating_key, "1");
    handle_new_media(&s, "host", "2", "Next", "episode");
    let snapshot = latest_state(&mut host);
    assert_eq!(snapshot["phase"], "lobby");
    assert_eq!(snapshot["playing"], false);
    assert_eq!(snapshot["current_time"], 0.0);
    ready(&s, "host");
    ready(&s, "guest");
    assert_eq!(latest_state(&mut host)["phase"], "playback");
}

#[tokio::test(start_paused = true)]
async fn paused_host_reconnect_does_not_force_play() {
    let (s, _, _) = setup();
    start_now(&s, "host");
    relay_playback_event(
        &s,
        "host",
        &ServerMessage::Pause {
            current_time: 5.0,
            timestamp: 0,
            from_user: "host".into(),
        },
    );
    disconnect(&s, "host");
    let mut host = connect(&s, "host");
    join(&s, "host");
    assert_eq!(latest_state(&mut host)["playing"], false);
}

#[tokio::test(start_paused = true)]
async fn removing_missing_invitee_rechecks_readiness_and_requires_new_invite() {
    let (s, mut host, _) = setup();
    handle_invite(&s, "missing", "room", "host", "");
    ready(&s, "host");
    assert_eq!(latest_state(&mut host)["phase"], "lobby");
    remove_participant(&s, "host", "missing");
    assert_eq!(latest_state(&mut host)["phase"], "playback");
    let mut missing = connect(&s, "missing");
    join(&s, "missing");
    assert_eq!(drain(&mut missing).last().unwrap()["type"], "session_error");
}

#[tokio::test(start_paused = true)]
async fn rejoin_checks_deadline_without_waiting_for_cleanup_tick() {
    let (s, _, mut guest) = setup();
    handle_invite(&s, "guest", "room", "host", "");
    join(&s, "guest");
    disconnect(&s, "host");
    tokio::time::advance(Duration::from_secs(60)).await;
    let mut host = connect(&s, "host");
    join(&s, "host");
    assert!(!s.sessions.contains_key("room"));
    assert_eq!(drain(&mut host).last().unwrap()["type"], "session_error");
    assert!(drain(&mut guest)
        .iter()
        .any(|v| v["type"] == "session_destroyed"));
}

#[tokio::test(start_paused = true)]
async fn reconnect_snapshot_recovers_media_change_and_lobby() {
    let (s, _, _) = setup();
    handle_invite(&s, "guest", "room", "host", "");
    join(&s, "guest");
    start_now(&s, "host");
    disconnect(&s, "guest");
    handle_new_media(&s, "host", "2", "Next", "episode");
    ready(&s, "host");
    let mut guest = connect(&s, "guest");
    join(&s, "guest");
    let snapshot = latest_state(&mut guest);
    assert_eq!(snapshot["media_rating_key"], "2");
    assert_eq!(snapshot["media_title"], "Next");
    assert_eq!(snapshot["phase"], "lobby");
    ready(&s, "guest");
    assert_eq!(latest_state(&mut guest)["phase"], "playback");
}

#[tokio::test(start_paused = true)]
async fn explicit_leave_is_immediate_and_old_disconnect_does_not_remove_rejoin() {
    let (s, _, mut guest) = setup();
    handle_invite(&s, "guest", "room", "host", "");
    join(&s, "guest");
    let (_, old) = s.connections.remove("guest").unwrap();
    leave_session_for_disconnect(&s, "guest", &old);
    let mut replacement = connect(&s, "guest");
    join(&s, "guest");
    leave_session_for_disconnect(&s, "guest", &old);
    assert!(s.sessions.get("room").unwrap().disconnected.is_empty());
    leave_session(&s, "host");
    assert!(!s.sessions.contains_key("room"));
    assert!(drain(&mut replacement)
        .iter()
        .any(|v| v["type"] == "session_destroyed"));
    assert!(!drain(&mut guest)
        .iter()
        .any(|v| v["type"] == "session_destroyed"));
}

#[tokio::test(start_paused = true)]
async fn cancelling_invite_does_not_remove_guest_from_another_session() {
    let (s, _, mut guest) = setup();
    let _other = connect(&s, "other");
    create_session(
        &s,
        "other-room".into(),
        2,
        "other",
        "",
        "Fixture".into(),
        "2".into(),
        "movie".into(),
        sender(&s, "other"),
    );
    handle_invite(&s, "guest", "other-room", "other", "");
    join_session(&s, "other-room", "guest", "", sender(&s, "guest"));
    handle_invite(&s, "guest", "room", "host", "");
    drain(&mut guest);
    remove_participant(&s, "host", "guest");
    assert_eq!(
        drain(&mut guest),
        vec![serde_json::json!({"type":"invite_revoked", "session_id":"room"})]
    );
    assert_eq!(
        s.connections.get("guest").unwrap().session_id.as_deref(),
        Some("other-room")
    );
    assert!(s
        .sessions
        .get("other-room")
        .unwrap()
        .participants
        .contains_key("guest"));
    join(&s, "guest");
    assert_eq!(drain(&mut guest).last().unwrap()["type"], "session_error");
}

#[tokio::test(start_paused = true)]
async fn host_exit_revokes_no_shows_and_purges_only_its_session() {
    for expire in [false, true] {
        let (s, _host, mut guest) = setup();
        let _other = connect(&s, "other");
        create_session(
            &s,
            "other-room".into(),
            2,
            "other",
            "",
            "Fixture".into(),
            "2".into(),
            "movie".into(),
            sender(&s, "other"),
        );
        for room in ["room", "other-room"] {
            let host = if room == "room" { "host" } else { "other" };
            handle_invite(&s, "guest", room, host, "");
            handle_invite(&s, "offline", room, host, "");
        }
        drain(&mut guest);
        start_now(&s, "host");
        if expire {
            disconnect(&s, "host");
            assert!(drain(&mut guest).is_empty());
            tokio::time::advance(Duration::from_secs(61)).await;
            cleanup_disconnected(&s);
        } else {
            leave_session(&s, "host");
        }
        assert!(!s.sessions.contains_key("room"));
        assert_eq!(
            drain(&mut guest),
            vec![serde_json::json!({
                "type": "invite_revoked", "session_id": "room"
            })]
        );
        let pending = s.pending_invites.take("offline").unwrap();
        assert_eq!(pending.len(), 1);
        assert_eq!(pending[0].session_id, "other-room");
        assert!(s
            .sessions
            .get("other-room")
            .unwrap()
            .invited
            .contains("guest"));
    }
}

fn last_error(rx: &mut Receiver) -> String {
    drain(rx)
        .into_iter()
        .rev()
        .find(|v| v["type"] == "session_error")
        .map(|v| v["reason"].as_str().unwrap().to_string())
        .unwrap_or_default()
}

#[tokio::test(start_paused = true)]
async fn join_requires_invite_and_admitted_guest_may_rejoin() {
    let (s, _host, mut guest) = setup();
    join(&s, "guest");
    assert!(last_error(&mut guest).contains("invite is required"));
    assert!(!s
        .sessions
        .get("room")
        .unwrap()
        .participants
        .contains_key("guest"));

    handle_invite(&s, "guest", "room", "host", "");
    join(&s, "guest");
    {
        let room = s.sessions.get("room").unwrap();
        assert!(room.participants.contains_key("guest"));
        assert!(!room.invited.contains("guest"));
        assert!(room.admitted.contains("guest"));
    }
    leave_session(&s, "guest");
    drain(&mut guest);
    join(&s, "guest");
    assert!(s
        .sessions
        .get("room")
        .unwrap()
        .participants
        .contains_key("guest"));

    // A participant cannot admit an outsider into a v2 session by inviting them.
    let mut outsider = connect(&s, "outsider");
    handle_invite(&s, "outsider", "room", "guest", "");
    join(&s, "outsider");
    assert!(last_error(&mut outsider).contains("invite is required"));
}

#[tokio::test(start_paused = true)]
async fn session_ids_and_media_strings_are_validated() {
    let s = Arc::new(
        AppState::new()
            .with_public_url("wss://relay.example/ws")
            .unwrap(),
    );
    let mut host = connect(&s, "host");
    let create = |id: &str, title: String| {
        create_session(
            &s,
            id.into(),
            2,
            "host",
            "",
            title,
            "1".into(),
            "movie".into(),
            sender(&s, "host"),
        )
    };
    for bad in [
        "",
        "has space",
        "slash/",
        "ünï",
        &"a".repeat(MAX_SESSION_ID_LEN + 1),
    ] {
        create(bad, "Fixture".into());
        assert_eq!(last_error(&mut host), "Invalid session ID", "id {bad:?}");
    }
    create("ok", "x".repeat(MAX_MEDIA_TITLE_LEN + 1));
    assert_eq!(last_error(&mut host), "Invalid media metadata");
    create("ok", "bad\ntitle".into());
    assert_eq!(last_error(&mut host), "Invalid media metadata");
    assert!(s.sessions.is_empty());

    create(&"A".repeat(MAX_SESSION_ID_LEN), "Fixture".into());
    assert_eq!(s.sessions.len(), 1);
    drain(&mut host);
    let long_id = "a".repeat(MAX_SESSION_ID_LEN + 1);
    join_session(&s, &long_id, "host", "", sender(&s, "host"));
    assert_eq!(last_error(&mut host), "Invalid session ID");
    handle_new_media(
        &s,
        "host",
        "1",
        &"x".repeat(MAX_MEDIA_TITLE_LEN + 1),
        "movie",
    );
    assert_eq!(last_error(&mut host), "Invalid media metadata");
    let session = s.sessions.iter().next().unwrap();
    assert_eq!(session.media_title, "Fixture");
}

#[tokio::test(start_paused = true)]
async fn participants_and_invites_are_capped() {
    let (s, mut host, _guest) = setup();
    for n in 0..MAX_INVITED {
        handle_invite(&s, &format!("user{n}"), "room", "host", "");
    }
    drain(&mut host);
    handle_invite(&s, "one-too-many", "room", "host", "");
    assert!(last_error(&mut host).contains("too many outstanding invites"));
    assert_eq!(s.sessions.get("room").unwrap().invited.len(), MAX_INVITED);

    // Host is participant one; fill the remaining slots from the invite list.
    let mut receivers = Vec::new();
    for n in 0..MAX_PARTICIPANTS - 1 {
        let name = format!("user{n}");
        receivers.push(connect(&s, &name));
        join(&s, &name);
    }
    assert_eq!(
        s.sessions.get("room").unwrap().participants.len(),
        MAX_PARTICIPANTS
    );
    let name = format!("user{}", MAX_PARTICIPANTS - 1);
    let mut late = connect(&s, &name);
    join(&s, &name);
    assert_eq!(last_error(&mut late), "Session is full");
    assert_eq!(
        s.sessions.get("room").unwrap().participants.len(),
        MAX_PARTICIPANTS
    );
}

#[tokio::test(start_paused = true)]
async fn relay_caps_live_sessions() {
    let s = Arc::new(AppState::new());
    let mut receivers = Vec::new();
    for n in 0..=MAX_SESSIONS {
        let name = format!("host{n}");
        receivers.push(connect(&s, &name));
        create_session(
            &s,
            format!("room{n}"),
            2,
            &name,
            "",
            "Fixture".into(),
            "1".into(),
            "movie".into(),
            sender(&s, &name),
        );
    }
    assert_eq!(s.sessions.len(), MAX_SESSIONS);
    assert_eq!(
        last_error(receivers.last_mut().unwrap()),
        "Relay is at its session limit"
    );
    // A host replacing its own session is not refused at the cap.
    create_session(
        &s,
        "replacement".into(),
        2,
        "host0",
        "",
        "Fixture".into(),
        "1".into(),
        "movie".into(),
        sender(&s, "host0"),
    );
    assert!(s.sessions.contains_key("replacement"));
    assert!(!s.sessions.contains_key("room0"));
}
