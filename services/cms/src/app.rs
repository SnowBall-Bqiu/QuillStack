use crate::{admin, cache::Cache, db, media::MediaStore, package, public, site::*};
use axum::{
    Json, Router,
    body::Bytes,
    extract::{DefaultBodyLimit, Request, State},
    http::{HeaderValue, Method, StatusCode, header::*},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use sqlx::{AnyConnection, AnyPool};
use std::{env, path::PathBuf, sync::Arc};

pub type Result<T> = std::result::Result<T, Error>;

#[derive(Debug)]
pub struct Error(pub StatusCode, pub String);
impl Error {
    pub fn bad(msg: impl Into<String>) -> Self {
        Self(StatusCode::BAD_REQUEST, msg.into())
    }
    pub fn missing() -> Self {
        Self(StatusCode::NOT_FOUND, "未找到内容".into())
    }
    pub fn conflict(msg: impl Into<String>) -> Self {
        Self(StatusCode::CONFLICT, msg.into())
    }
}
impl std::fmt::Display for Error {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}", self.1)
    }
}
impl std::error::Error for Error {}
impl From<sqlx::Error> for Error {
    fn from(e: sqlx::Error) -> Self {
        eprintln!("数据库操作失败：{e}");
        if let Some(db) = e.as_database_error()
            && db.try_downcast_ref::<sqlx::sqlite::SqliteError>().is_some()
            && let Some(code) = db.code().and_then(|value| value.parse::<u32>().ok())
            && matches!(code & 0xff, 8 | 14)
        {
            eprintln!(
                "请检查 SQLite 文件路径、挂载和权限。数据库文件及所在目录都需要可写，目录中还要能创建日志文件。Docker 默认使用 ./data/cms.db。"
            );
        }
        Self(StatusCode::INTERNAL_SERVER_ERROR, "数据库操作失败".into())
    }
}
impl From<serde_json::Error> for Error {
    fn from(_: serde_json::Error) -> Self {
        Self::bad("数据格式错误")
    }
}
impl IntoResponse for Error {
    fn into_response(self) -> Response {
        (self.0, Json(json!({"error":self.1}))).into_response()
    }
}

pub type App = Arc<Service>;
pub struct Service {
    pub pool: AnyPool,
    pub media: MediaStore,
    pub cache: Cache,
    pub token: Option<[u8; 32]>,
    pub origins: Vec<String>,
    pub base_url: Option<String>,
}

impl Service {
    async fn stored_file(&self, conn: &mut AnyConnection, path: &str) -> Result<Bytes> {
        let data = if path.starts_with("public/") {
            self.media.read(conn, path).await?
        } else {
            db::file(conn, path).await?
        };
        data.map(Bytes::from).ok_or_else(Error::missing)
    }

    pub async fn read_file(&self, conn: &mut AnyConnection, path: &str) -> Result<Bytes> {
        if let Some(active) = crate::workspace::cache_enabled(conn).await? {
            self.cache.set_enabled(active).await;
        }
        if !self.cache.enabled() {
            return self.stored_file(conn, path).await;
        }
        let revision = db::revision(conn).await?;
        if let Some(data) = self.cache.get(&revision, path).await {
            return Ok(data);
        }
        let data = self.stored_file(conn, path).await?;
        self.cache.put(&revision, path, data.clone()).await;
        Ok(data)
    }
    pub async fn settings(&self, conn: &mut AnyConnection) -> Result<Value> {
        let value = serde_yaml_ng::from_slice(&self.read_file(conn, SETTINGS).await?)
            .map_err(|_| Error::bad("设置无效"))?;
        let mut settings = public_settings(value);
        if let Some(url) = self.base_url.as_ref() {
            settings["seo"]["siteUrl"] = json!(url);
        }
        Ok(settings)
    }
}

pub fn digest(s: &str) -> [u8; 32] {
    Sha256::digest(s.as_bytes()).into()
}

