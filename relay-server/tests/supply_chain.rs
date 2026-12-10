//! Guards for the relay's dependency-hygiene gate (BAD-753, report F12).
//!
//! `cargo audit` and `cargo deny` run in CI, not here (they need the network
//! and their own binaries). These tests keep the gate from being removed or
//! weakened silently: the workflow must still run both tools against the
//! relay, and the deny policy must still ban a second TLS provider.

const WORKFLOW: &str = include_str!("../../.github/workflows/security-scan.yml");
const DENY: &str = include_str!("../deny.toml");

#[test]
fn ci_runs_cargo_audit_and_cargo_deny_on_the_relay() {
    let job = WORKFLOW
        .split("\n  relay-supply-chain:")
        .nth(1)
        .expect("security-scan.yml must define the relay-supply-chain job");
    assert!(job.contains("working-directory: relay-server"));
    assert!(job.contains("cargo audit --deny warnings"));
    assert!(job.contains("cargo deny --locked check"));
    assert!(
        !job.contains("continue-on-error"),
        "the gate must fail the run"
    );
}

#[test]
fn deny_policy_fails_on_advisories_and_bans_ring() {
    assert!(DENY.contains("yanked = \"deny\""));
    assert!(DENY.contains("unmaintained = \"all\""));
    assert!(DENY.contains("{ name = \"ring\""));
    assert!(DENY.contains("unknown-git = \"deny\""));
}

#[test]
fn ring_is_not_compiled_in() {
    // Cargo.lock may list ring as an optional dependency of rustls-webpki,
    // but no compiled crate may enable it (cargo-deny's ban checks the
    // resolved graph; this checks the manifest stays on aws-lc-rs).
    let manifest = include_str!("../Cargo.toml");
    assert!(!manifest.contains("\"ring\""));
    assert!(manifest.contains("rustls-tls-webpki-roots-no-provider"));
}
