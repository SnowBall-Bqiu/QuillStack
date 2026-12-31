use super::{Error, Result, mail::Smtp};
use lettre::{
    AsyncSmtpTransport, AsyncTransport, Message, Tokio1Executor,
    message::{Mailbox, header::ContentType},
    transport::smtp::authentication::Credentials,
};
use tokio::time::{Duration, timeout};

pub(super) async fn send(
    config: &Smtp,
    from: &str,
    to: &str,
    subject: &str,
    text: &str,
) -> Result<()> {
    if subject.contains(['\r', '\n']) {
        return Err(Error::bad("邮件标题不能包含换行"));
    }
    let mailbox = |address: &str| {
        address
            .parse()
            .map(|email| Mailbox::new(None, email))
            .map_err(|_| Error::bad("请检查发件和收件邮箱格式"))
    };
    let message = Message::builder()
        .from(mailbox(from)?)
        .to(mailbox(to)?)
        .subject(subject)
        .header(ContentType::TEXT_PLAIN)
        .body(text.to_owned())
        .map_err(|_| Error::bad("无法生成邮件，请检查邮箱和邮件内容"))?;

    type Transport = AsyncSmtpTransport<Tokio1Executor>;
    let host = config.host.as_str();
    let mut builder = match config.security.as_str() {
        "tls" => Transport::relay(host),
        "starttls" => Transport::starttls_relay(host),
        "plain"
            if matches!(host, "localhost" | "127.0.0.1" | "::1")
                && config.username.is_empty()
                && config.password.is_empty() =>
        {
            Ok(Transport::builder_dangerous(host))
        }
        "plain" => return Err(Error::bad("仅本机免认证 SMTP 服务可使用明文连接")),
        _ => return Err(Error::bad("请选择有效的 SMTP 加密方式")),
    }
    .map_err(|_| Error::bad("无法初始化 SMTP 加密连接，请检查服务器地址"))?
    .port(config.port);
    if !config.username.is_empty() {
        builder = builder.credentials(Credentials::new(
            config.username.clone(),
            config.password.clone(),
        ));
    }
    // Bound the entire exchange, including DNS, TLS negotiation and SMTP commands.
    let transport = builder.build();
    let timed_out = || Error::bad("SMTP 发件超时，请检查服务器地址、端口和网络");
    timeout(Duration::from_secs(15), transport.send(message))
        .await
        .map_err(|_| timed_out())?
        .map_err(|err| {
            // Never forward server-controlled diagnostic text to the client.
            match err.status().map(u16::from) {
                Some(530 | 534 | 535) => Error::bad("SMTP 认证失败，请检查账号和授权码"),
                Some(code) => Error::bad(format!("SMTP 服务器拒绝发件（{code}）")),
                None if err.is_timeout() => timed_out(),
                None if err.is_tls() => Error::bad("SMTP 加密连接失败，请检查加密方式和证书"),
                None => Error::bad("SMTP 发件失败，请检查服务器地址、端口和加密方式"),
            }
        })?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::{
        io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
        net::TcpListener,
    };

    fn local(port: u16) -> Smtp {
        Smtp {
            host: "127.0.0.1".into(),
            port,
            security: "plain".into(),
            username: String::new(),
            password: String::new(),
        }
    }

    async fn send_sample(config: &Smtp) -> Result<()> {
        send(
            config,
            "sender@example.org",
            "reader@example.org",
            "新文章",
            "First\n.second",
        )
        .await
    }

    #[tokio::test]
    async fn local_relay_receives_plain_text_and_one_recipient() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let config = local(listener.local_addr().unwrap().port());
        let relay = tokio::spawn(async move {
            let (sock, _) = listener.accept().await.unwrap();
            let (read, mut write) = sock.into_split();
            let mut lines = BufReader::new(read).lines();
            write.write_all(b"220 local SMTP\r\n").await.unwrap();
            for (cmd, reply) in [
                ("EHLO ", "250 local\r\n"),
                ("MAIL FROM:<sender@example.org>", "250 Ok\r\n"),
                ("RCPT TO:<reader@example.org>", "250 Ok\r\n"),
                ("DATA", "354 Ready\r\n"),
            ] {
                let line = lines.next_line().await.unwrap().unwrap();
                assert!(line.starts_with(cmd), "unexpected command {line}");
                write.write_all(reply.as_bytes()).await.unwrap();
            }
            let mut body = Vec::new();
            loop {
                let line = lines.next_line().await.unwrap().unwrap();
                if line == "." {
                    break;
                }
                body.push(line);
            }
            write.write_all(b"250 Accepted\r\n").await.unwrap();
            assert_eq!(lines.next_line().await.unwrap().unwrap(), "QUIT");
            write.write_all(b"221 Bye\r\n").await.unwrap();
            body.join("\n")
        });
        send_sample(&config).await.unwrap();
        let data = relay.await.unwrap();
        assert!(data.contains("Content-Type: text/plain"));
        assert!(data.contains("Subject: =?"));
        assert!(data.contains("First\n..second"));
    }

    #[tokio::test]
    async fn starttls_never_falls_back_to_unencrypted_delivery() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let mut config = local(listener.local_addr().unwrap().port());
        config.security = "starttls".into();
        config.username = "test".into();
        config.password = "secret".into();
        let relay = tokio::spawn(async move {
            let (sock, _) = listener.accept().await.unwrap();
            let (read, mut write) = sock.into_split();
            let mut lines = BufReader::new(read).lines();
            write.write_all(b"220 local SMTP\r\n").await.unwrap();
            assert!(
                lines
                    .next_line()
                    .await
                    .unwrap()
                    .unwrap()
                    .starts_with("EHLO ")
            );
            write
                .write_all(b"250-local\r\n250 AUTH PLAIN\r\n")
                .await
                .unwrap();
            if let Some(line) = lines.next_line().await.unwrap() {
                assert_eq!(line, "QUIT");
                write.write_all(b"221 Bye\r\n").await.unwrap();
            }
        });
        assert!(send_sample(&config).await.is_err());
        timeout(Duration::from_secs(2), relay)
            .await
            .unwrap()
            .unwrap();
    }

    #[tokio::test]
    async fn diagnostic_from_server_is_not_exposed() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let config = local(listener.local_addr().unwrap().port());
        let relay = tokio::spawn(async move {
            let (mut sock, _) = listener.accept().await.unwrap();
            sock.write_all(b"421 Private diagnostics\r\n")
                .await
                .unwrap();
        });
        let err = send_sample(&config).await.unwrap_err();
        assert!(!err.1.contains("Private diagnostics"));
        timeout(Duration::from_secs(2), relay)
            .await
            .unwrap()
            .unwrap();
    }

    #[tokio::test]
    async fn plain_only_allows_anonymous_loopback() {
        let mut config = local(25);
        config.host = "smtp.example.org".into();
        assert!(send_sample(&config).await.unwrap_err().1.contains("仅本机"));
        config.host = "localhost".into();
        config.username = "user".into();
        config.password = "password".into();
        assert!(send_sample(&config).await.unwrap_err().1.contains("免认证"));
    }
}
