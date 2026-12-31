//! Only approved public fields are appended to the current friends document.
//! Unless the site owner explicitly trusts the domains, require manual review.
use super::*;
use crate::{
    db,
    site::{FRIENDS, validate_friends},
    workspace::edit_version,
};
use axum::{
    Json,
    extract::{Path, Query, State},
    http::HeaderMap,
};
use chrono::Utc;
use sqlx::Row;
use url::Url;
use uuid::Uuid;

async fn reader(conn: &mut AnyConnection, headers: &HeaderMap) -> Result<Value> {
    accounts::identity(conn, headers)
        .await?
        .filter(|user| user["role"] == "reader")
        .ok_or_else(accounts::unauthorized)
}

fn web_url(value: &str) -> Result<Url> {
    let invalid = || Error::bad("站点和头像请使用不带账号、密码或自定义端口的 HTTPS 域名地址");
    if value.len() > 2048 || value.chars().any(char::is_control) {
        return Err(invalid());
    }
    Url::parse(value.trim())
        .ok()
        .filter(|url| {
            url.scheme() == "https"
                && url
                    .domain()
                    .is_some_and(|host| host.trim_end_matches('.').contains('.'))
                && url.username().is_empty()
                && url.password().is_none()
                && url.port().is_none()
        })
        .ok_or_else(invalid)
}

pub(super) fn trusted_domains(input: &Value) -> Result<Value> {
    let invalid = || Error::bad("友链受信任域名仅填写完整主机名，不含协议、通配符、端口或路径");
    let entries = input.as_array().ok_or_else(invalid)?;
    if entries.len() > 100 {
        return Err(Error::bad("友链最多设置 100 个受信任域名"));
    }
    let mut domains = Vec::new();
    for domain in entries {
        let raw = domain.as_str().ok_or_else(invalid)?.trim();
        if raw.is_empty() {
            continue;
        }
        if raw.contains('%') {
            return Err(invalid());
        }
        let url::Host::Domain(host) = url::Host::parse(raw).map_err(|_| invalid())? else {
            return Err(invalid());
        };
        if !host.contains('.')
            || host.len() > 253
            || host.split('.').any(|label| {
                label.is_empty()
                    || label.len() > 63
                    || label.starts_with('-')
                    || label.ends_with('-')
                    || !label
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b == b'-')
            })
        {
            return Err(invalid());
        }
        if !domains.contains(&host) {
            domains.push(host);
        }
    }
    Ok(json!(domains))
}

fn auto_approve(cfg: &Value, url: &Url, avatar: &Url) -> bool {
    // Only canonical home pages qualify. An arbitrary subpath, query or
    // fragment might target user-generated content or an open redirect.
    let trusted = |link: &Url| {
        cfg["friendTrustedDomains"]
            .as_array()
            .is_some_and(|domains| domains.iter().any(|d| d.as_str() == link.domain()))
    };
    cfg["friendAutoApprove"] == true
        && url.path() == "/"
        && url.query().is_none()
        && url.fragment().is_none()
        && trusted(url)
        && trusted(avatar)
}

fn site_key(url: &Url) -> String {
    hash(&format!(
        "{}{}",
        url.host_str().unwrap_or("").trim_end_matches('.'),
        url.path().trim_end_matches('/')
    ))
}

fn duplicate(friends: &Value, key: &str) -> Result<()> {
    if friends["links"]
        .as_array()
        .into_iter()
        .flatten()
        .any(|item| Url::parse(field(item, "url")).is_ok_and(|url| site_key(&url) == key))
    {
        return Err(Error::conflict("该站点已在友情链接中"));
    }
    Ok(())
}

async fn publish(conn: &mut AnyConnection, mut friends: Value, link: &Value) -> Result<Value> {
    friends["links"]
        .as_array_mut()
        .ok_or_else(|| Error::bad("缺少友链列表"))?
        .push(link.clone());
    validate_friends(&friends)?;
    edit_version::save_config(conn, FRIENDS, &friends).await?;
    Ok(friends)
}

pub async fn mine(State(s): State<App>, headers: HeaderMap) -> Result<Json<Value>> {
    let mut conn = s.pool.acquire().await?;
    let member = reader(&mut conn, &headers).await?;
    let state: Option<String> = sqlx::query_scalar(
        "SELECT state FROM qs_friend_requests WHERE member_id=? ORDER BY stamp DESC,request_id DESC LIMIT 1",
    ).bind(field(&member, "id")).fetch_optional(&mut *conn).await?;
    Ok(Json(json!({"status":state})))
}

