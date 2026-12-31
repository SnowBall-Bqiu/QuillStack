use crate::{
    app::{App, Error, Result},
    db,
    site::*,
};
use axum::{
    Json,
    extract::{Path, Query, State},
    http::{HeaderMap, HeaderValue, StatusCode, Uri, header::*},
    response::{Html, IntoResponse, Response},
};
#[path = "reader_locale.rs"]
mod reader_locale;
use chrono::Utc;
use percent_encoding::{AsciiSet, NON_ALPHANUMERIC, percent_decode_str, utf8_percent_encode};
use reader_locale::{Identity, effective_modified};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::BTreeMap;

pub async fn health(State(s): State<App>) -> Result<Json<Value>> {
    let mut conn = s.pool.acquire().await?;
    db::revision(&mut conn).await?;
    let ready = db::file(&mut conn, SETTINGS).await?.is_some();
    Ok(Json(json!({"ok":true,"initialized":ready})))
}

pub async fn settings(State(s): State<App>) -> Result<impl IntoResponse> {
    let (snapshot, config) = settings_at(&s, Utc::now().timestamp_millis()).await?;
    Ok(([("x-quillstack-snapshot", snapshot)], Json(config)))
}

async fn settings_at(s: &App, now: i64) -> Result<(String, Value)> {
    let mut tx = s.pool.begin().await?;
    let mut config = s.settings(&mut tx).await?;
    if config["i18n"]["posts"]
        .as_array()
        .is_some_and(|v| !v.is_empty())
    {
        let doc = db::config(&mut tx, DOC).await?;
        crate::publication::filter_translations(&mut config, &doc, now)?;
    }
    let tags = db::tag_counts(&mut tx, now).await?;
    let aliases = tag_aliases(tags.iter().map(|t| field(t, "name")));
    if !aliases.is_empty() {
        config["tagAliases"] = json!(aliases);
    }
    let (articles, counts) = db::category_counts(&mut tx, now).await?;
    reader_categories(&mut config, counts.keys().map(String::as_str));
    // Scheduled articles and pages become visible without a DB write. Within
    // the same revision both sets can only grow as their publish times pass.
    let pages: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM cms_pages WHERE visible_ms<=?")
        .bind(now)
        .fetch_one(&mut *tx)
        .await?;
    let revision = db::revision(&mut tx).await?;
    let snapshot = hash(&format!("public-snapshot:{revision}:{articles}:{pages}"));
    Ok((snapshot, config))
}
pub async fn about(State(s): State<App>) -> Result<Json<Value>> {
    let mut conn = s.pool.acquire().await?;
    let content = String::from_utf8(db::file(&mut conn, ABOUT).await?.unwrap_or_default())
        .map_err(|_| Error::bad("content/about.md 需要使用 UTF-8 编码"))?;
    Ok(Json(json!({"content":content})))
}
pub async fn friends(State(s): State<App>) -> Result<Json<Value>> {
    let mut conn = s.pool.acquire().await?;
    Ok(Json(crate::publication::friends(
        &db::config(&mut conn, FRIENDS).await?,
    )))
}

pub async fn archives(State(s): State<App>, uri: Uri) -> Result<Json<Value>> {
    let mut conn = s.pool.acquire().await?;
    let for_export = url::form_urlencoded::parse(uri.query().unwrap_or_default().as_bytes())
        .any(|(key, value)| key == "selection" && value == "1");
    Ok(Json(Value::Array(
        db::archive_rows(&mut conn, Utc::now().timestamp_millis(), for_export).await?,
    )))
}
pub async fn search_index(State(s): State<App>, Query(p): Query<List>) -> Result<Json<Value>> {
    let mut tx = s.pool.begin().await?;
    Ok(Json(db::search_index(&mut tx, p.page).await?))
}

pub async fn list(State(s): State<App>, Query(p): Query<List>) -> Result<Json<Value>> {
    let mut tx = s.pool.begin().await?;
    Ok(Json(db::list(&mut tx, &p, false).await?))
}
pub async fn tags(State(s): State<App>) -> Result<Json<Value>> {
    let mut conn = s.pool.acquire().await?;
    Ok(Json(Value::Array(
        db::tag_counts(&mut conn, Utc::now().timestamp_millis()).await?,
    )))
}

