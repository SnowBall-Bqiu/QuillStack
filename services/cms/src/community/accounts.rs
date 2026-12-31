use super::*;
use crate::{
    app::{App, digest},
    site::normal,
};
use argon2::{Argon2, PasswordHash, PasswordHasher, PasswordVerifier, password_hash::SaltString};
use axum::{
    Json,
    extract::{Path, Query, State},
    http::{HeaderMap, StatusCode, header::AUTHORIZATION},
};
use chrono::Utc;
use rand::{RngCore, rngs::OsRng};
use sqlx::Row;
use subtle::ConstantTimeEq;
use tokio::sync::Semaphore;

pub fn credentials(headers: &HeaderMap) -> Option<&str> {
    headers
        .get(AUTHORIZATION)?
        .to_str()
        .ok()?
        .strip_prefix("Bearer ")
        .filter(|s| !s.is_empty())
}

pub fn operator(s: &App, token: &str) -> bool {
    s.token
        .is_some_and(|value| bool::from(value.ct_eq(&digest(token))))
}

pub fn unauthorized() -> Error {
    Error(StatusCode::UNAUTHORIZED, "请登录有效账号后再操作".into())
}

pub async fn session(conn: &mut AnyConnection, token: &str) -> Result<Value> {
    let data:Option<Vec<u8>>=sqlx::query_scalar("SELECT m.profile FROM qs_sessions s JOIN qs_members m ON s.member_id=m.member_id WHERE s.token_hash=? AND s.expires>? AND m.state='active'")
        .bind(hash(token)).bind(Utc::now().timestamp()).fetch_optional(conn).await?;
    Ok(serde_json::from_slice(&data.ok_or_else(unauthorized)?)?)
}

pub async fn identity(conn: &mut AnyConnection, headers: &HeaderMap) -> Result<Option<Value>> {
    match credentials(headers) {
        None => Ok(None),
        Some(token) => Ok(Some(session(conn, token).await?)),
    }
}

pub async fn is_owner(s: &App, headers: &HeaderMap) -> Result<bool> {
    let Some(token) = credentials(headers) else {
        return Ok(false);
    };
    if operator(s, token) {
        return Ok(true);
    }
    let mut conn = s.pool.acquire().await?;
    Ok(session(&mut conn, token).await?["role"] == "owner")
}

async fn installed(conn: &mut AnyConnection) -> Result<bool> {
    let count: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM qs_members WHERE account_type='owner'")
            .fetch_one(conn)
            .await?;
    Ok(count > 0)
}

pub async fn me(State(s): State<App>, headers: HeaderMap) -> Result<Json<Value>> {
    let mut conn = s.pool.acquire().await?;
    let cfg = config::read(&mut conn).await?;
    let ready = installed(&mut conn).await?;
    let who = if credentials(&headers).is_some_and(|token| operator(&s, token)) {
        Some(json!({"id":"operator","username":"operator","displayName":"站主","role":"owner"}))
    } else {
        identity(&mut conn, &headers).await?
    };
    Ok(Json(
        json!({"user":who,"installed":ready,"registration":cfg["registration"],
        "registrationEnabled":cfg["registration"]!="closed","friendRequests":cfg["friendRequests"],
        "captcha":config::exposed(&cfg)}),
    ))
}

fn random_code() -> String {
    let mut entropy = [0u8; 32];
    OsRng.fill_bytes(&mut entropy);
    entropy.iter().map(|b| format!("{b:02x}")).collect()
}

async fn issue(conn: &mut AnyConnection, profile: Value) -> Result<Json<Value>> {
    let token = random_code();
    let now = Utc::now().timestamp();
    let expires = now
        + if profile["role"] == "owner" {
            43200
        } else {
            30 * 86400
        };
    sqlx::query("DELETE FROM qs_sessions WHERE expires<=?")
        .bind(now)
        .execute(&mut *conn)
        .await?;
    sqlx::query("INSERT INTO qs_sessions(token_hash,member_id,expires) VALUES (?,?,?)")
        .bind(hash(&token))
        .bind(field(&profile, "id"))
        .bind(expires)
        .execute(conn)
        .await?;
    Ok(Json(
        json!({"token":token,"user":profile,"expiresAt":iso(expires*1000)}),
    ))
}

