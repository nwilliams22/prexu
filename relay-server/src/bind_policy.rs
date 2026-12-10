//! Startup policy for plaintext listeners.
//!
//! The relay carries Plex tokens in its WebSocket `auth` message. Without
//! `--tls-cert`/`--tls-key` those travel in cleartext, so a plaintext listener
//! is only allowed on a loopback address, or when the operator states with
//! `--insecure-behind-proxy` that a local reverse proxy or tunnel terminates
//! TLS in front of it.

use std::net::IpAddr;

/// What the relay should do with a listener bound to `addr`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BindDecision {
    /// TLS is configured; any address is fine.
    Tls,
    /// Plaintext on a loopback address.
    PlaintextLoopback,
    /// Plaintext on a non-loopback address, explicitly allowed by the operator.
    PlaintextBehindProxy,
}

/// Decide whether the relay may start on `addr`.
///
/// Returns an error message for a plaintext listener on a non-loopback
/// address (including the `0.0.0.0` / `::` default) unless
/// `insecure_behind_proxy` is set.
pub fn check_bind(
    addr: IpAddr,
    tls: bool,
    insecure_behind_proxy: bool,
) -> Result<BindDecision, String> {
    if tls {
        return Ok(BindDecision::Tls);
    }
    if addr.to_canonical().is_loopback() {
        return Ok(BindDecision::PlaintextLoopback);
    }
    if insecure_behind_proxy {
        return Ok(BindDecision::PlaintextBehindProxy);
    }
    Err(format!(
        "refusing to serve plaintext on non-loopback address {addr}: Plex tokens would cross the network unencrypted. \
         Provide --tls-cert and --tls-key, bind to a loopback address (--host 127.0.0.1), \
         or pass --insecure-behind-proxy if a reverse proxy or tunnel terminates TLS in front of this relay"
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::{Ipv4Addr, Ipv6Addr};

    fn ip(s: &str) -> IpAddr {
        s.parse().unwrap()
    }

    #[test]
    fn default_wildcard_without_tls_is_refused() {
        let err = check_bind(IpAddr::V4(Ipv4Addr::UNSPECIFIED), false, false).unwrap_err();
        assert!(err.contains("0.0.0.0"), "{err}");
        assert!(err.contains("--insecure-behind-proxy"), "{err}");
        assert!(check_bind(IpAddr::V6(Ipv6Addr::UNSPECIFIED), false, false).is_err());
    }

    #[test]
    fn lan_and_public_addresses_without_tls_are_refused() {
        for a in [
            "192.168.1.10",
            "10.0.0.5",
            "203.0.113.7",
            "fe80::1",
            "2001:db8::1",
        ] {
            assert!(
                check_bind(ip(a), false, false).is_err(),
                "{a} should be refused"
            );
        }
    }

    #[test]
    fn loopback_without_tls_is_allowed() {
        for a in ["127.0.0.1", "127.1.2.3", "::1", "::ffff:127.0.0.1"] {
            assert_eq!(
                check_bind(ip(a), false, false),
                Ok(BindDecision::PlaintextLoopback),
                "{a}"
            );
        }
    }

    #[test]
    fn explicit_proxy_flag_allows_non_loopback_plaintext() {
        assert_eq!(
            check_bind(IpAddr::V4(Ipv4Addr::UNSPECIFIED), false, true),
            Ok(BindDecision::PlaintextBehindProxy)
        );
    }

    #[test]
    fn tls_allows_any_address() {
        assert_eq!(
            check_bind(IpAddr::V4(Ipv4Addr::UNSPECIFIED), true, false),
            Ok(BindDecision::Tls)
        );
        assert_eq!(
            check_bind(ip("192.168.1.10"), true, true),
            Ok(BindDecision::Tls)
        );
    }
}