async fn owner(State(state): State<App>, req: Request, next: Next) -> Response {
    match crate::community::is_owner(&state, req.headers()).await {
        Ok(true) => {}
        Ok(false) => {
            return Error(StatusCode::UNAUTHORIZED, "需要有效的站主身份".into()).into_response();
        }
        Err(error) => return error.into_response(),
    }
    let mut res = next.run(req).await;
    res.headers_mut()
        .insert(CACHE_CONTROL, HeaderValue::from_static("no-store"));
    res
}

async fn cors(State(state): State<App>, req: Request, next: Next) -> Response {
    let private = req.uri().path().starts_with("/api/community/")
        || req.uri().path().starts_with("/api/admin/");
    // Optional static blogs may use anonymous reader counters. The CMS
    // frontend, authenticated actions and owner API are always same-origin.
    let counters = matches!(
        req.uri().path(),
        "/api/community/activity"
            | "/api/community/thread"
            | "/api/community/view"
            | "/api/community/like"
    );
    let origin = req.headers().get(ORIGIN).cloned().filter(|v| {
        counters
            && state
                .origins
                .iter()
                .any(|item| item.as_bytes() == v.as_bytes())
    });
    let mut res = if req.method() == Method::OPTIONS && origin.is_some() {
        StatusCode::NO_CONTENT.into_response()
    } else {
        next.run(req).await
    };
    let headers = res.headers_mut();
    if private {
        headers.insert(CACHE_CONTROL, HeaderValue::from_static("no-store"));
    }
    headers.append(VARY, HeaderValue::from_static("Origin"));
    headers.insert(X_CONTENT_TYPE_OPTIONS, HeaderValue::from_static("nosniff"));
    headers
        .entry(CACHE_CONTROL)
        .or_insert(HeaderValue::from_static("no-cache"));
    if let Some(origin) = origin {
        headers.insert(ACCESS_CONTROL_ALLOW_ORIGIN, origin);
        headers.insert(
            ACCESS_CONTROL_ALLOW_HEADERS,
            HeaderValue::from_static("content-type"),
        );
        headers.insert(
            ACCESS_CONTROL_ALLOW_METHODS,
            HeaderValue::from_static("GET, POST, OPTIONS"),
        );
    }
    res
}

#[cfg(test)]
pub fn router(state: App) -> Router {
    with_web(state, Router::new(), public::og::Images::new(None))
}

pub fn with_web(state: App, web: Router<App>, images: public::og::Images) -> Router {
    let admins = Router::new()
        .route("/me", get(|| async { Json(json!({"role":"owner"})) }))
        .route("/articles", get(admin::list).post(admin::create))
        .route(
            "/articles/{id}",
            get(admin::detail).put(admin::update).delete(admin::delete),
        )
        .route("/settings", get(admin::settings).put(admin::put_settings))
        .route("/media", get(admin::media))
        .route("/metrics", get(crate::metrics::recent))
        .route("/friends", get(admin::friends).put(admin::put_friends))
        .route(
            "/import",
            post(admin::import).layer(DefaultBodyLimit::max(package::LIMIT)),
        )
        .route("/export", get(admin::export))
        .route("/reindex", post(admin::reindex))
        .merge(crate::plugins::admin_router())
        .merge(crate::pages::admin_router())
        .nest("/community", crate::community::admin_routes())
        .merge(crate::workspace::admin_router())
        .route_layer(middleware::from_fn_with_state(state.clone(), owner));
    Router::new()
        .nest("/api/admin", admins)
        .nest("/api/community", crate::community::routes())
        .route("/healthz", get(public::health))
        .route(
            "/api/metrics",
            post(crate::metrics::collect).layer(DefaultBodyLimit::max(2048)),
        )
        .route("/api/public/readyz", get(crate::readiness::ready))
        .route("/api/public/settings", get(public::settings))
        .route("/api/public/archives", get(public::archives))
        .route("/api/public/about", get(public::about))
        .route("/api/public/friends", get(public::friends))
        .route("/api/public/search-index", get(public::search_index))
        .route("/api/public/articles", get(public::list))
        .route("/api/public/articles/resolve", get(public::resolve))
        .route("/api/public/document", get(public::reader_home))
        .route("/api/public/document/{*path}", get(public::reader_document))
        .route("/api/public/tags", get(public::tags))
        .route("/api/public/taxonomy", get(public::taxonomy))
        .route("/share/{id}", get(public::share))
        .route("/share/images/articles/{id}", get(public::share_image))
        .route("/share/images/site", get(public::site_image))
        .route("/share/images/pages/{id}", get(public::page_image))
        .route("/rss.xml", get(public::rss))
        .route("/sitemap.xml", get(public::sitemap))
        .merge(crate::plugins::public_router())
        .merge(crate::pages::public_router())
        .route(
            "/api/public/installation",
            get(crate::workspace::installation),
        )
        .merge(web)
        .route("/", get(public::reader_home))
        .fallback(get(crate::web::fallback))
        .layer(axum::Extension(images))
        .layer(axum::Extension(crate::metrics::Store::default()))
        .layer(middleware::from_fn_with_state(state.clone(), cors))
        .with_state(state)
}

