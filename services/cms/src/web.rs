//! Serve the built CMS and its API from one listener. Only register known
//! build outputs at startup. Request paths are never joined to a directory.
use crate::{
    app::{App, Error, Result},
    media, public,
};
use anyhow::{Context, ensure};
use axum::{
    Router,
    body::Bytes,
    extract::{Path, State},
    http::{
        HeaderMap, Uri,
        header::{CACHE_CONTROL, CONTENT_TYPE},
    },
    response::{IntoResponse, Redirect, Response},
    routing::get,
};
use percent_encoding::percent_decode_str;
use std::{fs, path::Path as FilePath};

fn read(path: &FilePath) -> anyhow::Result<Bytes> {
    ensure!(
        fs::symlink_metadata(path)?.is_file(),
        "预期为普通文件 {}",
        path.display()
    );
    let bytes = fs::read(path)?;
    ensure!(!bytes.is_empty(), "CMS 资源为空 {}", path.display());
    Ok(bytes.into())
}

fn asset(bytes: Bytes, mime: &'static str) -> axum::routing::MethodRouter<App> {
    get(move || async move { ([(CONTENT_TYPE, mime), (CACHE_CONTROL, "no-store")], bytes) })
}

pub fn routes(root: &FilePath) -> anyhow::Result<Router<App>> {
    for subdir in ["admin", "assets"] {
        let path = root.join(subdir);
        ensure!(
            fs::symlink_metadata(&path)?.is_dir(),
            "预期为目录 {}",
            path.display()
        );
    }
    let html = read(&root.join("admin/index.html"))?;
    let admin = asset(html.clone(), "text/html; charset=utf-8");
    let mut web = Router::new()
        .route(
            "/admin",
            get(|uri: Uri| async move { redirect("/admin/", &uri) }),
        )
        .route("/admin/", admin.clone())
        .route("/admin/index.html", admin)
        .route(
            "/admin/{*path}",
            get(move |Path(path): Path<String>| async move {
                // Never return the SPA shell for a missing script or stylesheet.
                if path.contains(['.', '\\']) || path.starts_with('/') {
                    return Err(Error::missing());
                }
                Ok((
                    [
                        (CONTENT_TYPE, "text/html; charset=utf-8"),
                        (CACHE_CONTROL, "no-store"),
                    ],
                    html,
                ))
            }),
        )
        .route(
            "/index.html",
            get(|uri: Uri| async move { redirect("/", &uri) }),
        )
        .route(
            "/favicon.ico",
            asset(read(&root.join("favicon.ico"))?, "image/x-icon"),
        );
    let mut required = vec![
        "reader.js",
        "admin.js",
        "reader.css",
        "admin.css",
        "site.css",
    ];
    for entry in fs::read_dir(root.join("assets"))? {
        let entry = entry?;
        let name = entry.file_name();
        let name = name.to_str().context("无效的 CMS 资源名")?;
        let mime = if name.ends_with(".js") {
            "text/javascript; charset=utf-8"
        } else if name.ends_with(".css") {
            "text/css; charset=utf-8"
        } else {
            continue;
        };
        ensure!(
            !name.starts_with('.')
                && name
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"-_.".contains(&b)),
            "无效的 CMS 资源名"
        );
        required.retain(|&file| file != name);
        web = web.route(
            &format!("/assets/{name}"),
            asset(read(&entry.path())?, mime),
        );
    }
    ensure!(required.is_empty(), "缺少 CMS 资源 {}", required.join(", "));
    Ok(web)
}

fn redirect(path: &str, uri: &Uri) -> Redirect {
    let mut location = path.to_owned();
    if let Some(query) = uri.query() {
        location.push('?');
        location.push_str(query);
    }
    Redirect::permanent(&location)
}

// Article slugs may look like images or scripts. Try these as reader routes
// first, while uploads, media aliases and Range requests keep their own rules.
pub async fn fallback(State(app): State<App>, uri: Uri, headers: HeaderMap) -> Result<Response> {
    let raw = uri.path().strip_prefix('/').unwrap_or_default();
    let path = percent_decode_str(raw)
        .decode_utf8()
        .map_err(|_| Error::missing())?;
    let prefix = path.split('/').next().unwrap_or_default();
    if matches!(
        prefix,
        "api" | "admin" | "share" | "healthz" | "_next" | "runtime-config.json"
    ) {
        return Err(Error::missing());
    }
    if matches!(prefix, "uploads" | "files" | "images" | "assets")
        || (!media::reserved_route(&path) && media::media_type(&path).is_some())
    {
        return public::asset(State(app), uri, headers).await;
    }
    if path.starts_with('/')
        || path.contains('\\')
        || path.split('/').any(|s| matches!(s, "." | ".."))
    {
        return Err(Error::missing());
    }
    if let Some(page) = path.trim_end_matches('/').strip_prefix("search/page/")
        && !page.is_empty()
        && page.bytes().all(|b| b.is_ascii_digit())
    {
        let mut query = url::form_urlencoded::Serializer::new(String::new());
        query.extend_pairs(
            url::form_urlencoded::parse(uri.query().unwrap_or_default().as_bytes())
                .filter(|(key, _)| key != "page"),
        );
        query.append_pair("page", page);
        return Ok(Redirect::permanent(&format!("/search?{}", query.finish())).into_response());
    }
    if raw.ends_with('/') && !raw.is_empty() {
        return Ok(redirect(uri.path().trim_end_matches('/'), &uri).into_response());
    }
    public::reader_document(State(app), Path(path.into_owned()), uri).await
}
