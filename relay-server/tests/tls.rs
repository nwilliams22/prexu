//! The TLS listener must start (no CryptoProvider ambiguity) and negotiate the
//! X25519MLKEM768 post-quantum hybrid key exchange with a PQ-capable client.
use std::sync::Arc;

use rustls::pki_types::{CertificateDer, ServerName};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio_rustls::{TlsAcceptor, TlsConnector};

fn self_signed() -> (String, String, CertificateDer<'static>) {
    let cert = rcgen::generate_simple_self_signed(vec!["localhost".to_string()]).unwrap();
    let der = cert.cert.der().clone();
    (cert.cert.pem(), cert.signing_key.serialize_pem(), der)
}

#[test]
fn only_aws_lc_rs_provider_is_installed() {
    prexu_relay::tls::install_crypto_provider();
    // Calling twice must not panic.
    prexu_relay::tls::install_crypto_provider();
    let provider = rustls::crypto::CryptoProvider::get_default().expect("provider installed");
    let groups: Vec<_> = provider.kx_groups.iter().map(|g| g.name()).collect();
    assert_eq!(
        groups.first().copied(),
        Some(rustls::NamedGroup::X25519MLKEM768),
        "aws-lc-rs default provider should prefer X25519MLKEM768, got {groups:?}"
    );
    // The default builder panics when more than one provider is compiled in
    // and none was installed; with a provider installed it must succeed.
    let _ = rustls::ServerConfig::builder();
    // The relay's outbound HTTP client must still build without ring.
    let _ = prexu_relay::AppState::new();
}

#[tokio::test]
async fn tls_listener_negotiates_x25519mlkem768() {
    let (cert_pem, key_pem, cert_der) = self_signed();

    // Exercise the same file-loading path the binary uses.
    let dir = std::env::temp_dir().join(format!("prexu-relay-tls-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let cert_path = dir.join("cert.pem");
    let key_path = dir.join("key.pem");
    std::fs::write(&cert_path, &cert_pem).unwrap();
    std::fs::write(&key_path, &key_pem).unwrap();
    let server_config =
        prexu_relay::tls::load_tls_config(cert_path.to_str().unwrap(), key_path.to_str().unwrap())
            .expect("server config loads");
    std::fs::remove_dir_all(&dir).ok();

    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let acceptor = TlsAcceptor::from(server_config);
    let server = tokio::spawn(async move {
        let (tcp, _) = listener.accept().await.unwrap();
        let mut tls = acceptor.accept(tcp).await.expect("server handshake");
        let group = tls
            .get_ref()
            .1
            .negotiated_key_exchange_group()
            .map(|g| g.name());
        let mut buf = [0u8; 4];
        tls.read_exact(&mut buf).await.unwrap();
        tls.write_all(&buf).await.unwrap();
        tls.shutdown().await.ok();
        group
    });

    let mut roots = rustls::RootCertStore::empty();
    roots.add(cert_der).unwrap();
    let client_config = rustls::ClientConfig::builder_with_provider(Arc::new(
        rustls::crypto::aws_lc_rs::default_provider(),
    ))
    .with_safe_default_protocol_versions()
    .unwrap()
    .with_root_certificates(roots)
    .with_no_client_auth();
    let connector = TlsConnector::from(Arc::new(client_config));
    let tcp = tokio::net::TcpStream::connect(addr).await.unwrap();
    let mut tls = connector
        .connect(ServerName::try_from("localhost").unwrap(), tcp)
        .await
        .expect("client handshake");

    let (_, conn) = tls.get_ref();
    assert_eq!(
        conn.protocol_version(),
        Some(rustls::ProtocolVersion::TLSv1_3)
    );
    assert_eq!(
        conn.negotiated_key_exchange_group().map(|g| g.name()),
        Some(rustls::NamedGroup::X25519MLKEM768)
    );

    tls.write_all(b"ping").await.unwrap();
    let mut buf = [0u8; 4];
    tls.read_exact(&mut buf).await.unwrap();
    assert_eq!(&buf, b"ping");

    assert_eq!(
        server.await.unwrap(),
        Some(rustls::NamedGroup::X25519MLKEM768)
    );
}
