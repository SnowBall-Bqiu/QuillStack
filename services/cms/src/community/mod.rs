use crate::app::App;
use crate::{
    app::{Error, Result},
    site::{field, hash},
};
use axum::{
    Router,
    http::StatusCode,
    routing::{get, post, put},
};
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::{AnyConnection, AnyPool};
mod accounts;
mod activity;
mod captcha;
mod config;
mod discussion;
mod friends;
mod mail;
pub mod newsletter;
mod recovery;
mod smtp;
#[cfg(test)]
mod tests;
pub use accounts::is_owner;
pub use recovery::recover_owner;

#[derive(Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
struct Filter {
    page: u32,
    page_size: u32,
    status: String,
}
impl Filter {
    fn bounds(&self) -> (i64, i64) {
        let size = if self.page_size == 0 {
            50
        } else {
            self.page_size.min(100)
        } as i64;
        (size, (self.page.max(1) - 1) as i64 * size)
    }
    fn state(&self) -> &str {
        if self.status.is_empty() {
            "all"
        } else {
            &self.status
        }
    }
}

fn iso(ms: i64) -> String {
    chrono::DateTime::from_timestamp_millis(ms)
        .unwrap_or_default()
        .to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
}
fn forbidden(s: &str) -> Error {
    Error(StatusCode::FORBIDDEN, s.into())
}
async fn lock(conn: &mut AnyConnection) -> Result<()> {
    sqlx::query("UPDATE qs_community SET generation=generation+1 WHERE singleton=1")
        .execute(conn)
        .await?;
    Ok(())
}

pub fn routes() -> Router<App> {
    Router::new()
        .route("/me", get(accounts::me))
        .route(
            "/newsletter",
            get(newsletter::status).post(newsletter::change),
        )
        .route("/newsletter/unsubscribe", post(newsletter::unsubscribe))
        .route("/install", post(accounts::install))
        .route("/register", post(accounts::register))
        .route("/login", post(accounts::login))
        .route("/logout", post(accounts::logout))
        .route("/activity", get(activity::feed))
        .route("/thread", get(discussion::thread))
        .route("/like", post(discussion::like))
        .route("/comment", post(discussion::comment))
        .route("/view", post(discussion::view))
        .route("/friend-requests", get(friends::mine).post(friends::apply))
        .layer(axum::extract::DefaultBodyLimit::max(128 * 1024))
}
pub fn admin_routes() -> Router<App> {
    Router::new()
        .route("/settings", get(config::get).put(config::put))
        .route("/mail", get(mail::admin).put(mail::save))
        .route("/mail/test", post(mail::test))
        .route(
            "/newsletter",
            get(newsletter::admin).put(newsletter::toggle),
        )
        .route("/users", get(accounts::users))
        .route("/users/{id}", put(accounts::moderate))
        .route("/invites", post(accounts::invite))
        .route(
            "/rules",
            get(discussion::get_override).put(discussion::set_override),
        )
        .route("/comments", get(discussion::comments))
        .route("/comments/{id}", put(discussion::moderate))
        .route("/friend-requests", get(friends::pending))
        .route("/friend-requests/{id}", put(friends::moderate))
        .route("/stats", get(discussion::stats))
        .layer(axum::extract::DefaultBodyLimit::max(128 * 1024))
}

