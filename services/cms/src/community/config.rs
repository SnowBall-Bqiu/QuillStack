use super::*;
use crate::app::App;
use crate::workspace::edit_version;
use axum::{Json, extract::State};
use std::collections::HashSet;

pub const SCENES: [&str; 7] = [
    "owner",
    "signup",
    "login",
    "guestComment",
    "memberComment",
    "like",
    "friendRequest",
];
pub const PROVIDERS: [&str; 3] = ["cap", "turnstile", "geetest"];

pub fn defaults() -> Value {
    let mut settings = json!({
        "registration":"closed","access":"guest","review":"first",
        "comments":true,"likes":true,"stats":true,"friendRequests":true,
        "friendAutoApprove":false,"friendTrustedDomains":[],
        "captcha":{
            "provider":"off","checks":{},
            "cap":{"siteKey":"","endpoint":"","source":"instance","secret":""},
            "turnstile":{"siteKey":"","hostnames":[],"secret":""},
            "geetest":{"siteKey":"","secret":""}
        }
    });
    for name in SCENES {
        settings["captcha"]["checks"][name] = json!("inherit");
    }
    settings
}

pub async fn read(conn: &mut AnyConnection) -> Result<Value> {
    static TEMPLATE: std::sync::LazyLock<Value> = std::sync::LazyLock::new(defaults);
    let bytes: Vec<u8> = sqlx::query_scalar("SELECT config FROM qs_community WHERE singleton=1")
        .fetch_one(conn)
        .await?;
    let mut config: Value = serde_json::from_slice(&bytes)?;
    fill_missing(&mut config, &TEMPLATE)?;
    Ok(config)
}

// Older installations may predate individual providers or scenes. Preserve
// explicit overrides and secrets, and never rewrite stored settings on read.
fn fill_missing(config: &mut Value, template: &Value) -> Result<()> {
    let Some(fields) = template.as_object() else {
        return Ok(());
    };
    let current = config
        .as_object_mut()
        .ok_or_else(|| Error::bad("互动设置格式无效"))?;
    for (key, default) in fields {
        if let Some(value) = current.get_mut(key) {
            fill_missing(value, default)?;
        } else {
            current.insert(key.clone(), default.clone());
        }
    }
    Ok(())
}

pub fn resolve<'a>(config: &'a Value, scene: &str) -> &'a str {
    let cap = &config["captcha"];
    match field(&cap["checks"], scene) {
        "inherit" => field(cap, "provider"),
        custom => custom,
    }
}

pub fn exposed(config: &Value) -> Value {
    let mut output = json!({});
    for name in SCENES {
        let provider = resolve(config, name);
        let opts = &config["captcha"][provider];
        let mut show = json!({"provider":provider,"siteKey":field(opts,"siteKey")});
        if provider == "cap" {
            show["endpoint"] = opts["endpoint"].clone();
            show["source"] = opts["source"].clone();
        }
        output[name] = show;
    }
    output
}

fn sanitized(mut config: Value) -> Value {
    for name in PROVIDERS {
        let entry = &mut config["captcha"][name];
        let configured = !field(entry, "secret").is_empty();
        entry.as_object_mut().unwrap().remove("secret");
        entry["hasSecret"] = json!(configured);
        entry["secretSet"] = json!(configured);
    }
    config
}

fn enum_field(value: &mut Value, changes: &Value, key: &str, valid: &[&str]) -> Result<()> {
    if let Some(v) = changes.get(key) {
        if !v.as_str().is_some_and(|s| valid.contains(&s)) {
            return Err(Error::bad(format!("不支持的设置：{key}")));
        }
        value[key] = v.clone();
    }
    Ok(())
}

