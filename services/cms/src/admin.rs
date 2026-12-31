use crate::{
    app::{App, Error, Result},
    db, package,
    site::*,
    workspace::edit_version,
};
use axum::{
    Json,
    body::Bytes,
    extract::{Path, Query, State},
    http::header::{CONTENT_DISPOSITION, CONTENT_TYPE},
    response::{IntoResponse, Response},
};
use serde::Deserialize;
use serde_json::{Value, json};
use uuid::Uuid;

pub async fn list(State(s): State<App>, Query(p): Query<List>) -> Result<Json<Value>> {
    let mut tx = s.pool.begin().await?;
    Ok(Json(db::list(&mut tx, &p, true).await?))
}

pub async fn detail(State(s): State<App>, Path(id): Path<String>) -> Result<Json<Value>> {
    let mut tx = s.pool.begin().await?;
    let meta = db::find(&mut tx, &id).await?;
    if field(&meta, "id") != id {
        return Err(Error::missing());
    }
    let path = article_path(field(&meta, "contentPath"))?;
    let content = String::from_utf8(db::file(&mut tx, &path).await?.ok_or_else(Error::missing)?)
        .map_err(|_| Error::bad("正文不是 UTF-8"))?;
    let mut item = summary(&meta, &content);
    item["content"] = json!(content);
    edit_version::attach(&mut tx, "article", &meta, &mut item).await?;
    decorate(&mut item, &db::config(&mut tx, SETTINGS).await?);
    Ok(Json(item))
}

async fn write(s: App, id: Option<String>, mut patch: Value) -> Result<Json<Value>> {
    let mut tx = s.pool.begin().await?;
    db::lock(&mut tx).await?;
    let create = id.is_none();
    let id = id.unwrap_or_else(|| {
        let supplied = field(&patch, "id");
        if supplied.is_empty() {
            Uuid::new_v4().simple().to_string()
        } else {
            supplied.to_owned()
        }
    });
    let current = if create {
        None
    } else {
        let value = db::manifest::position(&mut tx, &id).await?;
        edit_version::verify(&mut tx, "article", &id, field(&patch, "editVersion")).await?;
        Some(value)
    };
    crate::workspace::media_references::canonicalize_patch(
        &mut tx,
        &mut patch,
        s.base_url.as_deref(),
    )
    .await?;
    let meta = edit(current.as_ref().map(|(_, value)| value), &patch, &id)?;
    let path = article_path(field(&meta, "contentPath"))?;
    let previous_slug = current.as_ref().map(|(_, m)| field(m, "slug").to_owned());
    let pos = if let Some((pos, previous)) = &current
        && ["id", "slug", "contentPath"]
            .iter()
            .all(|key| previous[*key] == meta[*key])
    {
        // edit() validates the entire item. No global uniqueness constraints changed.
        db::manifest::put(&mut tx, *pos, &meta).await?;
        *pos
    } else {
        let mut doc = db::config(&mut tx, DOC).await?;
        let entries = doc["articles"]
            .as_array_mut()
            .ok_or_else(|| Error::bad("文章清单无效"))?;
        let pos = match current {
            Some((pos, previous)) => {
                if entries.get(pos) != Some(&previous) {
                    return Err(Error::conflict("文章索引不一致，请先重建索引"));
                }
                entries[pos] = meta.clone();
                pos
            }
            None => {
                if entries.iter().any(|m| field(m, "id") == id) {
                    return Err(Error::conflict("该文章 ID 已存在"));
                }
                if db::file(&mut tx, &path).await?.is_some() {
                    return Err(Error::conflict("正文路径已存在"));
                }
                entries.push(meta.clone());
                entries.len() - 1
            }
        };
        check_routing(entries)?;
        crate::pages::validate(&doc)?;
        db::save(&mut tx, DOC, &yaml(&doc)?).await?;
        pos
    };
    let body = match patch.get("content") {
        Some(Value::String(body)) => body.clone(),
        Some(_) => return Err(Error::bad("正文必须是 Markdown 字符串")),
        None if create => String::new(),
        None => String::from_utf8(db::file(&mut tx, &path).await?.ok_or_else(Error::missing)?)
            .map_err(|_| Error::bad("正文不是 UTF-8"))?,
    };
    if meta["draft"] != true && body.trim().is_empty() {
        return Err(Error::bad("发布前请填写正文"));
    }
    let mut settings = db::config(&mut tx, SETTINGS).await?;
    let slug = field(&meta, "slug");
    if let Some(old) = previous_slug.as_deref()
        && old != slug
        && relink_translations(&mut settings, &[(old, Some(slug))].into())?
    {
        edit_version::save_config(&mut tx, SETTINGS, &settings).await?;
    }
    let mut result = summary(&meta, &body);
    decorate(&mut result, &settings);
    if create || patch.get("content").is_some() {
        db::save(&mut tx, &path, body.as_bytes()).await?;
    }
    db::remove_index(&mut tx, &id).await?;
    db::index(
        &mut tx,
        &meta,
        &body,
        pos,
        crate::publication::media_base(&settings).as_ref(),
    )
    .await?;
    if let Some(rule) = patch.get("interaction") {
        crate::community::save_rules(&mut tx, "article", &id, rule).await?;
    }
    crate::workspace::finish_edit(&mut tx, "article", &id, &patch).await?;
    result["content"] = Value::String(body);
    edit_version::attach(&mut tx, "article", &meta, &mut result).await?;
    tx.commit().await?;
    crate::plugins::notify();
    Ok(Json(result))
}

