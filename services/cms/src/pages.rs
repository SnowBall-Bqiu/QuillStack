use crate::{
    app::{App, Error, Result},
    community, db, public, publication,
    site::*,
    workspace::{self, edit_version},
};
use axum::{
    Json, Router,
    extract::{Path, Query, State},
    response::Html,
    routing::get as route_get,
};
use chrono::Utc;
use serde_json::{Value, json};
use sqlx::AnyConnection;
use std::collections::HashSet;
use uuid::Uuid;

pub fn admin_router() -> Router<App> {
    Router::new()
        .route("/pages", route_get(admin_list).post(create))
        .route("/pages/{id}", route_get(detail).put(update).delete(delete))
}
pub fn public_router() -> Router<App> {
    Router::new()
        .route("/api/public/pages", route_get(public_list))
        .route("/api/public/pages/{slug}", route_get(reader))
        .route("/share/pages/{id}", route_get(share))
}
pub async fn public_exists(conn: &mut AnyConnection, id: &str, now: i64) -> Result<bool> {
    let found: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM cms_pages WHERE item_key=? AND visible_ms<=?")
            .bind(hash(id))
            .bind(now)
            .fetch_one(conn)
            .await?;
    Ok(found > 0)
}

pub fn items(doc: &Value) -> Result<&[Value]> {
    match doc.get("pages") {
        None => Ok(&[]),
        Some(Value::Array(a)) => Ok(a.as_slice()),
        _ => Err(Error::bad("sitedoc.yaml 中的 pages 需要是列表")),
    }
}
pub fn validate(doc: &Value) -> Result<()> {
    let mut paths = HashSet::new();
    for article in articles(doc)? {
        paths.insert(normal(&article_path(field(article, "contentPath"))?));
    }
    let mut slugs = HashSet::new();
    let mut ids = HashSet::new();
    for page in items(doc)? {
        validate_meta(page)?;
        if !ids.insert(normal(field(page, "id")))
            || !slugs.insert(normal(field(page, "slug")))
            || !paths.insert(normal(&article_path(field(page, "contentPath"))?))
        {
            return Err(Error::conflict("独立页面 ID、地址或正文路径冲突"));
        }
    }
    Ok(())
}
fn owner(id: &str) -> String {
    hash(&format!("page:{id}"))
}
pub(crate) async fn clear(conn: &mut AnyConnection, id: &str) -> Result<()> {
    sqlx::query("DELETE FROM cms_pages WHERE item_key=?")
        .bind(hash(id))
        .execute(&mut *conn)
        .await?;
    sqlx::query("DELETE FROM cms_media WHERE owner_key=?")
        .bind(owner(id))
        .execute(conn)
        .await?;
    Ok(())
}
pub async fn index(
    conn: &mut AnyConnection,
    meta: &Value,
    body: &str,
    base: Option<&url::Url>,
) -> Result<()> {
    let id = field(meta, "id");
    let time = if is_draft(meta) {
        i64::MAX
    } else {
        date_ms(field(meta, "publishedAt"))?
    };
    sqlx::query("INSERT INTO cms_pages(item_key,slug_key,meta,visible_ms) VALUES(?,?,?,?)")
        .bind(hash(id))
        .bind(hash(&normal(field(meta, "slug"))))
        .bind(serde_json::to_vec(meta)?)
        .bind(time)
        .execute(&mut *conn)
        .await?;
    db::references(
        conn,
        &owner(id),
        publication::article_images(meta, body, base),
        time,
    )
    .await
}
pub async fn get(conn: &mut AnyConnection, id: &str, slug: bool) -> Result<Value> {
    let (sql, key) = if slug {
        (
            "SELECT meta FROM cms_pages WHERE slug_key=?",
            hash(&normal(id)),
        )
    } else {
        ("SELECT meta FROM cms_pages WHERE item_key=?", hash(id))
    };
    let data: Vec<u8> = sqlx::query_scalar(sql)
        .bind(key)
        .fetch_optional(conn)
        .await?
        .ok_or_else(Error::missing)?;
    Ok(serde_json::from_slice(&data)?)
}
pub async fn cards(conn: &mut AnyConnection, admin: bool) -> Result<Vec<Value>> {
    let cutoff = if admin {
        i64::MAX
    } else {
        Utc::now().timestamp_millis()
    };
    let data: Vec<Vec<u8>> = sqlx::query_scalar(
        "SELECT meta FROM cms_pages WHERE visible_ms<=? ORDER BY visible_ms DESC,item_key",
    )
    .bind(cutoff)
    .fetch_all(conn)
    .await?;
    data.iter()
        .map(|raw| Ok(summary(&serde_json::from_slice(raw)?, "")))
        .collect()
}
async fn admin_list(State(s): State<App>) -> Result<Json<Value>> {
    Ok(Json(json!(
        cards(&mut *s.pool.acquire().await?, true).await?
    )))
}
async fn public_list(State(s): State<App>) -> Result<Json<Value>> {
    Ok(Json(json!(
        cards(&mut *s.pool.acquire().await?, false).await?
    )))
}
async fn read(s: App, key: &str, admin: bool) -> Result<Json<Value>> {
    let mut tx = s.pool.begin().await?;
    let meta = get(&mut tx, key, !admin).await?;
    if !admin && (!visible(&meta, Utc::now().timestamp_millis()) || field(&meta, "slug") != key) {
        return Err(Error::missing());
    }
    let path = article_path(field(&meta, "contentPath"))?;
    let raw = if admin {
        db::file(&mut tx, &path).await?.ok_or_else(Error::missing)?
    } else {
        s.read_file(&mut tx, &path).await?.to_vec()
    };
    let body = String::from_utf8(raw).map_err(|_| Error::bad("页面正文需要 UTF-8 编码"))?;
    let mut card = summary(&meta, &body);
    card["content"] = Value::String(body);
    if admin {
        edit_version::attach(&mut tx, "page", &meta, &mut card).await?;
    }
    Ok(Json(card))
}
async fn reader(State(s): State<App>, Path(slug): Path<String>) -> Result<Json<Value>> {
    read(s, &slug, false).await
}
async fn detail(State(s): State<App>, Path(id): Path<String>) -> Result<Json<Value>> {
    read(s, &id, true).await
}
async fn share(State(s): State<App>, Path(id): Path<String>) -> Result<Html<String>> {
    let mut tx = s.pool.begin().await?;
    let meta = get(&mut tx, &id, false).await?;
    if !visible(&meta, Utc::now().timestamp_millis()) {
        return Err(Error::missing());
    }
    let settings = s.settings(&mut tx).await?;
    public::share_html(
        &settings,
        &meta,
        &format!("/pages/{}", public::segment(field(&meta, "slug"))),
        &format!("/share/images/pages/{}", public::segment(&id)),
    )
}
async fn create(State(s): State<App>, Json(patch): Json<Value>) -> Result<Json<Value>> {
    write(s, None, patch).await
}
async fn update(
    State(s): State<App>,
    Path(id): Path<String>,
    Json(patch): Json<Value>,
) -> Result<Json<Value>> {
    write(s, Some(id), patch).await
}
async fn write(s: App, existing: Option<String>, mut patch: Value) -> Result<Json<Value>> {
    let mut tx = s.pool.begin().await?;
    db::lock(&mut tx).await?;
    let mut doc = db::config(&mut tx, DOC).await?;
    let mut list = items(&doc)?.to_vec();
    let creating = existing.is_none();
    let id = existing.unwrap_or_else(|| Uuid::new_v4().simple().to_string());
    let pos = list.iter().position(|m| field(m, "id") == id);
    if pos.is_none() && !creating {
        return Err(Error::missing());
    }
    if !creating {
        edit_version::verify(&mut tx, "page", &id, field(&patch, "editVersion")).await?;
    }
    workspace::media_references::canonicalize_patch(&mut tx, &mut patch, s.base_url.as_deref())
        .await?;
    let mut page = edit(pos.map(|i| &list[i]), &patch, &id)?;
    if creating {
        page["contentPath"] = json!(format!("content/pages/{id}.md"));
    }
    let path = article_path(field(&page, "contentPath"))?;
    if creating && db::file(&mut tx, &path).await?.is_some() {
        return Err(Error::conflict("页面文件已存在"));
    }
    let stored;
    let text = match patch.get("content") {
        Some(Value::String(text)) => text.as_str(),
        None if !creating => {
            stored = db::file(&mut tx, &path).await?.ok_or_else(Error::missing)?;
            std::str::from_utf8(&stored).map_err(|_| Error::bad("页面正文需要 UTF-8 编码"))?
        }
        _ => return Err(Error::bad("需要填写 Markdown 正文")),
    };
    if !is_draft(&page) && text.trim().is_empty() {
        return Err(Error::bad("发布前请填写正文"));
    }
    if let Some(i) = pos {
        list[i] = page.clone()
    } else {
        list.push(page.clone())
    }
    doc["pages"] = Value::Array(list);
    validate(&doc)?;
    db::save(&mut tx, DOC, &yaml(&doc)?).await?;
    db::save(&mut tx, &path, text.as_bytes()).await?;
    clear(&mut tx, &id).await?;
    let base = publication::media_base(&db::config(&mut tx, SETTINGS).await?);
    index(&mut tx, &page, text, base.as_ref()).await?;
    if let Some(rule) = patch.get("interaction") {
        community::save_rules(&mut tx, "page", &id, rule).await?;
    }
    workspace::finish_edit(&mut tx, "page", &id, &patch).await?;
    let mut card = summary(&page, text);
    card["content"] = json!(text);
    edit_version::attach(&mut tx, "page", &page, &mut card).await?;
    tx.commit().await?;
    Ok(Json(card))
}
async fn delete(
    State(s): State<App>,
    Path(id): Path<String>,
    Query(query): Query<edit_version::VersionQuery>,
) -> Result<Json<Value>> {
    let mut tx = s.pool.begin().await?;
    db::lock(&mut tx).await?;
    edit_version::verify(&mut tx, "page", &id, &query.edit_version).await?;
    let mut doc = db::config(&mut tx, DOC).await?;
    let page = get(&mut tx, &id, false).await?;
    let mut list = items(&doc)?.to_vec();
    list.retain(|m| field(m, "id") != id);
    doc["pages"] = Value::Array(list);
    clear(&mut tx, &id).await?;
    db::remove_file(&mut tx, &article_path(field(&page, "contentPath"))?).await?;
    db::save(&mut tx, DOC, &yaml(&doc)?).await?;
    community::forget(&mut tx, "page", &id).await?;
    workspace::remove_draft(&mut tx, "page", &id).await?;
    tx.commit().await?;
    Ok(Json(json!({"ok":true})))
}
