use crate::{
    app::{App, Error, Result},
    db, package, pages, publication,
    site::*,
};
use axum::{
    Json, Router,
    extract::{Path, Query, State},
    routing::{get, post},
};
use chrono::Utc;
use serde_json::{Value, json};
use sqlx::{AnyConnection, Row};

pub(crate) mod edit_version;
pub(crate) mod media_links;
mod media_names;
pub(crate) mod media_references;
mod taxonomy_links;
pub(crate) use media_names::valid_display_name;

pub fn admin_router() -> Router<App> {
    Router::new()
        .route("/initialize", post(initialize))
        .route("/about", get(read_about).put(about))
        .route("/cache", get(cache_status).put(toggle_cache))
        .merge(crate::media::admin_router())
        .route(
            "/media/library",
            get(library).put(media_names::rename).delete(remove_media),
        )
        .route(
            "/drafts/{kind}/{id}",
            get(draft).put(save_draft).delete(discard_draft),
        )
        .route("/taxonomy", get(counts).put(taxonomy))
}

fn database(conn: &AnyConnection) -> &'static str {
    if conn.backend_name().eq_ignore_ascii_case("mysql") {
        "MySQL"
    } else {
        "SQLite"
    }
}
pub async fn installation(State(s): State<App>) -> Result<Json<Value>> {
    let mut tx = s.pool.begin().await?;
    let ready = db::site_state(&mut tx).await? == db::SiteState::Installed;
    Ok(Json(json!({
        "initialized":ready,
        "database":database(&tx),
        "setupTokenConfigured":s.token.is_some()
    })))
}

async fn initialize(State(s): State<App>, Json(data): Json<Value>) -> Result<Json<Value>> {
    let title = field(&data, "siteTitle").trim();
    let author = field(&data, "author").trim();
    if title.is_empty() || author.is_empty() {
        return Err(Error::bad("请输入站点名称与作者昵称"));
    }
    let submitted = field(&data, "siteUrl").trim();
    let root = if submitted.is_empty() {
        s.base_url.as_deref().unwrap_or("")
    } else {
        submitted
    };
    validate_site_root(root)?;
    let settings = publication::settings(&json!({
        "siteTitle":title,"siteDescription":field(&data,"description"),
        "author":{"name":author},"header":{"title":author},
        "seo":{"siteUrl":root,"rss":{"enabled":true}},
        "navigation":[{"id":"home","label":"首页","href":"/"},{"id":"category","label":"分类","href":"/category"},{"id":"friends","label":"友链","href":"/friends"}],
        "sitemap":{"enabled":true},"categories":[],
    }));
    let friends = publication::friends(
        &json!({"description":"","applyInfo":{"email":field(&data,"email")},"links":[]}),
    );
    let input = Files::from([
        (SETTINGS.into(), yaml(&settings)?),
        (DOC.into(), yaml(&json!({"articles":[]}))?),
        (FRIENDS.into(), yaml(&friends)?),
    ]);
    // This explicit blank install can reuse pre-install private uploads. The
    // importer verifies the site is still uninitialized under its write lock.
    let options = package::Decisions {
        scopes: Some(
            ["settings", "friends", "articles", "pages"]
                .map(String::from)
                .into(),
        ),
        ..Default::default()
    };
    let report = package::reviewed_import(&s.pool, &s.media, input, false, true, options).await?;
    if !report.ok {
        return Err(Error::conflict("站点已初始化，请刷新页面"));
    }
    crate::admin::settings(State(s)).await
}

async fn about_snapshot(conn: &mut AnyConnection) -> Result<Value> {
    let content = String::from_utf8(db::file(conn, ABOUT).await?.unwrap_or_default())
        .map_err(|_| Error::bad("content/about.md 需要使用 UTF-8 编码"))?;
    let version = edit_version::form(conn, ABOUT, &content).await?;
    Ok(json!({"content":content,"editVersion":version}))
}

async fn read_about(State(s): State<App>) -> Result<Json<Value>> {
    let mut tx = s.pool.begin().await?;
    Ok(Json(about_snapshot(&mut tx).await?))
}

