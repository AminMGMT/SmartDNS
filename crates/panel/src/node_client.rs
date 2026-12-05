//! HTTPS client for one node: the certificate is accepted only if its SHA-256
//! matches the fingerprint pinned when the node was added.

use std::sync::Arc;
use std::time::Duration;

use rustls::client::danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier};
use rustls::crypto::{CryptoProvider, verify_tls12_signature, verify_tls13_signature};
use rustls::pki_types::{CertificateDer, ServerName, UnixTime};
use rustls::{DigitallySignedStruct, SignatureScheme};
use sha2::{Digest, Sha256};
use smartdns_shared::{ConfigApplied, NodeConfig, NodeStatus, UsageReport};

#[derive(Debug)]
struct PinnedCert {
    fingerprint: Vec<u8>,
    provider: Arc<CryptoProvider>,
}

impl ServerCertVerifier for PinnedCert {
    fn verify_server_cert(
        &self,
        end_entity: &CertificateDer<'_>,
        _intermediates: &[CertificateDer<'_>],
        _server_name: &ServerName<'_>,
        _ocsp: &[u8],
        _now: UnixTime,
    ) -> Result<ServerCertVerified, rustls::Error> {
        if Sha256::digest(end_entity.as_ref()).as_slice() == self.fingerprint.as_slice() {
            Ok(ServerCertVerified::assertion())
        } else {
            Err(rustls::Error::General(
                "node certificate does not match the pinned fingerprint".into(),
            ))
        }
    }

    fn verify_tls12_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, rustls::Error> {
        verify_tls12_signature(
            message,
            cert,
            dss,
            &self.provider.signature_verification_algorithms,
        )
    }

    fn verify_tls13_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, rustls::Error> {
        verify_tls13_signature(
            message,
            cert,
            dss,
            &self.provider.signature_verification_algorithms,
        )
    }

    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        self.provider
            .signature_verification_algorithms
            .supported_schemes()
    }
}

pub struct NodeClient {
    http: reqwest::Client,
    base: String,
    secret: String,
}

impl NodeClient {
    pub fn new(api_address: &str, secret: &str, fingerprint_hex: &str) -> anyhow::Result<Self> {
        let fingerprint = hex::decode(fingerprint_hex.trim().replace(':', ""))?;
        anyhow::ensure!(fingerprint.len() == 32, "fingerprint must be a hex SHA-256");
        #[allow(deprecated)]
        let provider = Arc::new(rustls::crypto::ring::default_provider());
        let tls = rustls::ClientConfig::builder_with_provider(provider.clone())
            .with_safe_default_protocol_versions()?
            .dangerous()
            .with_custom_certificate_verifier(Arc::new(PinnedCert {
                fingerprint,
                provider,
            }))
            .with_no_client_auth();
        let http = reqwest::Client::builder()
            .use_preconfigured_tls(tls)
            .connect_timeout(Duration::from_secs(5))
            .timeout(Duration::from_secs(30))
            .build()?;
        Ok(Self {
            http,
            base: format!("https://{}", api_address.trim()),
            secret: secret.trim().to_string(),
        })
    }

    pub async fn status(&self) -> anyhow::Result<NodeStatus> {
        Ok(self
            .http
            .get(format!("{}/v1/status", self.base))
            .bearer_auth(&self.secret)
            .send()
            .await?
            .error_for_status()?
            .json()
            .await?)
    }

    pub async fn usage(&self) -> anyhow::Result<UsageReport> {
        Ok(self
            .http
            .get(format!("{}/v1/usage", self.base))
            .bearer_auth(&self.secret)
            .send()
            .await?
            .error_for_status()?
            .json()
            .await?)
    }

    pub async fn logs(&self, after: u64) -> anyhow::Result<Vec<smartdns_shared::LogLine>> {
        Ok(self
            .http
            .get(format!("{}/v1/logs?after={after}", self.base))
            .bearer_auth(&self.secret)
            .timeout(Duration::from_secs(8))
            .send()
            .await?
            .error_for_status()?
            .json()
            .await?)
    }

    pub async fn push_config(&self, cfg: &NodeConfig) -> anyhow::Result<ConfigApplied> {
        Ok(self
            .http
            .put(format!("{}/v1/config", self.base))
            .bearer_auth(&self.secret)
            .json(cfg)
            .send()
            .await?
            .error_for_status()?
            .json()
            .await?)
    }
}
