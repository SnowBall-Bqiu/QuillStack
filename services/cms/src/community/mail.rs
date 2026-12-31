//! Private, runtime-selectable sender. No credentials in public site settings or exports.
use super::*;
use axum::{Json, extract::State};
use serde::Serialize;
use std::time::Duration;
use url::Url;
use uuid::Uuid;

#[derive(Serialize, Deserialize)]
pub(super) struct Smtp {
    pub host: String,
    pub port: u16,
    pub security: String,
    #[serde(default)]
    pub username: String,
    #[serde(default)]
    pub password: String,
}

#[derive(Serialize, Deserialize)]
#[serde(tag = "provider", rename_all = "lowercase")]
pub(super) enum Mail {
    Environment,
    Smtp {
        from: String,
        #[serde(flatten)]
        config: Smtp,
    },
    Baota {
        from: String,
        endpoint: String,
        #[serde(default)]
        password: String,
    },
}

#[derive(Serialize, Deserialize)]
struct Profile {
    revision: String,
    #[serde(flatten)]
    mail: Mail,
}

fn local(host: &str) -> bool {
    matches!(host, "localhost" | "127.0.0.1" | "::1" | "[::1]")
}
fn http_endpoint(raw: &str) -> Option<Url> {
    let url = Url::parse(raw).ok()?;
    let host = url.host_str()?;
    if (url.scheme() == "https" || (url.scheme() == "http" && local(host)))
        && url.username().is_empty()
        && url.password().is_none()
    {
        Some(url)
    } else {
        None
    }
}

// The original bearer/JSON gateway remains an opt-in deployment fallback.
// Its URL and token never enter the editable profile.
fn environment() -> Option<(Url, String, String)> {
    let url = http_endpoint(&std::env::var("CMS_MAIL_ENDPOINT").ok()?)?;
    let key = std::env::var("CMS_MAIL_TOKEN").ok()?;
    let sender = std::env::var("CMS_MAIL_FROM").ok()?;
    if key.trim().is_empty() || sender.trim().is_empty() || sender.contains(['\r', '\n']) {
        return None;
    }
    Some((url, key, sender))
}

fn check_email(address: &str) -> Result<()> {
    if address.len() > 254 || !crate::site::valid_email(address) {
        return Err(Error::bad("请填写有效的邮箱地址"));
    }
    Ok(())
}

fn check_password(password: &str) -> Result<()> {
    if password.trim().is_empty() || password.len() > 4096 || password.chars().any(char::is_control)
    {
        return Err(Error::bad(
            "请填写密码或授权码，更换服务地址或账号后需要重新填写",
        ));
    }
    Ok(())
}

impl Profile {
    async fn read(c: &mut AnyConnection) -> Result<Self> {
        let bytes: Option<Vec<u8>> =
            sqlx::query_scalar("SELECT payload FROM cms_options WHERE opt_key='mail'")
                .fetch_optional(c)
                .await?;
        match bytes {
            Some(data) => Ok(serde_json::from_slice(&data)?),
            None => Ok(Self {
                revision: "0".to_owned(),
                mail: Mail::Environment,
            }),
        }
    }

    fn summary(&self) -> Json<Value> {
        let env = environment().is_some();
        let mut output = match &self.mail {
            Mail::Environment => json!({"provider":"environment","hasPassword":false}),
            Mail::Baota { from, endpoint, .. } => {
                json!({"provider":"baota","from":from,"endpoint":endpoint,"hasPassword":true})
            }
            Mail::Smtp { from, config: s } => json!({
                "provider":"smtp","from":from,"host":s.host,"port":s.port,
                "security":s.security,"username":s.username,"hasPassword":!s.password.is_empty()
            }),
        };
        output["revision"] = json!(self.revision);
        output["environmentConfigured"] = json!(env);
        output["configured"] = json!(env || !matches!(self.mail, Mail::Environment));
        Json(output)
    }

    // Both test and save must check the target *before* reusing a stored password.
    fn apply(&self, input: Value) -> Result<Self> {
        let mut next: Self = serde_json::from_value(input)
            .map_err(|_| Error::bad("请检查发件方式、必填项和端口"))?;
        if self.revision != next.revision {
            return Err(Error::conflict("发件设置已变更，请读取最新设置后再操作"));
        }
        match &mut next.mail {
            Mail::Environment => {}
            Mail::Baota {
                from,
                endpoint,
                password,
            } => {
                check_email(from)?;
                let url = http_endpoint(endpoint.trim())
                    .filter(|url| {
                        endpoint.len() <= 2048
                            && url.query().is_none()
                            && url.fragment().is_none()
                            && !endpoint.chars().any(char::is_control)
                    })
                    .ok_or_else(|| {
                        Error::bad("请填写宝塔邮局的 HTTPS 发件地址，不能包含凭据、查询参数或锚点")
                    })?;
                *endpoint = if url.path() == "/" {
                    format!("{}mail_sys/send_mail_http.json", url)
                } else {
                    url.to_string()
                };
                if password.is_empty()
                    && let Mail::Baota {
                        from: old,
                        endpoint: target,
                        password: secret,
                    } = &self.mail
                    && old == from
                    && target == endpoint
                {
                    password.clone_from(secret);
                }
                check_password(password)?;
            }
            Mail::Smtp { from, config: s } => {
                check_email(from)?;
                s.host = s.host.trim().to_ascii_lowercase();
                s.username = s.username.trim().to_owned();
                let valid_host = !s.host.is_empty()
                    && s.host.len() <= 253
                    && (s.host.parse::<std::net::IpAddr>().is_ok()
                        || s.host.split('.').all(|label| {
                            !label.is_empty()
                                && label.len() <= 63
                                && !label.starts_with('-')
                                && !label.ends_with('-')
                                && label
                                    .bytes()
                                    .all(|b| b.is_ascii_alphanumeric() || b == b'-')
                        }));
                if !valid_host || s.port == 0 {
                    return Err(Error::bad(
                        "请填写 SMTP 主机名或 IP 地址及 1 至 65535 的端口",
                    ));
                }
                match s.security.as_str() {
                    "tls" | "starttls" => {}
                    "plain" if local(&s.host) && s.username.is_empty() && s.password.is_empty() => {
                    }
                    _ => {
                        return Err(Error::bad(
                            "请选择 TLS 或 STARTTLS。明文只限本机回环且不能使用账号密码",
                        ));
                    }
                }
                if s.username.len() > 320 || s.username.chars().any(char::is_control) {
                    return Err(Error::bad("SMTP 用户名无效"));
                }
                if !s.username.is_empty() {
                    if s.password.is_empty()
                        && let Mail::Smtp {
                            from: old,
                            config: previous,
                        } = &self.mail
                        && old == from
                        && previous.host == s.host
                        && previous.port == s.port
                        && previous.security == s.security
                        && previous.username == s.username
                    {
                        s.password.clone_from(&previous.password);
                    }
                    check_password(&s.password)?;
                } else if !s.password.is_empty() {
                    return Err(Error::bad("请填写 SMTP 用户名"));
                }
            }
        }
        next.revision = Uuid::new_v4().simple().to_string();
        Ok(next)
    }
}