fn env_var(k: &str) -> Option<String> {
    env::var(k).ok().filter(|v| !v.trim().is_empty())
}

fn seed_enabled(value: Option<&str>) -> Result<bool> {
    match value.map(|s| s.trim().to_ascii_lowercase()).as_deref() {
        None | Some("1" | "true" | "yes" | "on") => Ok(true),
        Some("0" | "false" | "no" | "off") => Ok(false),
        _ => Err(Error::bad("CMS_SEED_CONTENT 请设为 true 或 false")),
    }
}

fn site_override(value: Option<&str>) -> Result<Option<String>> {
    let Some(address) = value else {
        return Ok(None);
    };
    validate_site_root(address).map_err(|_| {
        Error::bad("CMS_SITE_URL 需为无凭据、子路径、查询参数和锚点的 HTTP(S) 根地址")
    })?;
    Ok(Some(crate::public::base_address(address)?))
}

fn frontend(root: &std::path::Path, addr: &str, vite: bool) -> anyhow::Result<Router<App>> {
    // Vite owns the frontend during local hot reloads, including the very
    // first cargo run in a clean checkout. Release builds always load web/.
    if cfg!(debug_assertions)
        && vite
        && addr
            .parse::<std::net::SocketAddr>()
            .is_ok_and(|a| a.ip().is_loopback())
    {
        return Ok(Router::new());
    }
    crate::web::routes(root).map_err(|e| {
        anyhow::anyhow!(
            "无法加载 CMS 前端 {}。请使用完整部署包或先运行 npm run build:cms。{e}",
            root.display()
        )
    })
}