pub async fn apply(
    State(s): State<App>,
    headers: HeaderMap,
    Json(input): Json<Value>,
) -> Result<Json<Value>> {
    let cfg = {
        let mut conn = s.pool.acquire().await?;
        reader(&mut conn, &headers).await?;
        config::read(&mut conn).await?
    };
    if cfg["friendRequests"] != true {
        return Err(forbidden("本站已关闭在线友链申请"));
    }
    let name = field(&input, "name").trim();
    let description = field(&input, "description").trim();
    if !(1..=64).contains(&name.chars().count()) || name.chars().any(char::is_control) {
        return Err(Error::bad("站点名称须为 1 至 64 个字符"));
    }
    if !(1..=300).contains(&description.chars().count()) || description.contains('\0') {
        return Err(Error::bad("站点简介须为 1 至 300 个字符"));
    }
    let url = web_url(field(&input, "url"))?;
    let avatar = web_url(field(&input, "avatar"))?;
    let site = site_key(&url);
    let approved = auto_approve(&cfg, &url, &avatar);
    let check = captcha::verify(&cfg, "friendRequest", &input["captcha"]).await?;
    let mut tx = s.pool.begin().await?;
    if approved {
        db::lock(&mut tx).await?;
    }
    lock(&mut tx).await?;
    check.consume(&mut tx).await?;
    let member = reader(&mut tx, &headers).await?;
    let who = field(&member, "id");
    let pending: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM qs_friend_requests WHERE state='pending' AND (member_id=? OR site_key=?)"
    ).bind(who).bind(&site).fetch_one(&mut *tx).await?;
    if pending > 0 {
        return Err(Error::conflict("这个账号或站点已有待审核的申请"));
    }
    let friends = db::config(&mut tx, FRIENDS).await?;
    duplicate(&friends, &site)?;
    let id = Uuid::new_v4().simple().to_string();
    let link = json!({"id":format!("friend-{id}"),"name":name,"url":url.as_str(),
        "avatar":avatar.as_str(),"description":description,"tags":[]});
    let status = if approved {
        publish(&mut tx, friends, &link).await?;
        "approved"
    } else {
        "pending"
    };
    // Rapid resubmissions after rejection can share the same clock tick.
    // Keep each reader's latest status deterministic, regardless of UUID order.
    let last: Option<i64> = sqlx::query_scalar(
        "SELECT stamp FROM qs_friend_requests WHERE member_id=? ORDER BY stamp DESC LIMIT 1",
    )
    .bind(who)
    .fetch_optional(&mut *tx)
    .await?;
    let stamp = Utc::now()
        .timestamp_millis()
        .max(last.unwrap_or_default() + 1);
    sqlx::query("INSERT INTO qs_friend_requests(request_id,member_id,site_key,state,stamp,payload) VALUES(?,?,?,?,?,?)")
        .bind(id).bind(who).bind(site).bind(status).bind(stamp)
        .bind(serde_json::to_vec(&link)?).execute(&mut *tx).await?;
    tx.commit().await?;
    Ok(Json(json!({"status":status})))
}

pub async fn pending(State(s): State<App>, Query(filter): Query<Filter>) -> Result<Json<Value>> {
    let (limit, offset) = filter.bounds();
    let mut tx = s.pool.begin().await?;
    let rows = sqlx::query("SELECT r.request_id,r.stamp,r.payload,m.profile,m.state FROM qs_friend_requests r
        JOIN qs_members m ON r.member_id=m.member_id WHERE r.state='pending' ORDER BY r.stamp,r.request_id LIMIT ? OFFSET ?")
        .bind(limit).bind(offset).fetch_all(&mut *tx).await?;
    let mut items = Vec::new();
    for row in rows {
        let link: Value = serde_json::from_slice(&row.try_get::<Vec<u8>, _>(2)?)?;
        let member: Value = serde_json::from_slice(&row.try_get::<Vec<u8>, _>(3)?)?;
        items.push(json!({"id":row.try_get::<String,_>(0)?,"createdAt":iso(row.try_get(1)?),
            "link":link,"username":member["username"],"active":row.try_get::<String,_>(4)?=="active"}));
    }
    let total: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM qs_friend_requests WHERE state='pending'")
            .fetch_one(&mut *tx)
            .await?;
    Ok(Json(json!({"items":items,"total":total})))
}

pub async fn moderate(
    State(s): State<App>,
    Path(id): Path<String>,
    Json(input): Json<Value>,
) -> Result<Json<Value>> {
    let status = field(&input, "status");
    if !matches!(status, "approved" | "rejected") {
        return Err(Error::bad("请选择通过或拒绝"));
    }
    let mut tx = s.pool.begin().await?;
    if status == "approved" {
        db::lock(&mut tx).await?;
    }
    lock(&mut tx).await?;
    let row = sqlx::query(
        "SELECT r.payload,r.site_key,m.state FROM qs_friend_requests r
        JOIN qs_members m ON r.member_id=m.member_id WHERE r.request_id=? AND r.state='pending'",
    )
    .bind(&id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| Error::conflict("该申请已处理，请刷新申请列表"))?;
    let mut result = json!({"status":status});
    if status == "approved" {
        if row.try_get::<String, _>(2)? != "active" {
            return Err(Error::conflict("该读者账号已停用"));
        }
        // Never accept a replacement list from the browser. Preserve edits
        // made while the review was open, and invalidate old card editors.
        let friends = db::config(&mut tx, FRIENDS).await?;
        duplicate(&friends, &row.try_get::<String, _>(1)?)?;
        let link: Value = serde_json::from_slice(&row.try_get::<Vec<u8>, _>(0)?)?;
        let friends = publish(&mut tx, friends, &link).await?;
        result["friends"] = edit_version::config_response(&mut tx, FRIENDS, friends).await?;
    }
    sqlx::query("UPDATE qs_friend_requests SET state=? WHERE request_id=?")
        .bind(status)
        .bind(id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(Json(result))
}
