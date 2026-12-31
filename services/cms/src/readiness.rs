//! Read-only readiness. Never include article metadata, credentials or local paths.
use crate::{
    app::{App, Error, Result, Service},
    db, pages,
    site::{
        DOC, FRIENDS, SETTINGS, article_path, articles, check_routing, date_ms, field, hash,
        is_draft, normal, validate_friends, validate_settings, validate_site_root,
    },
};
use axum::{
    Json,
    extract::State,
    http::{StatusCode, header::CACHE_CONTROL},
    response::{IntoResponse, Response},
};
use serde_json::{Value, json};
use sqlx::{AnyConnection, Row};
use std::{
    collections::{HashMap, HashSet},
    path::Path,
    sync::{Arc, Weak},
    time::{Duration, Instant},
};

fn check_template(path: &Path) -> bool {
    let Ok(file) = std::fs::File::open(path) else {
        return false;
    };
    let Ok(mut zip) = zip::ZipArchive::new(file) else {
        return false;
    };
    [
        "package.json",
        "package-lock.json",
        "scripts/build.mjs",
        "src/app/layout.tsx",
    ]
    .iter()
    .all(|name| {
        zip.by_name(name)
            .is_ok_and(|entry| entry.is_file() && entry.size() > 0)
    })
}

pub(crate) async fn indexes(conn: &mut AnyConnection, doc: &Value) -> Result<bool> {
    let articles = articles(doc)?;
    let pages = pages::items(doc)?;
    let files: HashSet<String> = sqlx::query_scalar("SELECT path_hash FROM cms_files")
        .fetch_all(&mut *conn)
        .await?
        .into_iter()
        .collect();
    for item in articles.iter().chain(pages) {
        if !files.contains(&hash(&article_path(field(item, "contentPath"))?)) {
            return Ok(false);
        }
    }
    let rows = sqlx::query("SELECT a.meta,a.item_key,a.pos,a.is_draft,a.pub_ms FROM cms_articles a
        LEFT JOIN cms_ranking r ON r.rank_key=a.item_key LEFT JOIN cms_search_text s ON s.doc_key=a.item_key
        LEFT JOIN cms_list_meta l ON l.item_key=a.item_key
        WHERE r.rank_key IS NOT NULL AND s.doc_key IS NOT NULL AND l.item_key IS NOT NULL ORDER BY a.pos")
        .fetch_all(&mut *conn).await?;
    let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM cms_articles")
        .fetch_one(&mut *conn)
        .await?;
    if count != articles.len() as i64 || rows.len() != articles.len() {
        return Ok(false);
    }
    let mut routes = HashMap::new();
    for (i, (row, item)) in rows.iter().zip(articles).enumerate() {
        let id = field(item, "id");
        let key = hash(id);
        if row.try_get::<String, _>("item_key")? != key
            || row.try_get::<i64, _>("pos")? != i as i64
            || row.try_get::<i64, _>("is_draft")? != i64::from(is_draft(item))
            || row.try_get::<i64, _>("pub_ms")? != date_ms(field(item, "publishedAt"))?
            || serde_json::from_slice::<Value>(&row.try_get::<Vec<u8>, _>("meta")?)
                .as_ref()
                .ok()
                != Some(item)
        {
            return Ok(false);
        }
        for alias in [id, field(item, "slug")] {
            routes.insert(hash(&normal(alias)), key.clone());
        }
    }
    let actual: Vec<(String, String)> = sqlx::query_as("SELECT route_key,item_key FROM cms_routes")
        .fetch_all(&mut *conn)
        .await?;
    if actual.len() != routes.len()
        || actual
            .iter()
            .any(|(route, key)| routes.get(route) != Some(key))
    {
        return Ok(false);
    }
    let expected: HashMap<_, _> = pages
        .iter()
        .map(|item| (hash(field(item, "id")), item))
        .collect();
    let rows = sqlx::query("SELECT item_key,slug_key,meta,visible_ms FROM cms_pages")
        .fetch_all(conn)
        .await?;
    if rows.len() != expected.len() {
        return Ok(false);
    }
    for row in rows {
        let Some(&item) = expected.get(&row.try_get::<String, _>("item_key")?) else {
            return Ok(false);
        };
        let visible_at = if is_draft(item) {
            i64::MAX
        } else {
            date_ms(field(item, "publishedAt"))?
        };
        if row.try_get::<String, _>("slug_key")? != hash(&normal(field(item, "slug")))
            || row.try_get::<i64, _>("visible_ms")? != visible_at
            || serde_json::from_slice::<Value>(&row.try_get::<Vec<u8>, _>("meta")?)
                .as_ref()
                .ok()
                != Some(item)
        {
            return Ok(false);
        }
    }
    Ok(true)
}

async fn inspect(app: &App, conn: &mut AnyConnection) -> Result<Value> {
    let settings = db::config(conn, SETTINGS).await.ok();
    let address = app
        .base_url
        .as_deref()
        .or_else(|| settings.as_ref().map(|s| field(&s["seo"], "siteUrl")))
        .is_some_and(|value| validate_site_root(value).is_ok());
    let config = settings.is_some_and(|s| validate_settings(&s).is_ok())
        && db::config(conn, FRIENDS)
            .await
            .is_ok_and(|v| validate_friends(&v).is_ok());
    let doc = db::config(conn, DOC).await.ok();
    let manifest = doc.as_ref().is_some_and(|d| {
        articles(d).and_then(|items| check_routing(items)).is_ok() && pages::validate(d).is_ok()
    });
    let index = match doc {
        Some(value) if manifest => indexes(conn, &value).await?,
        _ => false,
    };
    let template = match std::env::var_os("CMS_TEMPLATE_FILE").filter(|v| !v.is_empty()) {
        None => None,
        Some(path) => Some(
            tokio::task::spawn_blocking(move || check_template(Path::new(&path)))
                .await
                .map_err(|_| Error::bad("无法检查模板"))?,
        ),
    };
    Ok(
        json!({"ok":address && config && manifest && index && template != Some(false),
        "database":true,"address":address,"settings":config,"manifest":manifest,"index":index,"template":template}),
    )
}

// Coalesce concurrent probes. Every committed site write changes the revision.
struct Snapshot {
    app: Weak<Service>,
    revision: String,
    checked: Instant,
    result: Value,
}

async fn readiness(app: &App) -> Result<Value> {
    static CACHE: tokio::sync::Mutex<Option<Snapshot>> = tokio::sync::Mutex::const_new(None);
    let mut snapshot = CACHE.lock().await;
    let mut tx = app.pool.begin().await?;
    let revision = db::revision(&mut tx).await?;
    if let Some(old) = snapshot.as_ref()
        && old.revision == revision
        && old.app.ptr_eq(&Arc::downgrade(app))
        && old.checked.elapsed() < Duration::from_secs(5)
    {
        return Ok(old.result.clone());
    }
    let result = inspect(app, &mut tx).await?;
    *snapshot = Some(Snapshot {
        app: Arc::downgrade(app),
        revision,
        checked: Instant::now(),
        result: result.clone(),
    });
    Ok(result)
}

pub async fn ready(State(app): State<App>) -> Response {
    let checks = readiness(&app)
        .await
        .unwrap_or_else(|_| json!({"ok":false,"database":false}));
    let status = if checks["ok"] == true {
        StatusCode::OK
    } else {
        StatusCode::SERVICE_UNAVAILABLE
    };
    (status, [(CACHE_CONTROL, "no-store")], Json(checks)).into_response()
}
