//! Who may use this relay, and whom a host may invite.
//!
//! With an operator account configured (`--owner-plex-uuid`), the relay is
//! friends-only: it admits the operator, the operator's accepted Plex friends
//! and members of the operator's Plex Home, on `/ws` and on every `/tmdb/*`
//! route. Friendship is read with the *connecting user's own* token — the
//! relay never holds the operator's Plex token:
//!
//! - `POST https://community.plex.tv/api` `allFriendsV2` lists the caller's
//!   accepted friends by account uuid. Plex friendship is mutual, so the
//!   operator appears in a friend's list. Pending requests are not listed.
//!   (`GET plex.tv/api/v2/friends` answers 410 Gone since late 2026.)
//! - `GET https://plex.tv/api/v2/home/users` lists the caller's Plex Home,
//!   including managed users, who have no friends of their own.
//!
//! Every refusal looks the same to the client (see [`NOT_AUTHORIZED`]), so a
//! stranger cannot tell a bad token from "not a friend", or learn that the
//! relay is friends-only or who runs it. Logs carry only a [`Denial`]
//! category, never the token or the username.

use std::collections::HashSet;

/// The only text a refused client sees, on `/ws` and `/tmdb/*` alike.
pub const NOT_AUTHORIZED: &str = "You're not authorized";

/// Why a client was refused. Logged as a category only.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Denial {
    /// No token was sent.
    MissingToken,
    /// plex.tv rejected the token.
    InvalidToken,
    /// plex.tv could not be reached or answered unexpectedly.
    LookupFailed,
    /// A valid Plex account that is not the operator, a friend or a Home member.
    NotFriend,
}

impl Denial {
    pub fn category(self) -> &'static str {
        match self {
            Denial::MissingToken => "missing_token",
            Denial::InvalidToken => "invalid_token",
            Denial::LookupFailed => "lookup_failed",
            Denial::NotFriend => "not_friend",
        }
    }

    /// True when the refusal says something definite about the account, as
    /// opposed to plex.tv being unavailable. An open socket is closed only
    /// for a definite refusal.
    pub fn is_definite(self) -> bool {
        matches!(
            self,
            Denial::MissingToken | Denial::InvalidToken | Denial::NotFriend
        )
    }
}

/// Validate and normalise an operator account uuid (the `uuid` field of
/// `plex.tv/api/v2/user`, 16 hex digits today).
pub fn parse_owner_uuid(value: &str) -> Result<String, String> {
    let uuid = value.trim().to_ascii_lowercase();
    if (8..=64).contains(&uuid.len()) && uuid.bytes().all(|b| b.is_ascii_hexdigit()) {
        Ok(uuid)
    } else {
        Err("Owner Plex uuid must be the 'uuid' of plex.tv/api/v2/user (hex digits)".into())
    }
}

/// Resolve the configured operator uuid (`--owner-plex-uuid` /
/// `PREXU_RELAY_OWNER_PLEX_UUID`). Unset means open access; a value that is
/// set must be a valid uuid. An empty or blank value is an error rather than
/// "unset", so a broken env file cannot silently open the relay to every
/// Plex account.
pub fn owner_uuid_from_config(value: Option<&str>) -> Result<Option<String>, String> {
    match value {
        None => Ok(None),
        Some(v) if v.trim().is_empty() => Err(
            "PREXU_RELAY_OWNER_PLEX_UUID / --owner-plex-uuid is set but empty; set it to the operator's plex.tv account uuid, or unset it to admit any valid Plex account".into(),
        ),
        Some(v) => parse_owner_uuid(v).map(Some),
    }
}

/// The token holder's Plex relationships, as plex.tv reported them.
#[derive(Debug, Clone, Default)]
pub struct Relations {
    /// Accepted Plex friends, by account uuid.
    pub friend_uuids: HashSet<String>,
    /// Accepted Plex friends, by username.
    pub friend_usernames: HashSet<String>,
    /// Members of the token holder's Plex Home (including the holder).
    pub home_uuids: HashSet<String>,
    /// Home members by username, or title for managed users without one.
    pub home_usernames: HashSet<String>,
    /// Test builds only: everyone is everyone's friend.
    pub everyone: bool,
}

impl Relations {
    /// Mock relationships for `test-mode` builds that use no stub plex.tv.
    pub fn everyone() -> Self {
        Self {
            everyone: true,
            ..Self::default()
        }
    }

