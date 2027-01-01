//! Dialing the relay, and why a dial failed in the owner's words (#5161).
//!
//! `connect_async` folds the name lookup into the TCP connect, and a lookup
//! failure is an uncategorized io error whose text differs by OS. So the dial
//! runs in phases (lookup, connect, TLS and WebSocket handshake), as
//! tokio-tungstenite's own `connect` does, and each phase names its failure.

use std::io;
use tokio::net::TcpStream;
use tokio_tungstenite::tungstenite::Error;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::protocol::WebSocketConfig;

pub(crate) type Ws = tokio_tungstenite::WebSocketStream<tokio_tungstenite::MaybeTlsStream<TcpStream>>;

/// The largest frame the relay carries (`maxFrameBytes` in `apps/relay-server`).
const RELAY_FRAME_BYTES: usize = 32 * 1024 * 1024;

/// What either end of a relay socket takes in. The library's own limit is
/// 16 MiB a frame, and the relay sends each message as one frame: a larger
/// reply, which the relay and the computer both allow, would end the socket.
pub(crate) fn frames() -> WebSocketConfig {
    WebSocketConfig::default().max_frame_size(Some(RELAY_FRAME_BYTES)).max_message_size(Some(RELAY_FRAME_BYTES))
}

/// Why a dial to the relay failed.
#[derive(Debug, Clone, PartialEq)]
pub(crate) enum Failure {
    /// The name does not resolve.
    NotFound,
    Refused,
    /// No route to the host or its network.
    Unreachable,
    TimedOut,
    Tls,
    /// Something answered, but not with a WebSocket upgrade.
    Http(u16),
    Other(String),
}

/// The reason the owner sees for `failure` dialing `host`.
pub(crate) fn reason(failure: &Failure, host: &str) -> String {
    let host = if host.is_empty() { "the relay" } else { host };
    match failure {
        Failure::NotFound => format!("Can't find {host}"),
        Failure::Refused => format!("{host} refused the connection"),
        Failure::Unreachable => format!("Can't reach {host} from this network"),
        Failure::TimedOut => format!("No answer from {host} (timed out)"),
        Failure::Tls => format!("Couldn't make a secure connection to {host}"),
        Failure::Http(status) => format!("{host} didn't accept the relay connection (HTTP {status})"),
        Failure::Other(detail) => format!("Couldn't connect to {host}: {detail}"),
    }
}

fn io_failure(e: &io::Error) -> Failure {
    match e.kind() {
        io::ErrorKind::ConnectionRefused => Failure::Refused,
        io::ErrorKind::TimedOut => Failure::TimedOut,
        io::ErrorKind::HostUnreachable | io::ErrorKind::NetworkUnreachable => Failure::Unreachable,
        // Linux's TLS (rustls) reports a failed handshake, a bad certificate included, as one
        // of these; elsewhere it is `Error::Tls`. Nothing else in a dial gives either.
        io::ErrorKind::InvalidData | io::ErrorKind::UnexpectedEof => Failure::Tls,
        _ => Failure::Other(e.to_string()),
    }
}

fn ws_failure(e: &Error) -> Failure {
    match e {
        Error::Io(e) => io_failure(e),
        Error::Tls(_) => Failure::Tls,
        Error::Http(response) => Failure::Http(response.status().as_u16()),
        other => Failure::Other(other.to_string()),
    }
}

