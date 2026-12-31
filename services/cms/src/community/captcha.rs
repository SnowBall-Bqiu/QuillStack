use super::{config, *};
use axum::http::StatusCode;
use chrono::Utc;
use hmac::{Hmac, Mac};
use sha2::Sha256;
use std::time::Duration;
#[cfg(test)]
mod tests;

const TURNSTILE: &str = "https://challenges.cloudflare.com/turnstile/v0/siteverify";
const GEETEST: &str = "https://gcaptcha4.geetest.com/validate";

pub struct Checked {
    snapshot: Value,
    fingerprint: Option<String>,
}

fn rejected() -> Error {
    Error(StatusCode::FORBIDDEN, "人机验证失败或已过期，请重试".into())
}
fn unavailable() -> Error {
    Error(
        StatusCode::SERVICE_UNAVAILABLE,
        "验证服务暂时不可用，请稍后重试".into(),
    )
}

pub async fn verify(config: &Value, scene: &str, token: &Value) -> Result<Checked> {
    let provider = config::resolve(config, scene);
    let v = &config["captcha"][provider];
    let url = match provider {
        "off" => {
            return Ok(Checked {
                snapshot: config.clone(),
                fingerprint: None,
            });
        }
        "cap" => format!(
            "{}/{}/siteverify",
            field(v, "endpoint"),
            field(v, "siteKey")
        ),
        "turnstile" => TURNSTILE.into(),
        "geetest" => GEETEST.into(),
        _ => return Err(unavailable()),
    };
    let fingerprint = request(provider, scene, v, token, &url).await?;
    Ok(Checked {
        snapshot: config.clone(),
        fingerprint: Some(fingerprint),
    })
}

async fn request(
    provider: &str,
    scene: &str,
    v: &Value,
    token: &Value,
    url: &str,
) -> Result<String> {
    let secret = field(v, "secret");
    let public = field(v, "siteKey");
    if secret.is_empty() || public.is_empty() {
        return Err(unavailable());
    }
    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(4))
        .timeout(Duration::from_secs(8))
        .build()
        .map_err(|_| unavailable())?;
    let req = client.post(url);
    let (req, identity) = if provider == "geetest" {
        let lot = field(token, "lot_number");
        let output = field(token, "captcha_output");
        let pass = field(token, "pass_token");
        let generated = token["gen_time"]
            .as_u64()
            .map(|t| t.to_string())
            .unwrap_or_else(|| field(token, "gen_time").into());
        if [lot, output, pass, &generated]
            .iter()
            .any(|s| s.is_empty() || s.len() > 8192)
            || token.get("captcha_id").is_some_and(|id| id != public)
        {
            return Err(rejected());
        }
        let mut mac =
            Hmac::<Sha256>::new_from_slice(secret.as_bytes()).map_err(|_| unavailable())?;
        mac.update(lot.as_bytes());
        let sig = format!("{:x}", mac.finalize().into_bytes());
        (
            req.query(&[("captcha_id", public)]).form(&[
                ("lot_number", lot),
                ("captcha_output", output),
                ("pass_token", pass),
                ("gen_time", generated.as_str()),
                ("sign_token", sig.as_str()),
            ]),
            lot,
        )
    } else {
        let proof = token
            .as_str()
            .filter(|v| !v.trim().is_empty() && v.len() <= 8192)
            .ok_or_else(rejected)?;
        (req.json(&json!({"secret":secret,"response":proof})), proof)
    };
    let mut response = req.send().await.map_err(|_| unavailable())?;
    if !response.status().is_success() {
        return Err(if response.status().is_client_error() {
            rejected()
        } else {
            unavailable()
        });
    }
    let mut body = vec![];
    while let Some(chunk) = response.chunk().await.map_err(|_| unavailable())? {
        if body.len() + chunk.len() > 65536 {
            return Err(unavailable());
        }
        body.extend_from_slice(&chunk);
    }
    let reply: Value = serde_json::from_slice(&body).map_err(|_| unavailable())?;
    let verified = match provider {
        "cap" => reply["success"] == true,
        "turnstile" => {
            reply["success"] == true
                && reply["action"] == scene
                && v["hostnames"].as_array().is_some_and(|hosts| {
                    hosts.iter().any(|h| {
                        h.as_str()
                            .is_some_and(|s| s.eq_ignore_ascii_case(field(&reply, "hostname")))
                    })
                })
        }
        "geetest" => {
            reply["result"] == "success" && reply.get("status").is_none_or(|s| s == "success")
        }
        _ => false,
    };
    if !verified {
        return Err(rejected());
    }
    Ok(hash(&format!("{provider}:{public}:{identity}")))
}

impl Checked {
    // Consume once in the same transaction as the protected action. No DB
    // write lock is held during the provider request.
    pub async fn consume(self, conn: &mut AnyConnection) -> Result<()> {
        if self.snapshot != config::read(conn).await? {
            return Err(Error::conflict("验证设置已更新，请刷新后重试"));
        }
        if let Some(key) = self.fingerprint {
            let now = Utc::now().timestamp();
            sqlx::query("DELETE FROM qs_used_checks WHERE expires<=?")
                .bind(now)
                .execute(&mut *conn)
                .await?;
            let n: i64 =
                sqlx::query_scalar("SELECT COUNT(*) FROM qs_used_checks WHERE fingerprint=?")
                    .bind(&key)
                    .fetch_one(&mut *conn)
                    .await?;
            if n > 0 {
                return Err(rejected());
            }
            sqlx::query("INSERT INTO qs_used_checks(fingerprint,expires) VALUES (?,?)")
                .bind(key)
                .bind(now + 86400)
                .execute(conn)
                .await?;
        }
        Ok(())
    }
}