// Both overview pages need counts from the same set of published posts.
// Uncategorised posts only contribute to the total and their tags.
pub async fn taxonomy(State(s): State<App>) -> Result<Json<Value>> {
    let mut tx = s.pool.begin().await?;
    let now = Utc::now().timestamp_millis();
    let (total, categories) = db::category_counts(&mut tx, now).await?;
    let tags = db::tag_counts(&mut tx, now).await?;
    Ok(Json(
        json!({"total":total,"categories":categories,"tags":tags}),
    ))
}

#[derive(Deserialize)]
pub struct Resolve {
    pub prefix: String,
    pub key: String,
    #[serde(rename = "selectionKey")]
    pub selection_key: Option<String>,
}

pub async fn resolve(State(s): State<App>, Query(p): Query<Resolve>) -> Result<Json<Value>> {
    let now = Utc::now().timestamp_millis();
    let mut tx = s.pool.begin().await?;
    let settings = s.settings(&mut tx).await?;
    let meta = resolve_meta(&mut tx, &settings, &p.prefix, &p.key, now).await?;
    if p.selection_key
        .is_some_and(|key| key != hash(field(&meta, "id")))
    {
        return Err(Error::missing());
    }
    let bytes = s
        .read_file(&mut tx, &article_path(field(&meta, "contentPath"))?)
        .await?;
    let body = std::str::from_utf8(&bytes).map_err(|_| Error::bad("正文编码错误"))?;
    let mut article = summary(&meta, body);
    decorate(&mut article, &settings);
    article["content"] = json!(body);
    db::reading_links(&mut tx, &mut article, now).await?;
    Ok(Json(article))
}

async fn resolve_meta(
    tx: &mut sqlx::AnyConnection,
    settings: &Value,
    prefix: &str,
    key: &str,
    now: i64,
) -> Result<Value> {
    let meta = db::find(tx, key).await?;
    if !visible(&meta, now) || !resolves(&meta, settings, prefix, key) {
        return Err(Error::missing());
    }
    Ok(meta)
}

pub async fn asset(State(s): State<App>, uri: Uri, headers: HeaderMap) -> Result<Response> {
    let path = percent_decode_str(uri.path().trim_start_matches('/'))
        .decode_utf8()
        .map_err(|_| Error::missing())?;
    let mut tx = s.pool.begin().await?;
    match media_response(&s, &mut tx, &path, false, &headers).await {
        Err(err) if err.0 == axum::http::StatusCode::NOT_FOUND => {
            // Never disclose a new name through an old link after unpublishing.
            let target: Option<Vec<u8>> = sqlx::query_scalar(
                "SELECT f.source_path FROM cms_media_aliases a
                 JOIN cms_files f ON f.path_hash=a.target_hash
                 JOIN cms_media m ON m.asset_key=a.target_hash
                 WHERE a.alias_hash=? AND m.visible_ms<=? LIMIT 1",
            )
            .bind(hash(&format!("public/{path}")))
            .bind(Utc::now().timestamp_millis())
            .fetch_optional(&mut *tx)
            .await?;
            let Some(target) = target else {
                return Err(err);
            };
            let raw = std::str::from_utf8(&target)
                .ok()
                .and_then(|s| s.strip_prefix("public/"))
                .filter(|p| portable(p))
                .ok_or_else(Error::missing)?;
            let url = alias_location(raw, uri.query(), configured_api()?.as_deref());
            Ok(redirect_image(&url))
        }
        result => result,
    }
}

// A reverse proxy strips its mount point before forwarding this request.
// Restore only the configured path. Never forward a query to a different host
// or expose an internal API origin in the Location header.
pub(crate) fn alias_location(raw: &str, query: Option<&str>, api: Option<&str>) -> String {
    let base = api.and_then(|url| url.trim().parse::<Uri>().ok());
    let prefix = base.as_ref().map_or("", |uri| uri.path().trim_matches('/'));
    let mut target = String::new();
    if !prefix.is_empty() {
        target.push('/');
        target.push_str(prefix);
    }
    target.push_str(&media_url(raw));
    if let Some(query) = query {
        target.push('?');
        target.push_str(query);
    }
    target
}

pub async fn image(s: &App, path: &str, owner: bool) -> Result<Response> {
    let mut tx = s.pool.begin().await?;
    media_response(s, &mut tx, path, owner, &HeaderMap::new()).await
}