async fn about(State(s): State<App>, Json(mut data): Json<Value>) -> Result<Json<Value>> {
    let mut tx = s.pool.begin().await?;
    db::lock(&mut tx).await?;
    media_references::canonicalize_patch(&mut tx, &mut data, s.base_url.as_deref()).await?;
    let content = data["content"]
        .as_str()
        .ok_or_else(|| Error::bad("需要 Markdown 正文"))?;
    let snapshot = about_snapshot(&mut tx).await?;
    edit_version::check_form(&data, field(&snapshot, "editVersion"))?;
    sqlx::query("DELETE FROM cms_media WHERE owner_key='about'")
        .execute(&mut *tx)
        .await?;
    if content.trim().is_empty() {
        db::remove_file(&mut tx, ABOUT).await?;
    } else {
        db::save(&mut tx, ABOUT, content.as_bytes()).await?;
        let base = publication::media_base(&db::config(&mut tx, SETTINGS).await?);
        db::index_about(&mut tx, content, base.as_ref()).await?;
    }
    edit_version::advance(&mut tx, "form", ABOUT).await?;
    let mut result = about_snapshot(&mut tx).await?;
    result["ok"] = json!(true);
    tx.commit().await?;
    Ok(Json(result))
}
pub async fn cache_enabled(conn: &mut AnyConnection) -> Result<Option<bool>> {
    let bytes: Option<Vec<u8>> =
        sqlx::query_scalar("SELECT payload FROM cms_options WHERE opt_key='cache'")
            .fetch_optional(conn)
            .await?;
    Ok(bytes.map(|v| v == b"1"))
}
async fn cache_status(State(s): State<App>) -> Result<Json<Value>> {
    let mut conn = s.pool.acquire().await?;
    let engine = database(&conn);
    let active = cache_enabled(&mut conn).await?;
    drop(conn);
    if let Some(active) = active {
        s.cache.set_enabled(active).await;
    }
    let mut status = s.cache.status().await;
    status["database"] = json!(engine);
    Ok(Json(status))
}
async fn toggle_cache(State(s): State<App>, Json(data): Json<Value>) -> Result<Json<Value>> {
    let enabled = data["enabled"]
        .as_bool()
        .ok_or_else(|| Error::bad("缓存开关格式错误"))?;
    let mut tx = s.pool.begin().await?;
    db::lock(&mut tx).await?;
    sqlx::query("DELETE FROM cms_options WHERE opt_key='cache'")
        .execute(&mut *tx)
        .await?;
    sqlx::query("INSERT INTO cms_options(opt_key,payload) VALUES('cache',?)")
        .bind(if enabled { &b"1"[..] } else { &b"0"[..] })
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    cache_status(State(s)).await
}

fn version_key(kind: &str, id: &str) -> String {
    hash(&format!("{kind}:{id}"))
}
pub async fn remove_draft(conn: &mut AnyConnection, kind: &str, id: &str) -> Result<()> {
    // Replacing, discarding or deleting a revision advances the same lock.
    edit_version::advance(conn, kind, id).await?;
    sqlx::query("DELETE FROM cms_drafts WHERE item_key=?")
        .bind(version_key(kind, id))
        .execute(conn)
        .await?;
    Ok(())
}
/// A metadata patch is not permission to destroy a separate working copy.
pub async fn finish_edit(
    conn: &mut AnyConnection,
    kind: &str,
    id: &str,
    patch: &Value,
) -> Result<()> {
    match patch.get("discardRevision") {
        Some(Value::Bool(true)) => remove_draft(conn, kind, id).await,
        Some(Value::Bool(false)) | None => edit_version::advance(conn, kind, id).await,
        _ => Err(Error::bad("discardRevision 必须为布尔值")),
    }
}