pub async fn create(State(s): State<App>, Json(patch): Json<Value>) -> Result<Json<Value>> {
    write(s, None, patch).await
}
pub async fn update(
    State(s): State<App>,
    Path(id): Path<String>,
    Json(patch): Json<Value>,
) -> Result<Json<Value>> {
    write(s, Some(id), patch).await
}
pub async fn delete(
    State(s): State<App>,
    Path(id): Path<String>,
    Query(query): Query<edit_version::VersionQuery>,
) -> Result<Json<Value>> {
    let mut tx = s.pool.begin().await?;
    db::lock(&mut tx).await?;
    edit_version::verify(&mut tx, "article", &id, &query.edit_version).await?;
    let mut doc = db::config(&mut tx, DOC).await?;
    let entries = doc["articles"]
        .as_array_mut()
        .ok_or_else(|| Error::bad("文章清单无效"))?;
    let i = entries
        .iter()
        .position(|item| field(item, "id") == id)
        .ok_or_else(Error::missing)?;
    let removed = entries.remove(i);
    let path = article_path(field(&removed, "contentPath"))?;
    let mut settings = db::config(&mut tx, SETTINGS).await?;
    if relink_translations(&mut settings, &[(field(&removed, "slug"), None)].into())? {
        edit_version::save_config(&mut tx, SETTINGS, &settings).await?;
    }
    db::remove_index(&mut tx, &id).await?;
    sqlx::query("UPDATE cms_articles SET pos=pos-1 WHERE pos>?")
        .bind(i as i64)
        .execute(&mut *tx)
        .await?;
    db::remove_file(&mut tx, &path).await?;
    crate::workspace::remove_draft(&mut tx, "article", &id).await?;
    crate::community::forget(&mut tx, "article", &id).await?;
    db::save(&mut tx, DOC, &yaml(&doc)?).await?;
    tx.commit().await?;
    crate::plugins::notify();
    Ok(Json(json!({"ok":true})))
}

pub async fn settings(State(s): State<App>) -> Result<Json<Value>> {
    config(s, SETTINGS).await
}
pub async fn friends(State(s): State<App>) -> Result<Json<Value>> {
    config(s, FRIENDS).await
}

async fn config(s: App, k: &str) -> Result<Json<Value>> {
    let mut tx = s.pool.begin().await?;
    let bytes = db::file(&mut tx, k).await?.ok_or_else(Error::missing)?;
    let raw =
        serde_yaml_ng::from_slice(&bytes).map_err(|_| Error::bad(format!("{k} 格式不正确")))?;
    Ok(Json(edit_version::config_response(&mut tx, k, raw).await?))
}

fn merge(target: &mut Value, patch: Value) {
    if let (Some(a), Some(b)) = (target.as_object_mut(), patch.as_object()) {
        for (k, v) in b {
            merge(a.entry(k.clone()).or_insert(Value::Null), v.clone());
        }
    } else {
        *target = patch;
    }
}

// Only these optional appearance overrides use null as an explicit reset.
// Other fields keep the existing PATCH semantics and type checks.
fn clear_appearance_overrides(settings: &mut Value) {
    fn omit_null(object: &mut Value, keys: &[&str]) {
        if let Some(items) = object.as_object_mut() {
            items.retain(|key, value| !value.is_null() || !keys.contains(&key.as_str()));
        }
    }
    omit_null(settings, &["branding"]);
    if let Some(brand) = settings.get_mut("branding") {
        omit_null(brand, &["logoUrl", "faviconUrl"]);
    }
    if let Some(theme) = settings.get_mut("theme") {
        omit_null(
            theme,
            &[
                "primaryColor",
                "season",
                "seasons",
                "layout",
                "readingWidth",
                "cardRadius",
                "cardGap",
            ],
        );
        if let Some(seasons) = theme.get_mut("seasons") {
            omit_null(seasons, &SEASONS);
            for season in SEASONS {
                if let Some(item) = seasons.get_mut(season) {
                    omit_null(item, &["primaryColor", "heroImageUrl"]);
                }
            }
        }
    }
}