pub(super) async fn admin(State(s): State<App>) -> Result<Json<Value>> {
    Ok(Profile::read(&mut *s.pool.acquire().await?)
        .await?
        .summary())
}

pub(super) async fn save(State(s): State<App>, Json(input): Json<Value>) -> Result<Json<Value>> {
    let mut tx = s.pool.begin().await?;
    lock(&mut tx).await?;
    let next = Profile::read(&mut tx).await?.apply(input)?;
    if !next.mail.configured() && newsletter::settings(&mut tx).await?["enabled"] == true {
        return Err(Error::bad("清除发件配置前，请先暂停邮件订阅"));
    }
    sqlx::query("REPLACE INTO cms_options(opt_key,payload) VALUES ('mail',?)")
        .bind(serde_json::to_vec(&next)?)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(next.summary())
}

pub(super) async fn test(State(s): State<App>, Json(input): Json<Value>) -> Result<Json<Value>> {
    let to = field(&input, "to").trim().to_owned();
    check_email(&to)?;
    let current = Profile::read(&mut *s.pool.acquire().await?).await?;
    let next = current.apply(input)?;
    next.mail
        .send(
            &to,
            "QuillStack 发件测试",
            "这是一封测试邮件。收到此邮件说明发件服务可以正常投递。",
            &Uuid::new_v4().to_string(),
        )
        .await?;
    Ok(Json(json!({"ok":true})))
}

impl Mail {
    fn configured(&self) -> bool {
        !matches!(self, Self::Environment) || environment().is_some()
    }

    pub(super) async fn load(c: &mut AnyConnection) -> Result<Option<Self>> {
        let mail = Profile::read(c).await?.mail;
        Ok(mail.configured().then_some(mail))
    }

    pub(super) async fn send(
        &self,
        to: &str,
        subject: &str,
        text: &str,
        unique: &str,
    ) -> Result<()> {
        check_email(to)?;
        let fail = || Error::bad("邮件投递失败，请检查发件服务地址和凭据");
        let http = || {
            reqwest::Client::builder()
                .timeout(Duration::from_secs(10))
                .redirect(reqwest::redirect::Policy::none())
                .build()
                .map_err(|_| fail())
        };
        match self {
            Self::Environment => {
                let (url, key, sender) =
                    environment().ok_or_else(|| Error::bad("未配置环境变量发件服务"))?;
                let response = http()?
                    .post(url)
                    .bearer_auth(key)
                    .header("Idempotency-Key", hash(unique))
                    .json(&json!({"from":sender,"to":[to],"subject":subject,"text":text}))
                    .send()
                    .await
                    .map_err(|_| fail())?;
                if !response.status().is_success() {
                    return Err(fail());
                }
            }
            Self::Baota {
                from,
                endpoint,
                password,
            } => {
                let mut response = http()?
                    .post(endpoint)
                    .form(&[
                        ("mail_from", from.as_str()),
                        ("password", password.as_str()),
                        ("mail_to", to),
                        ("subject", subject),
                        ("content", text),
                        ("subtype", "plain"),
                    ])
                    .send()
                    .await
                    .map_err(|_| fail())?;
                if !response.status().is_success() {
                    return Err(fail());
                }
                // A login page or an error from the mail server can also have HTTP 200.
                let mut body = Vec::new();
                while let Some(chunk) = response.chunk().await.map_err(|_| fail())? {
                    if body.len() + chunk.len() > 65536 {
                        return Err(fail());
                    }
                    body.extend_from_slice(&chunk);
                }
                let data: Value = serde_json::from_slice(&body)
                    .map_err(|_| Error::bad("宝塔未返回有效的 JSON，请检查发件 API 地址"))?;
                if data["status"] != true && data["status"] != 1 {
                    return Err(Error::bad(
                        "宝塔邮局未接受邮件，请检查发件地址、邮箱密码和邮局服务状态",
                    ));
                }
            }
            Self::Smtp { from, config } => smtp::send(config, from, to, subject, text).await?,
        }
        Ok(())
    }
}