pub async fn init(pool: &AnyPool) -> Result<()> {
    let mut conn = pool.acquire().await?;
    let mysql = conn.backend_name().eq_ignore_ascii_case("mysql");
    let suffix = if mysql {
        " ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin"
    } else {
        ""
    };
    for (name, cols) in [
        (
            "qs_community",
            "singleton BIGINT PRIMARY KEY, generation BIGINT NOT NULL, config BLOB NOT NULL",
        ),
        (
            "qs_members",
            "member_id CHAR(32) PRIMARY KEY, handle CHAR(64) NOT NULL UNIQUE, account_type VARCHAR(10) NOT NULL, state VARCHAR(12) NOT NULL, password_phc VARCHAR(256) NOT NULL, manually_approved BIGINT NOT NULL, joined BIGINT NOT NULL, profile BLOB NOT NULL",
        ),
        (
            "qs_sessions",
            "token_hash CHAR(64) PRIMARY KEY, member_id CHAR(32) NOT NULL, expires BIGINT NOT NULL",
        ),
        (
            "qs_invites",
            "code_hash CHAR(64) PRIMARY KEY, expires BIGINT NOT NULL",
        ),
        (
            "qs_rules",
            "object_id CHAR(64) PRIMARY KEY, options BLOB NOT NULL",
        ),
        (
            "qs_objects",
            "object_id CHAR(64) PRIMARY KEY, data BLOB NOT NULL",
        ),
        (
            "qs_likes",
            "object_id CHAR(64) NOT NULL, voter CHAR(64) NOT NULL, PRIMARY KEY(object_id,voter)",
        ),
        (
            "qs_comments",
            "comment_id CHAR(32) PRIMARY KEY, object_id CHAR(64) NOT NULL, member_id CHAR(32) NOT NULL, state VARCHAR(12) NOT NULL, stamp BIGINT NOT NULL, payload BLOB NOT NULL",
        ),
        (
            "qs_visits",
            "object_id CHAR(64) NOT NULL, visitor CHAR(64) NOT NULL, visit_day BIGINT NOT NULL, hits BIGINT NOT NULL, PRIMARY KEY(object_id,visitor,visit_day)",
        ),
        (
            "qs_used_checks",
            "fingerprint CHAR(64) PRIMARY KEY, expires BIGINT NOT NULL",
        ),
        (
            "qs_subscriptions",
            "member_id CHAR(32) PRIMARY KEY, email VARCHAR(254) NOT NULL, challenge CHAR(64) NOT NULL, created_ms BIGINT NOT NULL, confirmed_ms BIGINT NOT NULL, cancellation CHAR(32) NOT NULL UNIQUE",
        ),
        (
            "qs_article_lifetimes",
            "item_key CHAR(64) PRIMARY KEY, delivery_key CHAR(64) NOT NULL UNIQUE",
        ),
        (
            "qs_deliveries",
            "subscription_id CHAR(32) NOT NULL, item_key CHAR(64) NOT NULL, next_ms BIGINT NOT NULL, PRIMARY KEY(subscription_id,item_key)",
        ),
        (
            "qs_friend_requests",
            "request_id CHAR(32) PRIMARY KEY, member_id CHAR(32) NOT NULL, site_key CHAR(64) NOT NULL, state VARCHAR(12) NOT NULL, stamp BIGINT NOT NULL, payload BLOB NOT NULL",
        ),
    ] {
        sqlx::query(&format!(
            "CREATE TABLE IF NOT EXISTS {name} ({cols}){suffix}"
        ))
        .execute(&mut *conn)
        .await?;
    }
    for (table, index, keys) in [
        (
            "qs_comments",
            "qs_comment_thread",
            "object_id,state,stamp,comment_id",
        ),
        (
            "qs_comments",
            "qs_moderation_queue",
            "state,stamp,comment_id",
        ),
        ("qs_members", "qs_signup_queue", "account_type,state,joined"),
        ("qs_sessions", "qs_sessions_expiry", "expires"),
        ("qs_sessions", "qs_sessions_account", "member_id"),
        ("qs_invites", "qs_invites_expiry", "expires"),
        ("qs_used_checks", "qs_checks_expiry", "expires"),
        (
            "qs_friend_requests",
            "qs_friend_queue",
            "state,stamp,request_id",
        ),
        (
            "qs_friend_requests",
            "qs_friend_applicant",
            "member_id,stamp",
        ),
        ("qs_friend_requests", "qs_friend_site", "site_key,state"),
        ("qs_visits", "qs_unique_visitors", "visitor"),
    ] {
        let guard = if mysql { "" } else { "IF NOT EXISTS " };
        let sql = format!("CREATE INDEX {guard}{index} ON {table} ({keys})");
        if let Err(error) = sqlx::query(&sql).execute(&mut *conn).await {
            // MySQL lacks CREATE INDEX IF NOT EXISTS. Ignore only duplicate names.
            let exists = mysql
                && error
                    .as_database_error()
                    .and_then(|e| e.try_downcast_ref::<sqlx::mysql::MySqlDatabaseError>())
                    .is_some_and(|e| e.number() == 1061);
            if !exists {
                return Err(error.into());
            }
        }
    }
    let insert = if mysql {
        "INSERT IGNORE"
    } else {
        "INSERT OR IGNORE"
    };
    sqlx::query(&format!(
        "{insert} INTO qs_community(singleton,generation,config) VALUES (1,0,?)"
    ))
    .bind(b"{}".as_slice())
    .execute(&mut *conn)
    .await?;
    Ok(())
}