async fn update_config(s: App, k: &str, mut patch: Value) -> Result<Json<Value>> {
    if !patch.is_object() {
        return Err(Error::bad("设置必须是对象"));
    }
    let mut tx = s.pool.begin().await?;
    db::lock(&mut tx).await?;
    let mut current = db::config(&mut tx, k).await?;
    edit_version::check_form(&patch, &edit_version::form(&mut tx, k, &current).await?)?;
    if let Some(fields) = patch.as_object_mut() {
        fields.remove("editVersion");
        // Some clients PUT the full settings response. The repair notice
        // belongs to the editor and must never be merged into the site.
        if k == SETTINGS
            && let Some(services) = fields
                .get_mut("readerServices")
                .and_then(Value::as_object_mut)
        {
            services.remove("umamiRepair");
        }
    }
    if k == SETTINGS
        && let Some(site) = patch["seo"].get("siteUrl")
        && site != &current["seo"]["siteUrl"]
        && (field(&current["seo"], "siteUrl").is_empty()
            || validate_site_root(field(&current["seo"], "siteUrl")).is_ok())
    {
        validate_site_root(site.as_str().unwrap_or(""))?;
    }
    crate::workspace::media_references::canonicalize_patch(
        &mut tx,
        &mut patch,
        s.base_url.as_deref(),
    )
    .await?;
    let prior_base = crate::publication::media_base(&current);
    merge(&mut current, patch);
    if k == SETTINGS {
        clear_appearance_overrides(&mut current);
        validate_settings(&current)?;
    } else {
        validate_friends(&current)?;
    }
    edit_version::save_config(&mut tx, k, &current).await?;
    if k == SETTINGS && prior_base != crate::publication::media_base(&current) {
        // Published absolute references can become local or external when the
        // site address changes. Switch visibility in the same transaction.
        let files = db::all_files(&mut tx).await?;
        package::rebuild(&mut tx, &files, &document(&files, DOC)?).await?;
    }
    let response = edit_version::config_response(&mut tx, k, current).await?;
    tx.commit().await?;
    Ok(Json(response))
}
pub async fn put_settings(State(s): State<App>, Json(patch): Json<Value>) -> Result<Json<Value>> {
    update_config(s, SETTINGS, patch).await
}
pub async fn put_friends(State(s): State<App>, Json(patch): Json<Value>) -> Result<Json<Value>> {
    update_config(s, FRIENDS, patch).await
}

#[derive(Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct ImportQuery {
    dry_run: bool,
    review: bool,
    scopes: Option<String>,
}

pub async fn import(
    State(s): State<App>,
    Query(opts): Query<ImportQuery>,
    data: Bytes,
) -> Result<Json<package::Report>> {
    if opts.scopes.is_some() && (opts.review || !opts.dry_run) {
        return Err(Error::bad("首次预检可指定范围，确认时请连同快照一起提交"));
    }
    let (decisions, files, skipped) = tokio::task::spawn_blocking(move || {
        package::split(&data, opts.review, opts.scopes.as_deref())
    })
    .await
    .map_err(|_| Error::bad("无法读取压缩文件"))??;
    let mut report =
        package::reviewed_import(&s.pool, &s.media, files, opts.dry_run, false, decisions).await?;
    if !skipped.is_empty() {
        report.warnings.push(format!(
            "已忽略范围外的 {} 个文件。详见未导入文件列表。",
            skipped.len()
        ));
    }
    report.ignored_files = skipped;
    if !opts.dry_run {
        crate::plugins::notify();
    }
    Ok(Json(report))
}

#[derive(Deserialize, Default)]
#[serde(default)]
pub struct ExportQuery {
    project: bool,
    report: bool,
    snapshot: Option<String>,
}
pub async fn export(State(s): State<App>, Query(opts): Query<ExportQuery>) -> Result<Response> {
    let (zip, report) =
        package::export(&s.pool, &s.media, opts.project, opts.report, opts.snapshot).await?;
    if opts.report {
        return Ok(Json(report).into_response());
    }
    let name = if opts.project {
        "attachment; filename=quillstack-project.zip"
    } else {
        "attachment; filename=quillstack-content.zip"
    };
    Ok((
        [
            (CONTENT_TYPE, "application/zip"),
            (CONTENT_DISPOSITION, name),
        ],
        zip,
    )
        .into_response())
}

pub async fn reindex(State(s): State<App>) -> Result<Json<Value>> {
    let count = package::reindex(&s.pool).await?;
    Ok(Json(json!({"ok":true,"articles":count})))
}

#[derive(Deserialize)]
pub struct MediaQuery {
    pub path: String,
}
pub async fn media(State(s): State<App>, Query(opts): Query<MediaQuery>) -> Result<Response> {
    crate::public::image(&s, opts.path.trim_start_matches('/'), true).await
}
