use super::{Location, PendingFile, Settings};
use crate::{
    app::{App, Error, Result},
    db,
    site::hash,
};
use axum::http::StatusCode;
use chrono::Utc;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tokio::fs;
use uuid::Uuid;

// A lost worker must not leave the admin locked indefinitely. Each downloaded
// object has a 30s timeout, and each committed result renews this lease.
const LEASE_SECONDS: i64 = 120;

#[derive(Default, Serialize, Deserialize)]
pub(super) struct Progress {
    total: usize,
    completed: usize,
    failed: usize,
    error: Option<String>,
    expires: i64,
}

impl Progress {
    pub fn new(total: usize) -> Self {
        Self {
            total,
            expires: Utc::now().timestamp() + LEASE_SECONDS,
            ..Self::default()
        }
    }

    fn unfinished(&self) -> bool {
        self.completed + self.failed < self.total
    }

    pub fn running(&self) -> bool {
        self.unfinished() && Utc::now().timestamp() < self.expires
    }

    pub fn status(&self) -> Value {
        let running = self.running();
        let error = if !running && self.unfinished() {
            Some("迁回任务已中断，可以继续迁回剩余文件")
        } else {
            self.error.as_deref()
        };
        json!({"running":running,"completed":self.completed,"failed":self.failed,"total":self.total,"error":error})
    }
}

struct Copy {
    original_key: String,
    local_key: String,
    pending: PendingFile,
    digest: String,
}

// Keep network and disk I/O outside the write lock. Never delete the source
// object, including when a copy is interrupted or superseded by another job.
async fn stage(app: &App, path: &str) -> Result<Option<Copy>> {
    let source = app
        .media
        .lookup(&mut *app.pool.acquire().await?, path)
        .await?;
    let Some(source) = source else {
        return Ok(None);
    };
    if !matches!(source.location, Location::S3(_)) {
        return Ok(None);
    }
    let data = source
        .read()
        .await?
        .ok_or_else(|| Error::bad("找不到 S3 文件原件"))?;
    let (_, ext) = source
        .key
        .split_once('.')
        .ok_or_else(|| Error::bad("媒体文件名无效"))?;
    let local_key = format!("{}.{ext}", Uuid::new_v4().simple());
    let pending = app.media.stage_local(&local_key, &data).await?;
    let saved = fs::read(app.media.file_path(&local_key)?)
        .await
        .map_err(super::storage_error)?;
    if data != saved {
        return Err(Error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "本地文件校验失败".into(),
        ));
    }
    Ok(Some(Copy {
        original_key: source.key,
        local_key,
        digest: super::checksum(&saved),
        pending,
    }))
}

async fn transfer(app: &App, revision: &str, path: &str) -> Result<bool> {
    let staged = stage(app, path).await;
    let mut tx = app.pool.begin().await?;
    db::lock(&mut tx).await?;
    let mut settings = Settings::load(&mut tx).await?;
    // The download or a stalled disk write may return after this worker's
    // lease expired. Leave the S3 pointer intact until an explicit retry.
    if settings.revision != revision || settings.active.is_some() || !settings.migration.running() {
        return Ok(false);
    }
    let progress = &mut settings.migration;
    let mut pending = None;
    match staged {
        Ok(copy) => {
            if let Some(copy) = copy {
                // A concurrent deletion or re-import can replace the same path.
                let updated = sqlx::query(
                    "UPDATE cms_media_files SET file_key=? WHERE path_hash=? AND file_key=?",
                )
                .bind(&copy.local_key)
                .bind(hash(path))
                .bind(copy.original_key)
                .execute(&mut *tx)
                .await?;
                if updated.rows_affected() == 1 {
                    sqlx::query("DELETE FROM cms_media_s3 WHERE path_hash=?")
                        .bind(hash(path))
                        .execute(&mut *tx)
                        .await?;
                    sqlx::query("REPLACE INTO cms_media_integrity(path_hash,digest) VALUES(?,?)")
                        .bind(hash(path))
                        .bind(copy.digest)
                        .execute(&mut *tx)
                        .await?;
                    pending = Some(copy.pending);
                }
            }
            progress.completed += 1;
        }
        Err(error) => {
            progress.failed += 1;
            progress.error = Some(format!("{}　{}", path.trim_start_matches("public"), error));
        }
    }
    progress.expires = Utc::now().timestamp() + LEASE_SECONDS;
    settings.persist(&mut tx).await?;
    if let Some(file) = pending {
        file.keep();
    }
    tx.commit().await?;
    Ok(true)
}

pub(super) async fn run(app: App, revision: String, paths: Vec<Vec<u8>>) {
    for raw in paths {
        let path = String::from_utf8_lossy(&raw);
        match transfer(&app, &revision, &path).await {
            Ok(true) => {}
            Ok(false) => break,
            Err(error) => {
                eprintln!("无法记录媒体迁回进度：{error}");
                break;
            }
        }
    }
}