pub(super) fn object(kind: &str, id: &str) -> Result<String> {
    if !matches!(kind, "article" | "page") || id.trim().is_empty() {
        return Err(Error::bad("需提供有效的内容类型和 ID"));
    }
    Ok(hash(&format!("{kind}:{id}")))
}

pub async fn get_rules(conn: &mut AnyConnection, kind: &str, id: &str) -> Result<Value> {
    let raw: Option<Vec<u8>> = sqlx::query_scalar("SELECT options FROM qs_rules WHERE object_id=?")
        .bind(object(kind, id)?)
        .fetch_optional(conn)
        .await?;
    match raw {
        Some(data) => Ok(serde_json::from_slice(&data)?),
        None => {
            Ok(json!({"access":"inherit","likes":"inherit","comments":"inherit","stats":"inherit"}))
        }
    }
}

pub async fn save_rules(
    conn: &mut AnyConnection,
    kind: &str,
    id: &str,
    rule: &Value,
) -> Result<()> {
    let key = object(kind, id)?;
    if !rule.is_object() {
        return Err(Error::bad("请提供互动设置"));
    }
    let mut settings = get_rules(conn, kind, id).await?;
    for k in ["access", "likes", "comments", "stats"] {
        if rule.get(k).is_some() {
            let value = field(rule, k);
            if !(value == "inherit"
                || if k == "access" {
                    matches!(value, "guest" | "member")
                } else {
                    matches!(value, "on" | "off")
                })
            {
                return Err(Error::bad(format!("互动配置 {k} 不正确")));
            }
            settings[k] = json!(value);
        }
    }
    sqlx::query("DELETE FROM qs_rules WHERE object_id=?")
        .bind(&key)
        .execute(&mut *conn)
        .await?;
    sqlx::query("INSERT INTO qs_rules(object_id,options) VALUES (?,?)")
        .bind(&key)
        .bind(serde_json::to_vec(&settings)?)
        .execute(conn)
        .await?;
    Ok(())
}

fn verify_moderation(change: &Value, current: &str) -> Result<()> {
    if change.get("expectedStatus").and_then(Value::as_str) != Some(current) {
        return Err(Error(
            StatusCode::PRECONDITION_FAILED,
            format!("审核状态缺失或已变化，当前状态为 {current}。请刷新后重新核对。"),
        ));
    }
    Ok(())
}

pub async fn forget(conn: &mut AnyConnection, kind: &str, id: &str) -> Result<()> {
    let key = object(kind, id)?;
    if kind == "article" {
        // A recreated ID denotes a new work. Existing articles use the
        // original delivery key until deletion. Edits and withdrawals keep it.
        lock(conn).await?;
        let item = hash(id);
        let prior: Option<String> =
            sqlx::query_scalar("SELECT delivery_key FROM qs_article_lifetimes WHERE item_key=?")
                .bind(&item)
                .fetch_optional(&mut *conn)
                .await?;
        sqlx::query("DELETE FROM qs_deliveries WHERE item_key=?")
            .bind(prior.as_deref().unwrap_or(&item))
            .execute(&mut *conn)
            .await?;
        sqlx::query("REPLACE INTO qs_article_lifetimes(item_key,delivery_key) VALUES(?,?)")
            .bind(&item)
            .bind(hash(&crate::db::new_version()))
            .execute(&mut *conn)
            .await?;
    }
    for table in [
        "qs_rules",
        "qs_likes",
        "qs_comments",
        "qs_visits",
        "qs_objects",
    ] {
        sqlx::query(&format!("DELETE FROM {table} WHERE object_id=?"))
            .bind(&key)
            .execute(&mut *conn)
            .await?;
    }
    Ok(())
}