fn redirect_image(url: &str) -> Response {
    (
        axum::http::StatusCode::TEMPORARY_REDIRECT,
        [
            (LOCATION, url),
            (CACHE_CONTROL, "no-store"),
            (REFERRER_POLICY, "no-referrer"),
        ],
    )
        .into_response()
}

// A media element normally requests one contiguous region. Bound both
// endpoints before slicing, including suffix and open-ended requests.
fn byte_range(header: &str, length: usize) -> Option<std::ops::Range<usize>> {
    let (start, end) = header.strip_prefix("bytes=")?.trim().split_once('-')?;
    if length == 0 || !start.bytes().chain(end.bytes()).all(|b| b.is_ascii_digit()) {
        return None;
    }
    if start.is_empty() {
        let last = end.parse::<usize>().ok()?;
        return (last > 0).then(|| length.saturating_sub(last)..length);
    }
    let start = start.parse::<usize>().ok()?;
    let end = if end.is_empty() {
        length
    } else {
        end.parse::<usize>().ok()?.saturating_add(1).min(length)
    };
    (start < end).then_some(start..end)
}

async fn media_response(
    s: &App,
    tx: &mut sqlx::AnyConnection,
    path: &str,
    owner: bool,
    headers: &HeaderMap,
) -> Result<Response> {
    if !portable(path) {
        return Err(Error::missing());
    }
    let mime = crate::media::media_type(path).ok_or_else(Error::missing)?;
    let name = format!("public/{path}");
    // The visibility check applies even when we serve the original directly.
    // Keep the sandbox and download headers for SVG and file attachments.
    let attachment = !mime.starts_with("image/");
    if !owner
        && let Some(cdn) = crate::media::public_cdn_url(tx, &name).await?
        && !attachment
        && mime != "image/svg+xml"
    {
        return Ok(redirect_image(&cdn));
    }
    let bytes = s.read_file(tx, &name).await?;
    let playable = mime.starts_with("audio/") || mime.starts_with("video/");
    let mut status = StatusCode::OK;
    let mut region = None;
    let bytes = if playable
        && !headers.contains_key(IF_RANGE)
        && let Some(value) = headers.get(RANGE)
    {
        let length = bytes.len();
        let Some(range) = value.to_str().ok().and_then(|v| byte_range(v, length)) else {
            return Ok((
                StatusCode::RANGE_NOT_SATISFIABLE,
                [
                    (CONTENT_RANGE, format!("bytes */{length}")),
                    (ACCEPT_RANGES, "bytes".into()),
                ],
            )
                .into_response());
        };
        status = StatusCode::PARTIAL_CONTENT;
        region = Some(format!("bytes {}-{}/{length}", range.start, range.end - 1));
        bytes.slice(range)
    } else {
        bytes
    };
    let mut response = (
        status,
        [
            (CONTENT_TYPE, HeaderValue::from_static(mime)),
            (
                CONTENT_SECURITY_POLICY,
                HeaderValue::from_static("sandbox; default-src 'none'; style-src 'unsafe-inline'"),
            ),
        ],
        bytes,
    )
        .into_response();
    if playable {
        response
            .headers_mut()
            .insert(ACCEPT_RANGES, HeaderValue::from_static("bytes"));
        if let Some(range) = region {
            response.headers_mut().insert(
                CONTENT_RANGE,
                HeaderValue::from_str(&range).expect("numeric range"),
            );
        }
    }
    let playback = playable
        && (headers.contains_key(RANGE)
            || matches!(
                headers.get("sec-fetch-dest").and_then(|v| v.to_str().ok()),
                Some("audio" | "video")
            ));
    if attachment && !playback {
        response
            .headers_mut()
            .insert(CONTENT_DISPOSITION, HeaderValue::from_static("attachment"));
    }
    Ok(response)
}

const SEGMENT: &AsciiSet = &NON_ALPHANUMERIC
    .remove(b'-')
    .remove(b'_')
    .remove(b'.')
    .remove(b'~');