    /// Whether `owner_uuid` is a friend or Home member of the token holder.
    pub fn includes_owner(&self, owner_uuid: &str) -> bool {
        self.everyone
            || self.friend_uuids.contains(owner_uuid)
            || self.home_uuids.contains(owner_uuid)
    }

    /// Whether the token holder may invite `username`: a friend or a member
    /// of their Plex Home. Usernames compare case-insensitively.
    pub fn may_invite(&self, username: &str) -> bool {
        if self.everyone {
            return true;
        }
        let name = username.to_lowercase();
        self.friend_usernames.contains(&name) || self.home_usernames.contains(&name)
    }
}

/// Decide admission for an account with `uuid` and `relations` (`None` when
/// the friends lookup failed). `owner_uuid` is `None` on an open relay.
pub fn admit(
    owner_uuid: Option<&str>,
    uuid: &str,
    relations: Option<&Relations>,
) -> Result<(), Denial> {
    let Some(owner) = owner_uuid else {
        return Ok(());
    };
    if uuid.eq_ignore_ascii_case(owner) {
        return Ok(());
    }
    match relations {
        Some(r) if r.includes_owner(owner) => Ok(()),
        Some(_) => Err(Denial::NotFriend),
        None => Err(Denial::LookupFailed),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn relations(friends: &[(&str, &str)], home: &[(&str, &str)]) -> Relations {
        Relations {
            friend_uuids: friends.iter().map(|(u, _)| u.to_string()).collect(),
            friend_usernames: friends.iter().map(|(_, n)| n.to_lowercase()).collect(),
            home_uuids: home.iter().map(|(u, _)| u.to_string()).collect(),
            home_usernames: home.iter().map(|(_, n)| n.to_lowercase()).collect(),
            everyone: false,
        }
    }

    #[test]
    fn open_relay_admits_any_valid_account() {
        assert_eq!(admit(None, "stranger", None), Ok(()));
    }

    #[test]
    fn owner_is_always_admitted_even_without_relations() {
        assert_eq!(admit(Some("aa11"), "AA11", None), Ok(()));
    }

    #[test]
    fn friend_and_home_member_admitted_stranger_refused() {
        let friend = relations(&[("aa11", "op")], &[("bb22", "me")]);
        assert_eq!(admit(Some("aa11"), "bb22", Some(&friend)), Ok(()));
        let managed = relations(&[], &[("aa11", "op"), ("cc33", "kid")]);
        assert_eq!(admit(Some("aa11"), "cc33", Some(&managed)), Ok(()));
        let stranger = relations(&[("dd44", "someone")], &[("ee55", "x")]);
        assert_eq!(
            admit(Some("aa11"), "ee55", Some(&stranger)),
            Err(Denial::NotFriend)
        );
    }

    #[test]
    fn failed_lookup_is_refused_but_not_definite() {
        assert_eq!(admit(Some("aa11"), "bb22", None), Err(Denial::LookupFailed));
        assert!(!Denial::LookupFailed.is_definite());
        assert!(Denial::NotFriend.is_definite());
        assert!(Denial::InvalidToken.is_definite());
    }

    #[test]
    fn invite_targets_are_friends_or_home_members() {
        let r = relations(&[("aa11", "Friend")], &[("bb22", "Kid")]);
        assert!(r.may_invite("friend"));
        assert!(r.may_invite("KID"));
        assert!(!r.may_invite("stranger"));
        assert!(Relations::everyone().may_invite("anyone"));
    }

    #[test]
    fn owner_uuid_is_validated_and_normalised() {
        assert_eq!(
            parse_owner_uuid(" 0A1B2C3D4E5F6A7B\n").unwrap(),
            "0a1b2c3d4e5f6a7b"
        );
        assert!(parse_owner_uuid("").is_err());
        assert!(parse_owner_uuid("not-a-uuid").is_err());
        assert!(parse_owner_uuid("1234").is_err());
    }

    #[test]
    fn owner_uuid_config_unset_is_open_but_set_empty_is_refused() {
        assert_eq!(owner_uuid_from_config(None).unwrap(), None);
        assert_eq!(
            owner_uuid_from_config(Some("0A1B2C3D4E5F6A7B")).unwrap(),
            Some("0a1b2c3d4e5f6a7b".to_string())
        );
        for blank in ["", "  ", "\n"] {
            let err = owner_uuid_from_config(Some(blank)).unwrap_err();
            assert!(err.contains("set but empty"), "{err}");
        }
        assert!(owner_uuid_from_config(Some("not-a-uuid")).is_err());
    }
}
