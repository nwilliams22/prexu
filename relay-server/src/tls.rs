//! TLS setup for the relay's `--tls-cert` / `--tls-key` listener.
//!
//! The relay uses rustls with the aws-lc-rs provider only. Having two
//! providers compiled in (aws-lc-rs from rustls' defaults plus ring from
//! reqwest's `rustls-tls` feature) makes `ServerConfig::builder()` panic at
//! startup because rustls cannot pick one. aws-lc-rs is the provider that
//! offers the X25519MLKEM768 post-quantum hybrid key exchange, which rustls
//! prefers when `prefer-post-quantum` is enabled (a rustls default).

use std::fs::File;
use std::io::BufReader;
use std::sync::Arc;

use rustls::crypto::CryptoProvider;
use rustls::pki_types::pem::{self, PemObject};
use rustls::pki_types::{CertificateDer, PrivateKeyDer};

/// Install aws-lc-rs as the process-wide rustls provider.
///
/// Idempotent: a second call (or a provider already installed by the same
/// process) is not an error. Must run before any `reqwest::Client` is built,
/// because reqwest is compiled without a bundled provider.
pub fn install_crypto_provider() {
    if CryptoProvider::get_default().is_none() {
        // Err means another thread won the race; either way a provider is set.
        let _ = rustls::crypto::aws_lc_rs::default_provider().install_default();
    }
}

/// Build the server config from PEM-encoded certificate chain and key bytes.
pub fn server_config_from_pem(
    cert_pem: &[u8],
    key_pem: &[u8],
) -> Result<Arc<rustls::ServerConfig>, Box<dyn std::error::Error>> {
    let certs: Vec<CertificateDer<'static>> = CertificateDer::pem_slice_iter(cert_pem)
        .collect::<Result<_, _>>()
        .map_err(|e| format!("Failed to parse TLS certificates: {}", e))?;
    if certs.is_empty() {
        return Err("No certificate found in TLS cert file".into());
    }

    let key = match PrivateKeyDer::from_pem_slice(key_pem) {
        Ok(key) => key,
        Err(pem::Error::NoItemsFound) => return Err("No private key found in key file".into()),
        Err(e) => return Err(format!("Failed to read TLS private key: {}", e).into()),
    };

    // TLS 1.2 and 1.3 (rustls safe defaults). Decision (BAD-753, report F10):
    // stay 1.2-capable until each client webview's TLS stack is recorded
    // against the relay (WebView2 is 1.3; WebKitGTK/GnuTLS and WKWebView are
    // not yet measured). rustls only offers AEAD/ECDHE suites on 1.2, and the
    // post-quantum hybrid group is negotiated on 1.3 whenever the client
    // offers it. Recommended deployment terminates TLS in a proxy anyway.
    let provider = Arc::new(rustls::crypto::aws_lc_rs::default_provider());
    let config = rustls::ServerConfig::builder_with_provider(provider)
        .with_safe_default_protocol_versions()
        .map_err(|e| format!("Unsupported TLS protocol configuration: {}", e))?
        .with_no_client_auth()
        .with_single_cert(certs, key)
        .map_err(|e| format!("Invalid TLS certificate/key pair: {}", e))?;

    Ok(Arc::new(config))
}

/// Load the server config from PEM files on disk.
pub fn load_tls_config(
    cert_path: &str,
    key_path: &str,
) -> Result<Arc<rustls::ServerConfig>, Box<dyn std::error::Error>> {
    let mut cert_pem = Vec::new();
    let mut key_pem = Vec::new();
    std::io::Read::read_to_end(
        &mut BufReader::new(
            File::open(cert_path)
                .map_err(|e| format!("Failed to open TLS cert file '{}': {}", cert_path, e))?,
        ),
        &mut cert_pem,
    )
    .map_err(|e| format!("Failed to read TLS cert file '{}': {}", cert_path, e))?;
    std::io::Read::read_to_end(
        &mut BufReader::new(
            File::open(key_path)
                .map_err(|e| format!("Failed to open TLS key file '{}': {}", key_path, e))?,
        ),
        &mut key_pem,
    )
    .map_err(|e| format!("Failed to read TLS key file '{}': {}", key_path, e))?;
    server_config_from_pem(&cert_pem, &key_pem)
}
