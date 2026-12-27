//! The same outbound policy applies to interactive questions and automation.
use reqwest::{Client, RequestBuilder, Response, Url};
use serde_json::Value;
use std::{
    net::{IpAddr, SocketAddr},
    time::Duration,
};
use symbia_identity::Provider;

const MAX_RESPONSE: usize = 256 * 1024;

// Restrict customer-supplied destinations to ordinary public unicast. Exclude
// entire special-use blocks, including the exceptions used for anycast.
// See IANA's iana-ipv4-special-registry and iana-ipv6-special-registry.
fn public(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(ip) => {
            !ip.is_private()
                && !ip.is_link_local()
                && !ip.is_documentation()
                && !matches!(
                    ip.octets(),
                    [0 | 127 | 224..=255, ..]
                    | [100, 64..=127, ..]
                    | [168, 63, 129, 16] // Azure platform virtual IP
                    | [192, 0, 0, _] | [192, 31, 196, _] | [192, 52, 193, _]
                    | [192, 88, 99, _] | [192, 175, 48, _]
                    | [198, 18..=19, ..]
                )
        }
        IpAddr::V6(ip) => {
            // The global unicast range excludes mapped IPv4, NAT64, local
            // scopes and multicast. Also omit Teredo, 6to4 and documentation.
            let segments = ip.segments();
            (0x2000..=0x3fff).contains(&segments[0])
                && !matches!(
                    segments,
                    [0x2001, 0..=0x1ff | 0xdb8, ..]
                        | [0x2002, ..]
                        | [0x2620, 0x4f, 0x8000, ..]
                        | [0x3fff, 0..=0xfff, ..]
                )
        }
    }
}

fn valid_answers(addresses: &[SocketAddr]) -> bool {
    !addresses.is_empty()
        && addresses
            .iter()
            .all(|addr| addr.port() == 443 && public(addr.ip()))
}

pub(super) async fn post(provider: &Provider) -> Option<RequestBuilder> {
    let mut client = Client::builder()
        .timeout(Duration::from_secs(if provider.personal_tokens {
            75
        } else {
            40
        }))
        .redirect(reqwest::redirect::Policy::none())
        .retry(reqwest::retry::never());
    let url = if provider.is_custom() {
        let url = provider.custom_endpoint()?;
        let host = url.domain()?;
        // Ask for an absolute name. Reject the whole answer on mixed scopes,
        // then pin the checked list for this single request. Keep the original
        // hostname in the URL for TLS verification, SNI and the Host header.
        let name = format!("{host}.");
        let addresses = tokio::time::timeout(
            Duration::from_secs(5),
            tokio::net::lookup_host((name.as_str(), 443)),
        )
        .await
        .ok()?
        .ok()?
        .collect::<Vec<_>>();
        if !valid_answers(&addresses) {
            return None;
        }
        client = client
            .https_only(true)
            .no_proxy()
            .resolve_to_addrs(host, &addresses);
        url
    } else {
        Url::parse(&provider.endpoint).ok()?
    };
    Some(client.build().ok()?.post(url))
}

pub(super) async fn read(mut response: Response) -> Option<Value> {
    if response
        .content_length()
        .is_some_and(|n| n > MAX_RESPONSE as u64)
    {
        return None;
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.ok()? {
        if chunk.len() > MAX_RESPONSE - bytes.len() {
            return None;
        }
        bytes.extend_from_slice(&chunk);
    }
    serde_json::from_slice(&bytes).ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn custom_destinations_exclude_local_and_special_addresses() {
        for addr in [
            "0.1.2.3",
            "10.5.6.7",
            "127.3.4.5",
            "100.64.0.1",
            "100.127.255.255",
            "168.63.129.16",
            "169.254.169.254",
            "172.16.0.1",
            "172.31.255.1",
            "192.0.0.200",
            "192.0.2.1",
            "192.168.0.1",
            "192.88.99.1",
            "198.19.2.5",
            "198.51.100.7",
            "203.0.113.1",
            "224.0.0.2",
            "240.0.0.2",
            "255.255.255.255",
            "::",
            "::1",
            "::ffff:127.0.0.1",
            "::ffff:169.254.169.254",
            "64:ff9b::a00:1",
            "100::1",
            "2001::1",
            "2001:1ff::1",
            "2001:db8::1",
            "2002:7f00:1::1",
            "2620:4f:8000::1",
            "3fff:fff::1",
            "fc00::1",
            "fd00::1",
            "fe80::1",
            "ff02::1",
        ] {
            assert!(!public(addr.parse().unwrap()), "{addr}");
        }
        for addr in [
            "1.1.1.1",
            "100.128.0.1",
            "172.32.0.1",
            "2001:4860:4860::8888",
            "2606:4700:4700::1111",
        ] {
            assert!(public(addr.parse().unwrap()), "{addr}");
        }
    }

    #[test]
    fn both_dns_families_must_pass_before_connecting() {
        let v4 = "1.1.1.1:443".parse().unwrap();
        let v6 = "[2606:4700:4700::1111]:443".parse().unwrap();
        assert!(valid_answers(&[v4, v6]));
        assert!(!valid_answers(&[]));
        assert!(!valid_answers(&[v4, "[::1]:443".parse().unwrap()]));
        assert!(!valid_answers(&[v6, "10.0.0.1:443".parse().unwrap()]));
        assert!(!valid_answers(&["1.1.1.1:80".parse().unwrap()]));
    }

    #[tokio::test]
    async fn bounded_reader_counts_bytes_without_content_length() {
        use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
        use tokio::net::TcpListener;

        // Valid JSON at both lengths. Only the byte cap can reject the second.
        for length in [MAX_RESPONSE, MAX_RESPONSE + 1] {
            let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
            let addr = listener.local_addr().unwrap();
            let server = tokio::spawn(async move {
                let (socket, _) = listener.accept().await.unwrap();
                let mut reader = BufReader::new(socket).lines();
                while let Some(line) = reader.next_line().await.unwrap() {
                    if line.is_empty() {
                        break;
                    }
                }
                let mut socket = reader.into_inner().into_inner();
                socket
                    .write_all(b"HTTP/1.1 200 OK\r\nConnection: close\r\n\r\n{}")
                    .await
                    .unwrap();
                socket.write_all(&vec![b' '; length - 2]).await.unwrap();
            });
            let response = Client::builder()
                .no_proxy()
                .build()
                .unwrap()
                .get(format!("http://{addr}"))
                .send()
                .await
                .unwrap();
            assert_eq!(response.content_length(), None);
            assert_eq!(read(response).await.is_some(), length == MAX_RESPONSE);
            server.await.unwrap();
        }
    }
}