pub(crate) fn segment(v: &str) -> String {
    utf8_percent_encode(v, SEGMENT).to_string()
}
pub(crate) fn media_url(path: &str) -> String {
    format!(
        "/{}",
        path.split('/').map(segment).collect::<Vec<_>>().join("/")
    )
}
fn escape(value: &str) -> String {
    value
        .replace(
            |c: char| {
                (c < ' ' && !matches!(c, '\t' | '\r' | '\n'))
                    || matches!(c, '\u{fffe}' | '\u{ffff}')
            },
            "",
        )
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&#39;")
}

pub(crate) fn base_address(raw: &str) -> Result<String> {
    let url = url::Url::parse(raw.trim())
        .map_err(|_| Error::bad("请配置站点或 API 的 HTTP(S) 公开地址"))?;
    if !matches!(url.scheme(), "https" | "http")
        || !url.has_host()
        || url.password().is_some()
        || !url.username().is_empty()
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err(Error::bad(
            "公开地址需要使用无凭据、查询参数和锚点的 HTTP(S) 网址",
        ));
    }
    Ok(url.as_str().trim_end_matches('/').to_owned())
}
fn root(settings: &Value) -> Result<String> {
    base_address(field(&settings["seo"], "siteUrl"))
}

fn api_setting(primary: Option<&str>, legacy: Option<&str>) -> Result<Option<String>> {
    // An explicit "/" selects the site origin, even with a legacy dev URL.
    let Some(raw) = [primary, legacy]
        .into_iter()
        .flatten()
        .map(str::trim)
        .find(|s| !s.is_empty())
        .filter(|s| *s != "/")
    else {
        return Ok(None);
    };
    let invalid = || {
        Error::bad(
            "CMS_PUBLIC_API_URL 或 CMS_API_URL 需为无凭据、查询和锚点的 HTTP(S) 地址或站内路径",
        )
    };
    if raw.contains('\\') || raw.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err(invalid());
    }
    if raw.starts_with('/') && !raw.starts_with("//") {
        let origin = "https://site.invalid";
        let absolute = base_address(&format!("{origin}{raw}")).map_err(|_| invalid())?;
        let path = absolute.strip_prefix(origin).ok_or_else(invalid)?;
        return Ok((!path.is_empty()).then(|| path.to_owned()));
    }
    let valid_scheme = raw.split_once("://").is_some_and(|(scheme, rest)| {
        (scheme.eq_ignore_ascii_case("https") || scheme.eq_ignore_ascii_case("http"))
            && !rest.starts_with('/')
    });
    if !valid_scheme {
        return Err(invalid());
    }
    base_address(raw).map(Some).map_err(|_| invalid())
}

pub(crate) fn configured_api() -> Result<Option<String>> {
    api_setting(
        std::env::var("CMS_PUBLIC_API_URL").ok().as_deref(),
        std::env::var("CMS_API_URL").ok().as_deref(),
    )
}

fn api_root(site: &str) -> Result<String> {
    // Do not infer public origins from the request's forwarding headers.
    match configured_api()? {
        Some(path) if path.starts_with('/') => Ok(format!("{site}{path}")),
        Some(url) => Ok(url),
        None => Ok(site.to_owned()),
    }
}

fn canonical(base: &str, meta: &Value) -> String {
    format!("{base}/posts/{}", segment(field(meta, "slug")))
}

async fn visible_article(tx: &mut sqlx::AnyConnection, id: &str) -> Result<Value> {
    let meta = db::find(tx, id).await?;
    if !visible(&meta, Utc::now().timestamp_millis()) || field(&meta, "id") != id {
        return Err(Error::missing());
    }
    Ok(meta)
}

pub async fn share(State(s): State<App>, Path(id): Path<String>) -> Result<Html<String>> {
    let mut tx = s.pool.begin().await?;
    let meta = visible_article(&mut tx, &id).await?;
    let settings = s.settings(&mut tx).await?;
    share_html(
        &settings,
        &meta,
        &format!("/posts/{}", segment(field(&meta, "slug"))),
        &format!("/share/images/articles/{}", segment(&id)),
    )
}

pub async fn share_image(State(s): State<App>, Path(id): Path<String>) -> Result<Response> {
    let mut tx = s.pool.begin().await?;
    let meta = visible_article(&mut tx, &id).await?;
    cover(&s, &mut tx, &meta).await
}

pub async fn site_image(State(s): State<App>) -> Result<Response> {
    let mut tx = s.pool.begin().await?;
    cover(&s, &mut tx, &Value::Null).await
}