async fn original(conn: &mut AnyConnection, kind: &str, id: &str) -> Result<Value> {
    let item = match kind {
        "page" => pages::get(conn, id, false).await?,
        "article" => db::find(conn, id).await?,
        _ => return Err(Error::missing()),
    };
    if field(&item, "id") != id {
        return Err(Error::missing());
    }
    Ok(item)
}
async fn draft(
    State(s): State<App>,
    Path((kind, id)): Path<(String, String)>,
) -> Result<Json<Value>> {
    let mut tx = s.pool.begin().await?;
    let snapshot = edit_version::load(&mut tx, &kind, &id).await?;
    Ok(Json(snapshot.draft_response()))
}
async fn save_draft(
    State(s): State<App>,
    Path((kind, id)): Path<(String, String)>,
    Json(mut data): Json<Value>,
) -> Result<Json<Value>> {
    let mut tx = s.pool.begin().await?;
    db::lock(&mut tx).await?;
    let base = edit_version::verify(&mut tx, &kind, &id, field(&data, "editVersion")).await?;
    if !data["content"].is_string() {
        return Err(Error::bad("修订草稿需要 Markdown 正文"));
    }
    if let Some(changes) = data.as_object_mut() {
        changes.remove("editVersion");
        changes.remove("revision");
    }
    media_references::canonicalize_patch(&mut tx, &mut data, s.base_url.as_deref()).await?;
    let draft = json!({"savedAt":Utc::now().to_rfc3339(),"base":base,"changes":data});
    remove_draft(&mut tx, &kind, &id).await?;
    sqlx::query("INSERT INTO cms_drafts(item_key,payload) VALUES(?,?)")
        .bind(version_key(&kind, &id))
        .bind(serde_json::to_vec(&draft)?)
        .execute(&mut *tx)
        .await?;
    let snapshot = edit_version::load(&mut tx, &kind, &id).await?;
    tx.commit().await?;
    Ok(Json(snapshot.draft_response()))
}
async fn discard_draft(
    State(s): State<App>,
    Path((kind, id)): Path<(String, String)>,
    Query(query): Query<edit_version::VersionQuery>,
) -> Result<Json<Value>> {
    let mut tx = s.pool.begin().await?;
    db::lock(&mut tx).await?;
    edit_version::verify(&mut tx, &kind, &id, &query.edit_version).await?;
    remove_draft(&mut tx, &kind, &id).await?;
    let snapshot = edit_version::load(&mut tx, &kind, &id).await?;
    tx.commit().await?;
    Ok(Json(json!({"ok":true,"editVersion":snapshot.version})))
}

async fn library(State(s): State<App>) -> Result<Json<Value>> {
    let mut tx = s.pool.begin().await?;
    let rows=sqlx::query("SELECT source_path,file_size,
        EXISTS(SELECT 1 FROM cms_media WHERE asset_key=cms_files.path_hash AND visible_ms<=?),
        EXISTS(SELECT 1 FROM cms_media_s3 WHERE path_hash=cms_files.path_hash), display_name
        FROM cms_files JOIN cms_media_files ON cms_files.path_hash=cms_media_files.path_hash
        LEFT JOIN cms_media_names ON cms_media_names.path_hash=cms_files.path_hash ORDER BY source_path")
        .bind(Utc::now().timestamp_millis()).fetch_all(&mut *tx).await?;
    let mut out = Vec::new();
    for row in rows {
        let name = String::from_utf8(row.try_get(0)?).map_err(|_| Error::bad("文件名编码错误"))?;
        if let Some(public) = name.strip_prefix("public/")
            && let Some(mime) = crate::media::media_type(public)
        {
            let storage = if row.try_get::<i64, _>(3)? == 0 {
                "local"
            } else {
                "s3"
            };
            let mut item = json!({"url":format!("/{public}"),"image":mime.starts_with("image/"),
                "size":row.try_get::<i64,_>(1)?,"public":row.try_get::<i64,_>(2)?!=0,"storage":storage});
            if let Some(bytes) = row.try_get::<Option<Vec<u8>>, _>(4)? {
                item["name"] =
                    json!(String::from_utf8(bytes).map_err(|_| Error::bad("文件名编码错误"))?);
            }
            out.push(item);
        }
    }
    Ok(Json(Value::Array(out)))
}
#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct RemoveMedia {
    path: String,
    expected_name: Option<String>,
}

