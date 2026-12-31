use super::formats::{self, BLOCKED, DEFAULTS, FORMATS};
use crate::{
    app::{App, Error, Result},
    db, site,
};
use axum::{
    Json, Router,
    body::{Body, HttpBody, to_bytes},
    extract::{Query, State},
    http::StatusCode,
    routing::{get, post},
};
use http_body_util::LengthLimitError;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::AnyConnection;
use uuid::Uuid;

pub(super) fn admin_router() -> Router<App> {
    Router::new()
        .route("/preferences/media", get(preferences).put(save))
        .route("/uploads", post(upload))
}

const LIMIT: usize = 64_000_000;
// Sites that already had a larger binary-unit limit may retain that exact value.
const LEGACY_LIMIT: usize = 64 * 1024 * 1024;

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Preferences {
    revision: String,
    formats: Vec<String>,
    max_bytes: usize,
}

impl Preferences {
    fn validate(&self, existing: usize) -> Result<()> {
        let retained = self.max_bytes == existing && (LIMIT + 1..=LEGACY_LIMIT).contains(&existing);
        if !(retained || (1_000..=LIMIT).contains(&self.max_bytes)) {
            return Err(Error::bad("单个文件大小上限须在 1 KB 至 64 MB 之间"));
        }
        if self.formats.is_empty() {
            return Err(Error::bad("请至少启用一种文件格式"));
        }
        let mut seen = std::collections::HashSet::new();
        for id in &self.formats {
            if id == "jpg" {
                return Err(Error::bad("JPG 和 JPEG 共用 JPEG 选项，请启用 JPEG"));
            }
            if id.bytes().any(|b| b.is_ascii_uppercase()) || formats::mime(id).is_none() {
                return Err(Error::bad(
                    "文件后缀须为 1 至 16 位小写字母或数字，不能使用受限格式",
                ));
            }
            if !seen.insert(id) {
                return Err(Error::bad("文件格式不能重复"));
            }
        }
        Ok(())
    }

    fn check_enabled(&self, ext: &str) -> Result<()> {
        let preset = formats::preset(ext);
        let id = preset.map_or(ext, |f| f.id);
        if !self.formats.iter().any(|active| active == id) {
            let label = preset.map_or_else(|| ext.to_ascii_uppercase(), |f| f.label.to_owned());
            return Err(Error::bad(format!(
                "媒体库未启用 {label} 格式，请在首选项中启用或转换文件格式"
            )));
        }
        Ok(())
    }

    async fn load(conn: &mut AnyConnection) -> Result<Self> {
        let raw: Option<Vec<u8>> =
            sqlx::query_scalar("SELECT payload FROM cms_options WHERE opt_key='media_preferences'")
                .fetch_optional(conn)
                .await?;
        match raw {
            None => Ok(Self {
                revision: "0".into(),
                formats: DEFAULTS.iter().map(|id| (*id).to_owned()).collect(),
                max_bytes: 12_000_000,
            }),
            Some(data) => {
                let prefs: Self = serde_json::from_slice(&data)?;
                prefs.validate(prefs.max_bytes)?;
                Ok(prefs)
            }
        }
    }

    fn response(&self) -> Json<Value> {
        Json(json!({
            "revision": self.revision,
            "formats": self.formats,
            "maxBytes": self.max_bytes,
            "availableFormats": FORMATS,
            "blockedExtensions": BLOCKED,
            "limitBytes": LIMIT,
        }))
    }

    fn too_large(&self) -> Error {
        let n = self.max_bytes;
        let size = if n.is_multiple_of(1_000_000) {
            format!("{} MB", n / 1_000_000)
        } else if n.is_multiple_of(1_000) {
            format!("{} KB", n / 1_000)
        } else {
            format!("{n} 字节")
        };
        Error(
            StatusCode::PAYLOAD_TOO_LARGE,
            format!("单个文件不能超过 {size}，请压缩文件或调整媒体库设置"),
        )
    }
}

async fn preferences(State(s): State<App>) -> Result<Json<Value>> {
    Ok(Preferences::load(&mut *s.pool.acquire().await?)
        .await?
        .response())
}

async fn save(State(s): State<App>, Json(input): Json<Value>) -> Result<Json<Value>> {
    let mut prefs: Preferences = serde_json::from_value(input)
        .map_err(|_| Error::bad("请提供设置版本、文件格式列表和以字节为单位的整数上限"))?;
    let mut tx = s.pool.begin().await?;
    db::lock(&mut tx).await?;
    let current = Preferences::load(&mut tx).await?;
    if prefs.revision != current.revision {
        return Err(Error::conflict("媒体库设置已更新，请重新读取后再保存"));
    }
    prefs.validate(current.max_bytes)?;
    prefs.revision = db::new_version();
    sqlx::query("REPLACE INTO cms_options(opt_key,payload) VALUES('media_preferences',?)")
        .bind(serde_json::to_vec(&prefs)?)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(prefs.response())
}

#[derive(Deserialize)]
struct UploadQuery {
    name: String,
}

async fn upload(
    State(s): State<App>,
    Query(opts): Query<UploadQuery>,
    body: Body,
) -> Result<Json<Value>> {
    // Release the connection before reading the stream. Enforce the same limit
    // for chunked uploads, where no Content-Length is available.
    let prefs = Preferences::load(&mut *s.pool.acquire().await?).await?;
    let ext = opts
        .name
        .rsplit_once('.')
        .map(|(_, ext)| ext)
        .filter(|ext| !ext.is_empty())
        .ok_or_else(|| Error::bad("文件名缺少扩展名"))?
        .to_ascii_lowercase();
    if formats::mime(&ext).is_none() {
        return Err(Error::bad("不支持该扩展名，请使用安全的文件格式"));
    }
    prefs.check_enabled(&ext)?;
    if body.size_hint().lower() > prefs.max_bytes as u64 {
        return Err(prefs.too_large());
    }
    let data = to_bytes(body, prefs.max_bytes).await.map_err(|err| {
        if std::error::Error::source(&err).is_some_and(|e| e.is::<LengthLimitError>()) {
            prefs.too_large()
        } else {
            Error::bad("读取文件失败，请重新上传")
        }
    })?;
    let bytes = data.clone();
    let suffix = ext.clone();
    tokio::task::spawn_blocking(move || formats::check_contents(&suffix, &bytes))
        .await
        .map_err(|_| Error::bad("无法校验文件内容"))??;

    // A settings change while the client was uploading must still take effect.
    let mut tx = s.pool.begin().await?;
    db::lock(&mut tx).await?;
    let current = Preferences::load(&mut tx).await?;
    if data.len() > current.max_bytes {
        return Err(current.too_large());
    }
    current.check_enabled(&ext)?;
    let suffix = formats::preset(&ext).map_or(ext.as_str(), |f| f.extensions[0]);
    let url = format!("/uploads/{}.{suffix}", Uuid::new_v4().simple());
    let path = format!("public{url}");
    let pending = s.media.save(&mut tx, &path, &data).await?;
    // The client may submit a path. Keep only a safe basename in the library.
    let name = opts
        .name
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or_default()
        .trim();
    if crate::workspace::valid_display_name(name) {
        sqlx::query("INSERT INTO cms_media_names (path_hash,display_name) VALUES (?,?)")
            .bind(site::hash(&path))
            .bind(name.as_bytes())
            .execute(&mut *tx)
            .await?;
    }
    // As for ZIP imports, a connection error after COMMIT does not prove rollback.
    pending.keep();
    tx.commit().await?;
    Ok(Json(json!({"url":url})))
}