// Bound concurrent memory-hard operations independently of the async worker pool.
static PASSWORD_WORK: Semaphore = Semaphore::const_new(4);
pub(super) async fn password_work(password: &str, expected: Option<String>) -> Result<String> {
    if !(8..=128).contains(&password.chars().count()) {
        return Err(Error::bad("密码长度须为 8 到 128 个字符"));
    }
    // Independent test sites share this process-wide memory budget. Queue
    // their password operations instead of treating them as traffic spikes.
    #[cfg(test)]
    let permit = PASSWORD_WORK.acquire().await.expect("password semaphore");
    #[cfg(not(test))]
    let permit = PASSWORD_WORK.try_acquire().map_err(|_| {
        Error(
            StatusCode::TOO_MANY_REQUESTS,
            "登录请求较多，请稍后重试".into(),
        )
    })?;
    let password = password.to_owned();
    tokio::task::spawn_blocking(move || {
        let _permit = permit;
        let argon = Argon2::default();
        if let Some(stored) = expected {
            let parsed = PasswordHash::new(&stored).map_err(|_| unauthorized())?;
            argon
                .verify_password(password.as_bytes(), &parsed)
                .map_err(|_| invalid_login())?;
            Ok(stored)
        } else {
            argon
                .hash_password(password.as_bytes(), &SaltString::generate(&mut OsRng))
                .map(|output| output.to_string())
                .map_err(|_| Error::bad("无法创建账号"))
        }
    })
    .await
    .map_err(|_| Error::bad("暂时无法处理账号请求"))?
}

fn invalid_login() -> Error {
    Error(
        StatusCode::UNAUTHORIZED,
        "账号、密码或登录身份不正确".into(),
    )
}

pub async fn install(
    State(s): State<App>,
    headers: HeaderMap,
    Json(form): Json<Value>,
) -> Result<Json<Value>> {
    let token = credentials(&headers).unwrap_or_else(|| field(&form, "setupToken"));
    if !operator(&s, token) {
        return Err(unauthorized());
    }
    create(s, form, true).await
}
pub async fn register(State(s): State<App>, Json(form): Json<Value>) -> Result<Json<Value>> {
    create(s, form, false).await
}

async fn create(s: App, form: Value, owner: bool) -> Result<Json<Value>> {
    let username = field(&form, "username").trim();
    if !(3..=48).contains(&username.chars().count())
        || !username
            .chars()
            .all(|c| c.is_alphanumeric() || "._-".contains(c))
    {
        return Err(Error::bad(
            "用户名须为 3 到 48 个字符，仅支持字母、汉字、数字、下划线、点和短横线",
        ));
    }
    let name = field(&form, "displayName").trim();
    let name = if name.is_empty() { username } else { name };
    if name.chars().count() > 48 || name.chars().any(char::is_control) {
        return Err(Error::bad("昵称最多 48 个字符"));
    }
    let cfg = config::read(&mut *s.pool.acquire().await?).await?;
    let mode = field(&cfg, "registration");
    let checked = if owner {
        None
    } else {
        if mode == "closed" {
            return Err(forbidden("站点暂未开放注册"));
        }
        Some(captcha::verify(&cfg, "signup", &form["captcha"]).await?)
    };
    let phc = password_work(field(&form, "password"), None).await?;
    let mut tx = s.pool.begin().await?;
    lock(&mut tx).await?;
    if owner && installed(&mut tx).await? {
        return Err(Error::conflict("站主账号已创建"));
    }
    if let Some(verification) = checked {
        verification.consume(&mut tx).await?;
    }
    let handle = hash(&normal(username));
    let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM qs_members WHERE handle=?")
        .bind(&handle)
        .fetch_one(&mut *tx)
        .await?;
    if count > 0 {
        return Err(Error::conflict("该用户名已被使用"));
    }
    if !owner && mode == "invite" {
        let used = sqlx::query("DELETE FROM qs_invites WHERE code_hash=? AND expires>?")
            .bind(hash(field(&form, "inviteCode").trim()))
            .bind(Utc::now().timestamp())
            .execute(&mut *tx)
            .await?;
        if used.rows_affected() != 1 {
            return Err(forbidden("邀请无效、已使用或已过期"));
        }
    }
    let role = if owner { "owner" } else { "reader" };
    let state = if !owner && mode == "approval" {
        "pending"
    } else {
        "active"
    };
    let id = uuid::Uuid::new_v4().simple().to_string();
    let now = Utc::now().timestamp_millis();
    let profile =
        json!({"id":id,"username":username,"displayName":name,"role":role,"createdAt":iso(now)});
    sqlx::query("INSERT INTO qs_members(member_id,handle,account_type,state,password_phc,manually_approved,joined,profile) VALUES (?,?,?,?,?,0,?,?)")
        .bind(&id).bind(&handle).bind(role).bind(state).bind(phc).bind(now)
        .bind(serde_json::to_vec(&profile)?).execute(&mut *tx).await?;
    let result = if state == "pending" {
        Json(json!({"pending":true,"status":"pending"}))
    } else {
        issue(&mut tx, profile).await?
    };
    tx.commit().await?;
    Ok(result)
}