async fn remove_media(
    State(s): State<App>,
    Query(item): Query<RemoveMedia>,
) -> Result<Json<Value>> {
    let path = format!("public/{}", item.path.trim_start_matches('/'));
    if !portable(&path) || crate::media::media_type(&path).is_none() {
        return Err(Error::bad("无效媒体路径"));
    }
    let mut tx = s.pool.begin().await?;
    db::lock(&mut tx).await?;
    if let Some(expected) = item.expected_name {
        media_names::check_current(&mut tx, &path, &expected).await?;
    }
    let file = s
        .media
        .lookup(&mut tx, &path)
        .await?
        .ok_or_else(Error::missing)?;
    let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM cms_media WHERE asset_key=?")
        .bind(hash(&path))
        .fetch_one(&mut *tx)
        .await?;
    if count > 0 {
        return Err(Error::conflict("文件仍被站点或内容引用，请先移除引用"));
    }
    let mut refs: Vec<Vec<u8>> = sqlx::query_scalar("SELECT payload FROM cms_drafts")
        .fetch_all(&mut *tx)
        .await?;
    let doc = db::config(&mut tx, DOC).await?;
    let base = publication::media_base(&db::config(&mut tx, SETTINGS).await?);
    let aliases: Vec<Vec<u8>> =
        sqlx::query_scalar("SELECT alias_path FROM cms_media_aliases WHERE target_hash=?")
            .bind(hash(&path))
            .fetch_all(&mut *tx)
            .await?;
    let references = |assets: std::collections::HashSet<String>| {
        assets.contains(&path)
            || aliases
                .iter()
                .any(|old| std::str::from_utf8(old).is_ok_and(|v| assets.contains(v)))
    };
    let mut listed = std::collections::HashSet::new();
    for m in articles(&doc)?.iter().chain(pages::items(&doc)?) {
        listed.insert(article_path(field(m, "contentPath"))?);
        if is_draft(m) {
            let content = db::file(&mut tx, &article_path(field(m, "contentPath"))?)
                .await?
                .unwrap_or_default();
            if references(publication::article_images(
                m,
                &String::from_utf8_lossy(&content),
                base.as_ref(),
            )) {
                return Err(Error::conflict("草稿仍在使用这个文件"));
            }
        }
    }
    let files: Vec<Vec<u8>> = sqlx::query_scalar("SELECT source_path FROM cms_files")
        .fetch_all(&mut *tx)
        .await?;
    for bytes in files {
        let Ok(name) = std::str::from_utf8(&bytes) else {
            continue;
        };
        if !name.starts_with("content/")
            || listed.contains(name)
            || name == ABOUT
            || CONFIGS.contains(&name)
        {
            continue;
        }
        if let Some(raw) = db::file(&mut tx, name).await?
            && references(publication::article_images(
                &Value::Null,
                &String::from_utf8_lossy(&raw),
                base.as_ref(),
            ))
        {
            return Err(Error::conflict(format!(
                "未登记正文 {name} 仍在使用这个文件"
            )));
        }
    }
    for data in refs.drain(..) {
        let r: Value = serde_json::from_slice(&data)?;
        let changes = &r["changes"];
        // Older editors saved coverImage in revisions. Follow edit()'s
        // precedence, including an explicit clear of the canonical imageUrl.
        let cover = changes.get("imageUrl").unwrap_or(&changes["coverImage"]);
        if references(publication::article_images(
            &json!({"imageUrl":cover}),
            field(changes, "content"),
            base.as_ref(),
        )) {
            return Err(Error::conflict("修订草稿仍在使用这个文件"));
        }
    }
    let key = crate::media::cleanup::schedule(&mut tx, &path, &file).await?;
    tx.commit().await?;
    crate::media::cleanup::finish(&s, &key, true).await?;
    Ok(Json(json!({"ok":true})))
}

// Bind the counts and the displayed category definitions to the same read.
// A rename applies to a specific set of articles, not just the count shown.
async fn taxonomy_snapshot(
    conn: &mut AnyConnection,
    doc: &Value,
    settings: &Value,
) -> Result<Value> {
    let mut categories = std::collections::BTreeMap::<&str, usize>::new();
    let mut counts = std::collections::BTreeMap::<&str, usize>::new();
    let mut membership = Vec::new();
    for item in articles(doc)? {
        let id = field(item, "categoryId");
        membership.push((field(item, "id"), id, &item["tags"]));
        if !id.is_empty() {
            *categories.entry(id).or_default() += 1;
        }
        for tag in tags(item) {
            *counts.entry(tag).or_default() += 1;
        }
    }
    let definitions = &settings["categories"];
    let version = edit_version::form(conn, "taxonomy", &(definitions, membership)).await?;
    Ok(
        json!({"categories":categories,"tags":counts,"definitions":definitions,"editVersion":version}),
    )
}