fn apply_change(mut config: Value, changes: &Value) -> Result<Value> {
    if !changes.is_object() {
        return Err(Error::bad("请提交互动规则对象"));
    }
    enum_field(
        &mut config,
        changes,
        "registration",
        &["closed", "open", "invite", "approval"],
    )?;
    enum_field(&mut config, changes, "access", &["guest", "member"])?;
    enum_field(&mut config, changes, "review", &["first", "all", "none"])?;
    for k in [
        "likes",
        "comments",
        "stats",
        "friendRequests",
        "friendAutoApprove",
    ] {
        if let Some(v) = changes.get(k) {
            if !v.is_boolean() {
                return Err(Error::bad(format!("{k} 必须是布尔开关")));
            }
            config[k] = v.clone();
        }
    }
    if let Some(domains) = changes.get("friendTrustedDomains") {
        config["friendTrustedDomains"] = friends::trusted_domains(domains)?;
    }
    if config["friendAutoApprove"] == true
        && config["friendTrustedDomains"]
            .as_array()
            .is_none_or(Vec::is_empty)
    {
        return Err(Error::bad("开启友链自动审核前请至少填写一个受信任域名"));
    }
    let patch = &changes["captcha"];
    let cap = &mut config["captcha"];
    enum_field(
        cap,
        patch,
        "provider",
        &["off", "cap", "turnstile", "geetest"],
    )?;
    for scene in SCENES {
        enum_field(
            &mut cap["checks"],
            &patch["checks"],
            scene,
            &["inherit", "off", "cap", "turnstile", "geetest"],
        )?;
    }
    for provider in PROVIDERS {
        let p = &patch[provider];
        let entry = &mut cap[provider];
        let previous_endpoint = field(entry, "endpoint").to_owned();
        for field_name in ["siteKey", "secret", "endpoint"] {
            if field_name == "endpoint" && provider != "cap" {
                continue;
            }
            if let Some(value) = p.get(field_name) {
                let text = value
                    .as_str()
                    .ok_or_else(|| Error::bad("服务标识或密钥格式错误"))?
                    .trim();
                if text.len() > 4096 {
                    return Err(Error::bad("配置过长"));
                }
                if field_name == "secret" && text.is_empty() {
                    continue;
                }
                if field_name == "siteKey"
                    && !text
                        .chars()
                        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.'))
                {
                    return Err(Error::bad("站点公钥格式错误"));
                }
                entry[field_name] = json!(if field_name == "endpoint" {
                    text.trim_end_matches('/')
                } else {
                    text
                });
            }
        }
        if p["clearSecret"] == true {
            entry["secret"] = json!("");
        }
        if provider == "cap" {
            enum_field(entry, p, "source", &["cdn", "instance"])?;
            let endpoint = field(entry, "endpoint");
            if endpoint != previous_endpoint
                && !field(entry, "secret").is_empty()
                && field(p, "secret").trim().is_empty()
            {
                return Err(Error::bad("变更 Cap 实例地址后需重新填写密钥"));
            }
            if !endpoint.is_empty()
                && !url::Url::parse(endpoint).is_ok_and(|u| {
                    let loopback =
                        matches!(u.host_str(), Some("127.0.0.1" | "localhost" | "[::1]"));
                    (u.scheme() == "https" || u.scheme() == "http" && loopback)
                        && u.host_str().is_some()
                        && u.query().is_none()
                        && u.fragment().is_none()
                        && u.username().is_empty()
                        && u.password().is_none()
                })
            {
                return Err(Error::bad(
                    "请使用 Cap 实例的 HTTPS 根地址，本机开发可用 HTTP",
                ));
            }
        }
        if provider == "turnstile"
            && let Some(hostnames) = p.get("hostnames")
        {
            let mut accepted = vec![];
            for host in hostnames
                .as_array()
                .ok_or_else(|| Error::bad("Turnstile 域名应为列表"))?
            {
                let host = host.as_str().unwrap_or("").trim().to_ascii_lowercase();
                if host.is_empty()
                    || host.len() > 253
                    || !host
                        .chars()
                        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-'))
                {
                    return Err(Error::bad("Turnstile 允许域名应为纯主机名，不含协议与端口"));
                }
                if !accepted.contains(&host) {
                    accepted.push(host);
                }
            }
            entry["hostnames"] = json!(accepted);
        }
    }
    let mut required = HashSet::from([field(&config["captcha"], "provider")]);
    required.extend(SCENES.iter().map(|s| resolve(&config, s)));
    for name in required {
        if name == "off" {
            continue;
        }
        let v = &config["captcha"][name];
        if field(v, "siteKey").is_empty()
            || field(v, "secret").is_empty()
            || name == "cap" && field(v, "endpoint").is_empty()
            || name == "turnstile" && v["hostnames"].as_array().is_none_or(|a| a.is_empty())
        {
            let scenes = SCENES
                .iter()
                .filter(|scene| resolve(&config, scene) == name)
                .copied()
                .collect::<Vec<_>>()
                .join("、");
            return Err(Error::bad(format!(
                "请先补齐 {name} 的服务配置或更改使用它的场景（{scenes}）"
            )));
        }
    }
    Ok(config)
}

async fn admin_settings(conn: &mut AnyConnection, cfg: Value) -> Result<Value> {
    let mut response = sanitized(cfg);
    let version = edit_version::form(conn, "community", &response).await?;
    response["editVersion"] = version.into();
    Ok(response)
}

pub async fn get(State(app): State<App>) -> Result<Json<Value>> {
    let mut tx = app.pool.begin().await?;
    let config = read(&mut tx).await?;
    Ok(Json(admin_settings(&mut tx, config).await?))
}

pub async fn put(State(app): State<App>, Json(patch): Json<Value>) -> Result<Json<Value>> {
    let mut tx = app.pool.begin().await?;
    super::lock(&mut tx).await?;
    let current = sanitized(read(&mut tx).await?);
    edit_version::check_form(
        &patch,
        &edit_version::form(&mut tx, "community", &current).await?,
    )?;
    let cfg = update(&mut tx, &patch).await?;
    let result = admin_settings(&mut tx, cfg).await?;
    tx.commit().await?;
    Ok(Json(result))
}

// Callers hold the community write lock for the duration of the transaction.
pub(super) async fn update(conn: &mut AnyConnection, patch: &Value) -> Result<Value> {
    let cfg = apply_change(read(conn).await?, patch)?;
    let bytes = serde_json::to_vec(&cfg)?;
    if bytes.len() > 48 * 1024 {
        return Err(Error::bad("配置内容过大"));
    }
    sqlx::query("UPDATE qs_community SET config=? WHERE singleton=1")
        .bind(bytes)
        .execute(&mut *conn)
        .await?;
    edit_version::advance(conn, "form", "community").await?;
    Ok(cfg)
}