pub async fn run() -> anyhow::Result<()> {
    // A second start with a busy port or a malformed public URL must not
    // create media, migrate the database or seed a new site.
    let base_url = site_override(env_var("CMS_SITE_URL").as_deref())?;
    let web_root = match env_var("CMS_WEB_DIR") {
        Some(dir) => PathBuf::from(dir),
        None => {
            let exe = env::current_exe()?;
            let package = exe
                .parent()
                .and_then(|bin| bin.parent())
                .map(|root| root.join("web"));
            package
                .filter(|dir| dir.is_dir())
                .unwrap_or_else(|| PathBuf::from("dist/cms"))
        }
    };
    let addr = env_var("CMS_BIND").unwrap_or_else(|| "127.0.0.1:9100".into());
    let web = frontend(
        &web_root,
        &addr,
        env_var("CMS_DEV_VITE").as_deref() == Some("1"),
    )?;
    let images = public::og::Images::load(&web_root);
    let listener = tokio::net::TcpListener::bind(&addr).await?;
    let url = env_var("DATABASE_URL").unwrap_or_else(|| "sqlite://cms.db?mode=rwc".into());
    let media = MediaStore::open(
        env_var("CMS_MEDIA_DIR").map_or_else(|| PathBuf::from("media"), PathBuf::from),
    )
    .await?;
    let pool = db::open(&url).await?;
    let empty = {
        let mut tx = pool.begin().await?;
        db::site_state(&mut tx).await? == db::SiteState::Empty
    };
    if empty && seed_enabled(env_var("CMS_SEED_CONTENT").as_deref())? {
        let specified = env_var("CMS_CONTENT_DIR").map(PathBuf::from);
        let dir = specified.or_else(|| {
            ["content", "../../content"]
                .into_iter()
                .map(PathBuf::from)
                .find(|dir| dir.is_dir())
        });
        if let Some(dir) = dir {
            let files = package::read_directory(&dir)?;
            let report = package::import(&pool, &media, files, false, true).await?;
            if report.ok {
                eprintln!(
                    "已导入 {} 篇文章和 {} 条友链。",
                    report.articles, report.friends
                );
            } else {
                eprintln!("已有其他实例写入站点数据，已跳过首次导入。");
            }
            for item in report.warnings {
                eprintln!("{item}");
            }
        } else {
            eprintln!("未发现初始内容，请通过管理接口导入站点包。");
        }
    }
    let token = env_var("CMS_ADMIN_TOKEN").map(|value| digest(&value));
    if token.is_none() {
        eprintln!("未设置 CMS_ADMIN_TOKEN，首次安装和运维令牌入口已关闭。");
    }
    let enabled = crate::workspace::cache_enabled(&mut *pool.acquire().await?)
        .await?
        .unwrap_or_else(|| matches!(env_var("CMS_CACHE_ENABLED").as_deref(), Some("1" | "true")));
    let mb = env_var("CMS_CACHE_MB")
        .and_then(|s| s.parse::<usize>().ok())
        .unwrap_or(32)
        .clamp(1, 4096);
    let origins = env_var("CMS_ALLOWED_ORIGINS")
        .unwrap_or_default()
        .split(',')
        .map(|s| s.trim().trim_end_matches('/').to_string())
        .filter(|s| !s.is_empty())
        .collect();
    crate::plugins::start(pool.clone()).await?;
    let state = Arc::new(Service {
        pool,
        media,
        cache: Cache::new(enabled, env_var("REDIS_URL"), mb * 1024 * 1024)?,
        token,
        origins,
        base_url,
    });
    crate::community::newsletter::start(state.clone());
    crate::media::cleanup::start(state.clone());
    eprintln!("QuillStack CMS 已在 {addr} 监听");
    axum::serve(listener, with_web(state, web, images))
        .with_graceful_shutdown(async {
            let _ = tokio::signal::ctrl_c().await;
        })
        .await?;
    Ok(())
}

#[cfg(test)]
mod startup_tests {
    use super::*;

    #[test]
    fn only_loopback_vite_in_debug_can_start_without_a_build() {
        let missing = std::path::Path::new("missing-dev-cms-dir");
        assert_eq!(
            frontend(missing, "127.0.0.1:8787", true).is_ok(),
            cfg!(debug_assertions)
        );
        assert!(frontend(missing, "127.0.0.1:9100", false).is_err());
        assert!(frontend(missing, "0.0.0.0:8787", true).is_err());
    }

    #[test]
    fn seed_flags_and_public_site_override_are_checked_before_installation() {
        for flag in ["false", "FALSE", "False", " 0 ", "off", "no"] {
            assert!(!seed_enabled(Some(flag)).unwrap());
        }
        assert!(seed_enabled(None).unwrap());
        assert!(seed_enabled(Some("TRUE")).unwrap());
        assert!(seed_enabled(Some("fasle")).is_err());
        assert_eq!(site_override(None).unwrap(), None);
        assert_eq!(
            site_override(Some("https://blog.example/"))
                .unwrap()
                .as_deref(),
            Some("https://blog.example")
        );
        for url in [
            "https://name:secret@blog.example",
            "https://blog.example/path",
            "https://blog.example?secret=hidden",
            "https://blog.example#fragment",
        ] {
            let error = site_override(Some(url)).unwrap_err();
            assert!(!error.1.contains("secret"));
        }
    }
}