pub async fn login(State(s): State<App>, Json(form): Json<Value>) -> Result<Json<Value>> {
    let role = form["role"].as_str().unwrap_or("reader");
    if !matches!(role, "reader" | "owner") {
        return Err(invalid_login());
    }
    let cfg = config::read(&mut *s.pool.acquire().await?).await?;
    let proof = captcha::verify(
        &cfg,
        if role == "owner" { "owner" } else { "login" },
        &form["captcha"],
    )
    .await?;
    let handle = hash(&normal(field(&form, "username").trim()));
    let record = sqlx::query(
        "SELECT password_phc,profile FROM qs_members WHERE handle=? AND account_type=?",
    )
    .bind(&handle)
    .bind(role)
    .fetch_optional(&s.pool)
    .await?
    .ok_or_else(invalid_login)?;
    let profile: Value = serde_json::from_slice(&record.try_get::<Vec<u8>, _>("profile")?)?;
    let phc = password_work(
        field(&form, "password"),
        Some(record.try_get("password_phc")?),
    )
    .await?;
    let mut tx = s.pool.begin().await?;
    lock(&mut tx).await?;
    proof.consume(&mut tx).await?;
    let state: Option<String> = sqlx::query_scalar(
        "SELECT state FROM qs_members WHERE handle=? AND account_type=? AND password_phc=?",
    )
    .bind(handle)
    .bind(role)
    .bind(phc)
    .fetch_optional(&mut *tx)
    .await?;
    match state.as_deref() {
        Some("active") => {}
        Some("pending") => return Err(forbidden("账号正在等待站主审核")),
        _ => return Err(forbidden("当前账号不能登录")),
    }
    let output = issue(&mut tx, profile).await?;
    tx.commit().await?;
    Ok(output)
}

pub async fn logout(State(s): State<App>, headers: HeaderMap) -> Result<Json<Value>> {
    if let Some(token) = credentials(&headers) {
        sqlx::query("DELETE FROM qs_sessions WHERE token_hash=?")
            .bind(hash(token))
            .execute(&s.pool)
            .await?;
    }
    Ok(Json(json!({"ok":true})))
}

pub async fn invite(State(s): State<App>) -> Result<Json<Value>> {
    let code = random_code()[..24].to_owned();
    let now = Utc::now().timestamp();
    let expiry = now + 86400 * 7;
    sqlx::query("DELETE FROM qs_invites WHERE expires<=?")
        .bind(now)
        .execute(&s.pool)
        .await?;
    sqlx::query("INSERT INTO qs_invites(code_hash,expires) VALUES (?,?)")
        .bind(hash(&code))
        .bind(expiry)
        .execute(&s.pool)
        .await?;
    Ok(Json(json!({"code":code,"expiresAt":iso(expiry*1000)})))
}

pub async fn users(State(s): State<App>, Query(filter): Query<Filter>) -> Result<Json<Value>> {
    let (limit, offset) = filter.bounds();
    let rows=sqlx::query("SELECT profile,state FROM qs_members WHERE account_type='reader' AND (?='all' OR state=?) ORDER BY joined DESC,member_id LIMIT ? OFFSET ?")
        .bind(filter.state()).bind(filter.state()).bind(limit).bind(offset).fetch_all(&s.pool).await?;
    let mut items = vec![];
    for row in rows {
        let mut item: Value = serde_json::from_slice(&row.try_get::<Vec<u8>, _>(0)?)?;
        item["status"] = json!(row.try_get::<String, _>(1)?);
        items.push(item);
    }
    let count: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM qs_members WHERE account_type='reader' AND (?='all' OR state=?)",
    )
    .bind(filter.state())
    .bind(filter.state())
    .fetch_one(&s.pool)
    .await?;
    Ok(Json(json!({"items":items,"total":count})))
}

pub async fn moderate(
    State(s): State<App>,
    Path(id): Path<String>,
    Json(change): Json<Value>,
) -> Result<Json<Value>> {
    let state = field(&change, "status");
    if !matches!(state, "active" | "rejected" | "disabled") {
        return Err(Error::bad("读者状态无效"));
    }
    let mut tx = s.pool.begin().await?;
    lock(&mut tx).await?;
    let current: String = sqlx::query_scalar(
        "SELECT state FROM qs_members WHERE member_id=? AND account_type='reader'",
    )
    .bind(&id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(Error::missing)?;
    verify_moderation(&change, &current)?;
    let result =
        sqlx::query("UPDATE qs_members SET state=? WHERE member_id=? AND account_type='reader'")
            .bind(state)
            .bind(&id)
            .execute(&mut *tx)
            .await?;
    if result.rows_affected() == 0 && current != state {
        return Err(Error::missing());
    }
    if state != "active" {
        sqlx::query("DELETE FROM qs_sessions WHERE member_id=?")
            .bind(&id)
            .execute(&mut *tx)
            .await?;
    }
    tx.commit().await?;
    Ok(Json(json!({"ok":true,"status":state})))
}