pub async fn page_image(State(s): State<App>, Path(id): Path<String>) -> Result<Response> {
    let mut tx = s.pool.begin().await?;
    let meta = crate::pages::get(&mut tx, &id, false).await?;
    if !visible(&meta, Utc::now().timestamp_millis()) {
        return Err(Error::missing());
    }
    cover(&s, &mut tx, &meta).await
}

/// Resolve the current cover at request time. A shared media file can remain
/// public for other posts, while a withdrawn post's own preview returns 404.
pub(crate) async fn cover(s: &App, tx: &mut sqlx::AnyConnection, meta: &Value) -> Result<Response> {
    let settings = s.settings(tx).await?;
    for src in [
        field(meta, "imageUrl"),
        field(&settings["seo"], "fallbackOgImage"),
        field(&settings["header"], "heroImageUrl"),
        field(&settings["author"], "avatarUrl"),
    ] {
        if let Some(rel) = src.strip_prefix('/') {
            let clean = rel.split(['?', '#']).next().unwrap_or_default();
            let Ok(path) = percent_decode_str(clean).decode_utf8() else {
                continue;
            };
            if !crate::media::media_type(&path).is_some_and(|mime| mime.starts_with("image/")) {
                continue;
            }
            match media_response(s, tx, &path, false, &HeaderMap::new()).await {
                Ok(mut response) => {
                    response
                        .headers_mut()
                        .insert(CACHE_CONTROL, HeaderValue::from_static("no-store"));
                    return Ok(response);
                }
                Err(err) if err.0 == axum::http::StatusCode::NOT_FOUND => continue,
                Err(err) => return Err(err),
            }
        }
        if let Ok(url) = url::Url::parse(src)
            && matches!(url.scheme(), "https" | "http")
            && url.has_host()
            && url.username().is_empty()
            && url.password().is_none()
        {
            return Ok(redirect_image(url.as_str()));
        }
    }
    // A newly created blog can publish before it has a cover or any uploads.
    Ok((
        [(CONTENT_TYPE, "image/png"), (CACHE_CONTROL, "no-store")],
        &include_bytes!("default-card.png")[..],
    )
        .into_response())
}

pub fn share_html(
    settings: &Value,
    meta: &Value,
    path: &str,
    image_path: &str,
) -> Result<Html<String>> {
    let identity = Identity::new(
        settings,
        path.starts_with("/posts/").then(|| field(meta, "slug")),
    );
    let lang = identity.lang;
    let read = identity.text("阅读全文", "Read online");
    let head = document_head(settings, meta, path, image_path)?;
    let url = escape(&format!("{}{path}", root(settings)?));
    let title = escape(field(meta, "title"));
    let description = escape(field(meta, "excerpt"));
    Ok(Html(format!(
        r#"<!doctype html><html lang="{lang}"><head>{head}
<meta http-equiv="refresh" content="0;url={url}"></head>
<body><h1>{title}</h1><p>{description}</p><a href="{url}">{read}</a></body></html>"#
    )))
}