async fn counts(State(s): State<App>) -> Result<Json<Value>> {
    let mut tx = s.pool.begin().await?;
    let doc = db::config(&mut tx, DOC).await?;
    let settings = db::config(&mut tx, SETTINGS).await?;
    Ok(Json(taxonomy_snapshot(&mut tx, &doc, &settings).await?))
}

// Update metadata and derived search/category indexes as one operation.
async fn taxonomy(State(s): State<App>, Json(data): Json<Value>) -> Result<Json<Value>> {
    let mut tx = s.pool.begin().await?;
    db::lock(&mut tx).await?;
    let mut doc = db::config(&mut tx, DOC).await?;
    let mut settings = db::config(&mut tx, SETTINGS).await?;
    let snapshot = taxonomy_snapshot(&mut tx, &doc, &settings).await?;
    edit_version::check_form(&data, field(&snapshot, "editVersion"))?;
    let kind = field(&data, "kind");
    let before = field(&data, "from").trim();
    let after = field(&data, "to").trim();
    let mut settings_changed = false;
    if kind == "category" {
        if let Some(categories) = data.get("categories") {
            settings["categories"] = categories.clone();
            settings_changed = true;
        }
        if !after.is_empty()
            && !settings["categories"]
                .as_array()
                .into_iter()
                .flatten()
                .any(|c| c["id"] == after)
        {
            return Err(Error::bad("目标分类不存在"));
        }
    } else if kind != "tag" || before.is_empty() {
        return Err(Error::bad("请选择要更新的分类或标签"));
    }
    // Moving articles out of a still existing category must leave its links intact.
    let removed = kind == "tag"
        || !settings["categories"]
            .as_array()
            .into_iter()
            .flatten()
            .any(|c| c["id"] == before);
    if removed && !before.is_empty() && before != after {
        settings_changed |= taxonomy_links::rewrite(&mut settings, kind, before, after);
    }
    if settings_changed {
        validate_settings(&settings)?;
        edit_version::save_config(&mut tx, SETTINGS, &settings).await?;
    }
    check_routing(articles(&doc)?)?;
    pages::validate(&doc)?;
    let entries = doc["articles"]
        .as_array_mut()
        .ok_or_else(|| Error::bad("文章清单无效"))?;
    let mut changed = 0;
    let base = publication::media_base(&settings);
    for (pos, meta) in entries.iter_mut().enumerate() {
        if before.is_empty() || before == after {
            continue;
        }
        if kind == "category" && field(meta, "categoryId") == before {
            if after.is_empty() {
                meta.as_object_mut().unwrap().remove("categoryId");
            } else {
                meta["categoryId"] = json!(after);
            }
        } else if kind == "tag" && tags(meta).contains(&before) {
            let mut names = tags(meta);
            if after.is_empty() || names.contains(&after) {
                names.retain(|t| *t != before);
            } else {
                for tag in &mut names {
                    if *tag == before {
                        *tag = after;
                    }
                }
            }
            meta["tags"] = json!(names);
        } else {
            continue;
        }
        validate_meta(meta)?;
        let body = db::file(&mut tx, &article_path(field(meta, "contentPath"))?)
            .await?
            .ok_or_else(Error::missing)?;
        db::remove_index(&mut tx, field(meta, "id")).await?;
        db::index(
            &mut tx,
            meta,
            &String::from_utf8_lossy(&body),
            pos,
            base.as_ref(),
        )
        .await?;
        edit_version::advance(&mut tx, "article", field(meta, "id")).await?;
        changed += 1;
    }
    if changed > 0 {
        check_routing(articles(&doc)?)?;
        pages::validate(&doc)?;
        db::save(&mut tx, DOC, &yaml(&doc)?).await?;
    }
    edit_version::advance(&mut tx, "form", "taxonomy").await?;
    let totals = taxonomy_snapshot(&mut tx, &doc, &settings).await?;
    let settings = edit_version::config_response(&mut tx, SETTINGS, settings).await?;
    tx.commit().await?;
    Ok(Json(
        json!({"changed":changed,"settings":settings,"totals":totals}),
    ))
}