/// Opens the relay socket. On failure: why, and the raw error for the network log.
pub(crate) async fn dial(url: &str) -> Result<Ws, (Failure, String)> {
    let request = url.into_client_request().map_err(|e| (ws_failure(&e), e.to_string()))?;
    let uri = request.uri();
    let host = uri.host().unwrap_or_default().to_string();
    let port = uri.port_u16().or(match uri.scheme_str() {
        Some("wss") => Some(443),
        Some("ws") => Some(80),
        _ => None,
    });
    let Some(port) = port.filter(|_| !host.is_empty()) else {
        // Never the URL itself: its query carries the room key and any ticket.
        let problem = "not a ws:// or wss:// address with a host";
        return Err((Failure::Other(problem.into()), problem.into()));
    };

    let addrs: Vec<_> = match tokio::net::lookup_host(format!("{host}:{port}")).await {
        Ok(found) => found.collect(),
        Err(e) => return Err((Failure::NotFound, e.to_string())),
    };
    if addrs.is_empty() {
        return Err((Failure::NotFound, format!("{host} resolved to no addresses")));
    }

    let socket = TcpStream::connect(&addrs[..]).await.map_err(|e| (io_failure(&e), e.to_string()))?;

    let (ws, _) = tokio_tungstenite::client_async_tls_with_config(request, socket, Some(frames()), None)
        .await
        .map_err(|e| (ws_failure(&e), e.to_string()))?;
    Ok(ws)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn each_failure_names_the_host_in_plain_words() {
        let host = "relay.example.com";
        let said = |f: Failure| reason(&f, host);

        assert_eq!(said(Failure::NotFound), "Can't find relay.example.com");
        assert_eq!(said(Failure::Refused), "relay.example.com refused the connection");
        assert_eq!(said(Failure::Unreachable), "Can't reach relay.example.com from this network");
        assert_eq!(said(Failure::TimedOut), "No answer from relay.example.com (timed out)");
        assert_eq!(said(Failure::Tls), "Couldn't make a secure connection to relay.example.com");
        assert_eq!(said(Failure::Http(404)), "relay.example.com didn't accept the relay connection (HTTP 404)");
        assert_eq!(said(Failure::Other("boom".into())), "Couldn't connect to relay.example.com: boom");
        assert_eq!(reason(&Failure::Refused, ""), "the relay refused the connection");
    }

    #[test]
    fn io_errors_map_by_kind() {
        let kind = |k: io::ErrorKind| io_failure(&io::Error::from(k));

        assert_eq!(kind(io::ErrorKind::ConnectionRefused), Failure::Refused);
        assert_eq!(kind(io::ErrorKind::TimedOut), Failure::TimedOut);
        assert_eq!(kind(io::ErrorKind::HostUnreachable), Failure::Unreachable);
        assert_eq!(kind(io::ErrorKind::NetworkUnreachable), Failure::Unreachable);
        assert_eq!(kind(io::ErrorKind::InvalidData), Failure::Tls);
        assert_eq!(kind(io::ErrorKind::UnexpectedEof), Failure::Tls);
        assert!(matches!(kind(io::ErrorKind::BrokenPipe), Failure::Other(_)));
    }

    #[tokio::test]
    async fn a_name_that_does_not_resolve_is_not_found() {
        let Err((failure, _)) = dial("ws://relay.nekko.invalid/relay").await else { panic!("dialed") };
        assert_eq!(failure, Failure::NotFound);
    }

    #[tokio::test]
    async fn a_closed_port_is_refused() {
        let port = std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
        let Err((failure, _)) = dial(&format!("ws://127.0.0.1:{port}/relay")).await else { panic!("dialed") };
        assert_eq!(failure, Failure::Refused);
    }

    /// A server that answers every connection with `reply` and hangs up.
    async fn answers(reply: &'static str) -> u16 {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            while let Ok((mut tcp, _)) = listener.accept().await {
                let mut buf = [0u8; 4096];
                let _ = tcp.read(&mut buf).await;
                let _ = tcp.write_all(reply.as_bytes()).await;
            }
        });
        port
    }

    #[tokio::test]
    async fn a_server_without_tls_on_wss_is_not_secure() {
        let port = answers("HTTP/1.1 400 Bad Request\r\nContent-Length: 0\r\n\r\n").await;
        let Err((failure, _)) = dial(&format!("wss://127.0.0.1:{port}/relay")).await else { panic!("dialed") };
        assert_eq!(failure, Failure::Tls);
    }

    #[tokio::test]
    async fn a_server_that_is_not_a_relay_gives_its_status() {
        let port = answers("HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\n\r\n").await;
        let Err((failure, _)) = dial(&format!("ws://127.0.0.1:{port}/relay")).await else { panic!("dialed") };
        assert_eq!(failure, Failure::Http(404));
    }

    #[tokio::test]
    async fn takes_a_frame_as_large_as_the_relay_carries() {
        use futures_util::{SinkExt, StreamExt};
        use tokio_tungstenite::tungstenite::Message;
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let size = 20 * 1024 * 1024;
        tokio::spawn(async move {
            let (tcp, _) = listener.accept().await.unwrap();
            let mut ws = tokio_tungstenite::accept_async(tcp).await.unwrap();
            ws.send(Message::text("x".repeat(size))).await.unwrap();
            while matches!(ws.next().await, Some(Ok(_))) {}
        });
        let Ok(mut ws) = dial(&format!("ws://127.0.0.1:{port}/relay")).await else { panic!("dials") };
        assert_eq!(ws.next().await.unwrap().expect("the frame arrives").len(), size);
    }

    #[test]
    fn an_address_without_a_ws_scheme_is_refused_before_dialing() {
        let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        let Err((failure, _)) = rt.block_on(dial("http://relay.example.com/relay")) else { panic!("dialed") };
        assert!(matches!(failure, Failure::Other(_)));
    }
}