fn document_head(settings: &Value, meta: &Value, path: &str, image_path: &str) -> Result<String> {
    let base = root(settings)?;
    let api = api_root(&base)?;
    let canonical = format!("{base}{path}");
    let absolute_image = format!("{api}{image_path}");
    let url = escape(&canonical);
    let title = escape(field(meta, "title"));
    let description = escape(field(meta, "excerpt"));
    let image = escape(&absolute_image);
    let identity = Identity::new(
        settings,
        path.starts_with("/posts/").then(|| field(meta, "slug")),
    );
    let site = escape(identity.title);
    let locale = identity.text("zh_CN", "en_US");
    let page_title = if title == site {
        title.clone()
    } else {
        format!("{title} | {site}")
    };
    let article = path.starts_with("/posts/");
    let kind = if article { "article" } else { "website" };
    let mut schema = json!({
        "@context":"https://schema.org","@type":if article{"BlogPosting"}else{"WebPage"},
        "headline":field(meta,"title"),"description":field(meta,"excerpt"),"url":canonical,
        "mainEntityOfPage":canonical,"image":absolute_image,
        "inLanguage":identity.lang,"author":{"@type":"Person","name":identity.author}
    });
    let mut dates = String::new();
    if let Some(published) = meta["publishedAt"].as_str() {
        let modified = effective_modified(meta).unwrap_or(published);
        schema["datePublished"] = json!(published);
        schema["dateModified"] = json!(modified);
        if article {
            dates = format!(
                r#"<meta property="article:published_time" content="{}"><meta property="article:modified_time" content="{}">"#,
                escape(published),
                escape(modified)
            );
        }
    }
    let schema = serde_json::to_string(&schema)?
        .replace('<', "\\u003c")
        .replace('>', "\\u003e")
        .replace('&', "\\u0026");
    let feed = if settings["seo"]["rss"]["enabled"] == false {
        String::new()
    } else {
        format!(
            r#"<link rel="alternate" type="application/rss+xml" href="{}/rss.xml">"#,
            escape(&api)
        )
    };
    let keywords = settings["seo"]["keywords"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .collect::<Vec<_>>()
        .join(", ");
    let seo = [
        ("keywords", keywords.as_str()),
        ("twitter:creator", field(&settings["seo"], "twitterHandle")),
    ]
    .into_iter()
    .filter(|(_, value)| !value.is_empty())
    .map(|(name, value)| format!(r#"<meta name="{name}" content="{}">"#, escape(value)))
    .collect::<String>();
    Ok(format!(
        r#"<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>{page_title}</title><link rel="canonical" href="{url}">{feed}{seo}
<meta name="description" content="{description}"><meta property="og:type" content="{kind}">
<meta property="og:locale" content="{locale}"><meta property="og:title" content="{title}"><meta property="og:site_name" content="{site}">
<meta property="og:description" content="{description}"><meta property="og:image" content="{image}">
<meta property="og:url" content="{url}">{dates}<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="{title}"><meta name="twitter:description" content="{description}">
<meta name="twitter:image" content="{image}"><script type="application/ld+json">{schema}</script>"#
    ))
}

#[path = "document.rs"]
mod document;
pub use document::{reader_document, reader_home};

pub async fn rss(State(s): State<App>) -> Result<Response> {
    let mut tx = s.pool.begin().await?;
    let settings = s.settings(&mut tx).await?;
    let rss = &settings["seo"]["rss"];
    if rss["enabled"] == false {
        return Err(Error::missing());
    }
    let base = root(&settings)?;
    let identity = Identity::new(&settings, None);
    let language = identity.lang;
    let default_title = format!("{} RSS", identity.title);
    let title = escape(
        rss["title"]
            .as_str()
            .filter(|t| !t.is_empty())
            .unwrap_or(&default_title),
    );
    let description = escape(
        rss["description"]
            .as_str()
            .filter(|d| !d.is_empty())
            .unwrap_or(identity.description),
    );
    let now = Utc::now();
    let items = db::cards(&mut tx, now.timestamp_millis()).await?;
    let format = "%a, %d %b %Y %H:%M:%S GMT";
    let last = items
        .iter()
        .filter_map(effective_modified)
        .filter_map(|v| chrono::DateTime::parse_from_rfc3339(v).ok())
        .max()
        .map(|d| d.with_timezone(&Utc))
        .unwrap_or(now)
        .format(format);
    let mut xml = format!(
        r#"<?xml version="1.0" encoding="UTF-8"?><rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom" xmlns:dc="http://purl.org/dc/elements/1.1/"><channel><title>{title}</title><link>{}</link><description>{description}</description><language>{language}</language><generator>QuillStack</generator><lastBuildDate>{last}</lastBuildDate><atom:link href="{}/rss.xml" rel="self" type="application/rss+xml"/>"#,
        escape(&base),
        escape(&api_root(&base)?)
    );
    for item in items {
        let author = Identity::new(&settings, item["slug"].as_str()).author;
        let creator = escape(if author.is_empty() {
            identity.title
        } else {
            author
        });
        let link = escape(&canonical(&base, &item));
        let date = chrono::DateTime::parse_from_rfc3339(field(&item, "publishedAt"))
            .map_err(|_| Error::bad("日期无效"))?
            .with_timezone(&Utc)
            .format(format)
            .to_string();
        xml += &format!(
            "<item><title>{}</title><link>{link}</link><guid>{link}</guid><description>{}</description><pubDate>{date}</pubDate><dc:creator>{creator}</dc:creator></item>",
            escape(field(&item, "title")),
            escape(field(&item, "excerpt"))
        );
    }
    xml.push_str("</channel></rss>");
    Ok(([(CONTENT_TYPE, "application/rss+xml; charset=utf-8")], xml).into_response())
}
fn add_list(paths: &mut Vec<(String, f64)>, path: &str, count: usize, page_size: usize) {
    paths.push(if path.is_empty() {
        ("/".to_owned(), 1.0)
    } else {
        (path.to_owned(), 0.6)
    });
    for page in 2..=count.div_ceil(page_size) {
        paths.push((format!("{path}/page/{page}"), 0.5))
    }
}
fn sitemap_url(xml: &mut String, link: &str, frequency: &str, priority: f64, meta: Option<&Value>) {
    *xml += &format!("<url><loc>{}</loc>", escape(link));
    if let Some(modified) = meta.and_then(effective_modified) {
        *xml += &format!("<lastmod>{}</lastmod>", escape(modified));
    }
    *xml += &format!(
        "<changefreq>{}</changefreq><priority>{priority}</priority></url>",
        escape(frequency)
    );
}
pub async fn sitemap(State(s): State<App>) -> Result<Response> {
    let mut tx = s.pool.begin().await?;
    let mut settings = s.settings(&mut tx).await?;
    if settings["sitemap"]["enabled"] != true {
        return Err(Error::missing());
    }
    let base = root(&settings)?;
    let page_size = settings["pagination"]["postsPerPage"]
        .as_u64()
        .unwrap_or(10)
        .clamp(1, 1000) as usize;
    let mut xml = String::from(
        r#"<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">"#,
    );
    let mut paths: Vec<_> = ["/category", "/tags", "/friends", "/archives", "/about"]
        .into_iter()
        .map(|path| (path.to_owned(), 0.7))
        .collect();
    let sitemap = settings["sitemap"].clone();
    let frequency = sitemap["changefreq"].as_str().unwrap_or("weekly");
    let priority = settings["sitemap"]["priority"]
        .as_f64()
        .unwrap_or(0.7)
        .clamp(0.0, 1.0);
    let mut categories = BTreeMap::<&str, usize>::new();
    let mut tags = BTreeMap::<&str, usize>::new();
    let cards = db::cards(&mut tx, Utc::now().timestamp_millis()).await?;
    add_list(&mut paths, "", cards.len(), page_size);
    for item in &cards {
        sitemap_url(
            &mut xml,
            &canonical(&base, item),
            frequency,
            priority,
            Some(item),
        );
        *categories.entry(field(item, "categoryId")).or_default() += 1;
        // Tag paths use the exact label, matching the static build.
        let mut seen = std::collections::BTreeSet::new();
        for label in item["tags"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
        {
            if seen.insert(label) {
                *tags.entry(label).or_default() += 1
            }
        }
    }
    reader_categories(&mut settings, categories.keys().copied());
    let aliases = tag_aliases(tags.keys().copied());
    for category in settings["categories"].as_array().into_iter().flatten() {
        let key = field(category, "id");
        add_list(
            &mut paths,
            &format!("/category/{}", segment(key)),
            categories.get(key).copied().unwrap_or_default(),
            page_size,
        );
    }
    for (label, count) in tags {
        add_list(
            &mut paths,
            &format!(
                "/tags/{}",
                segment(aliases.get(label).map_or(label, String::as_str))
            ),
            count,
            page_size,
        );
    }
    for page in crate::pages::cards(&mut tx, false).await? {
        sitemap_url(
            &mut xml,
            &format!("{base}/pages/{}", segment(field(&page, "slug"))),
            frequency,
            0.7,
            Some(&page),
        );
    }
    paths.extend(
        crate::plugins::sitemap_pages(&mut tx)
            .await?
            .into_iter()
            .map(|path| (path, 0.7)),
    );
    for (path, priority) in paths {
        let change = if path == "/" { "daily" } else { frequency };
        sitemap_url(&mut xml, &format!("{base}{path}"), change, priority, None);
    }
    xml.push_str("</urlset>");
    Ok(([(CONTENT_TYPE, "application/xml; charset=utf-8")], xml).into_response())
}

#[cfg(test)]
#[path = "public_tests.rs"]
mod tests;
