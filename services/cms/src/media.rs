use crate::{
    app::{Error, Result},
    site::{hash, portable},
};
use axum::http::StatusCode;
use sha2::{Digest, Sha256};
use sqlx::{AnyConnection, Row};
use std::{
    io::{self, ErrorKind},
    path::{Path, PathBuf},
};
use tokio::{fs, io::AsyncWriteExt};
use uuid::Uuid;

pub(crate) mod cleanup;
mod config;
pub(crate) mod formats;
mod migration;
mod s3;
mod upload;

use config::Settings;
pub(crate) use config::public_cdn_url;

// Imported blogs can organize downloads in nested folders. Outside these
// two namespaces only recognized images may be imported or served.
pub(crate) fn media_type(path: &str) -> Option<&'static str> {
    let rel = path.strip_prefix("public/").unwrap_or(path);
    if !portable(rel) || rel.split('/').any(|part| part.starts_with('.')) {
        return None;
    }
    let ext = rel.rsplit_once('.')?.1;
    if rel.starts_with("uploads/") || rel.starts_with("files/") {
        formats::mime(ext)
    } else {
        formats::image_mime(ext)
    }
}

pub(crate) fn reserved_route(path: &str) -> bool {
    let relative = path.strip_prefix("public/").unwrap_or(path);
    let Some((folder, _)) = relative.split_once('/') else {
        return false;
    };
    matches!(
        folder.to_ascii_lowercase().as_str(),
        "posts"
            | "post"
            | "pages"
            | "page"
            | "tags"
            | "category"
            | "account"
            | "archives"
            | "about"
            | "friends"
            | "search"
            | "api"
            | "admin"
            | "share"
            | "_next"
            | "_qs-images"
            | "og"
    )
}

pub fn admin_router() -> axum::Router<crate::app::App> {
    config::admin_router().merge(upload::admin_router())
}

// Only the logical path changes. Copy the key and the original S3 profile
// inside the transaction, without touching the local file or remote object.
pub(crate) async fn rename_path(conn: &mut AnyConnection, from: &str, to: &str) -> Result<()> {
    let old = hash(from);
    let new = hash(to);
    sqlx::query("INSERT INTO cms_files(path_hash,source_path,payload) VALUES (?,?,?)")
        .bind(&new)
        .bind(to.as_bytes())
        .bind(b"".as_slice())
        .execute(&mut *conn)
        .await?;
    sqlx::query(
        "INSERT INTO cms_media_files(path_hash,file_key,file_size)
                 SELECT ?,file_key,file_size FROM cms_media_files WHERE path_hash=?",
    )
    .bind(&new)
    .bind(&old)
    .execute(&mut *conn)
    .await?;
    sqlx::query("INSERT INTO cms_media_integrity(path_hash,digest) SELECT ?,digest FROM cms_media_integrity WHERE path_hash=?")
        .bind(&new).bind(&old).execute(&mut *conn).await?;
    let remote = sqlx::query(
        "INSERT INTO cms_media_s3(path_hash,profile_id,content_hash)
                 SELECT ?,profile_id,content_hash FROM cms_media_s3 WHERE path_hash=?",
    )
    .bind(&new)
    .bind(&old)
    .execute(&mut *conn)
    .await?;
    if remote.rows_affected() != 0 && Settings::load(conn).await?.migration.running() {
        return Err(Error::conflict("正在迁回 S3 文件，请等迁移完成后再重命名"));
    }
    // Reclaiming this file's own previous name is allowed. Point every other
    // alias straight at the newest path before cascading away the old record.
    sqlx::query("DELETE FROM cms_media_aliases WHERE alias_hash=? AND target_hash=?")
        .bind(&new)
        .bind(&old)
        .execute(&mut *conn)
        .await?;
    sqlx::query("UPDATE cms_media_aliases SET target_hash=? WHERE target_hash=?")
        .bind(&new)
        .bind(&old)
        .execute(&mut *conn)
        .await?;
    sqlx::query("INSERT INTO cms_media_aliases(alias_hash,alias_path,target_hash) VALUES(?,?,?)")
        .bind(&old)
        .bind(from.as_bytes())
        .bind(&new)
        .execute(&mut *conn)
        .await?;
    crate::db::remove_file(conn, from).await
}

#[derive(Clone)]
pub struct MediaStore {
    directory: PathBuf,
    legacy_directory: Option<PathBuf>,
    http: reqwest::Client,
    #[cfg(test)]
    _temp: Option<std::sync::Arc<tempfile::TempDir>>,
}

// A transaction that fails before commit discards every file it staged.
#[must_use]
pub struct PendingFile(Option<Location>);

enum Location {
    Local(PathBuf),
    S3(Box<s3::Object>),
}

pub struct StoredFile {
    key: String,
    size: usize,
    digest: Option<String>,
    location: Location,
}

impl StoredFile {
    async fn read(&self) -> Result<Option<Vec<u8>>> {
        match &self.location {
            Location::Local(path) => match fs::read(path).await {
                Ok(data)
                    if data.len() == self.size
                        && self
                            .digest
                            .as_ref()
                            .is_none_or(|expected| *expected == checksum(&data)) =>
                {
                    Ok(Some(data))
                }
                Ok(_) => Err(Error(
                    StatusCode::BAD_GATEWAY,
                    "本地媒体原件长度或摘要不符，请从备份恢复".into(),
                )),
                Err(error) if error.kind() == ErrorKind::NotFound => Ok(None),
                Err(error) => Err(storage_error(error)),
            },
            Location::S3(object) => {
                let data = object.read(self.size).await?;
                // Old S3 rows only recorded size, checked by Object::read.
                // Every new upload has a digest and must also match it.
                if let Some(bytes) = &data
                    && self
                        .digest
                        .as_ref()
                        .is_some_and(|expected| *expected != checksum(bytes))
                {
                    return Err(Error(StatusCode::BAD_GATEWAY, "S3 文件校验失败".into()));
                }
                Ok(data)
            }
        }
    }
}

fn checksum(data: &[u8]) -> String {
    format!("{:x}", Sha256::digest(data))
}

impl PendingFile {
    pub fn keep(mut self) {
        self.0.take();
    }
}

impl Drop for PendingFile {
    fn drop(&mut self) {
        match self.0.take() {
            Some(Location::Local(path)) => {
                if let Err(error) = std::fs::remove_file(path)
                    && error.kind() != ErrorKind::NotFound
                {
                    eprintln!("清理待提交媒体文件失败：{error}");
                }
            }
            Some(Location::S3(object)) => {
                tokio::spawn(async move {
                    if let Err(error) = object.delete().await {
                        eprintln!("清理待提交 S3 对象失败：{error}");
                    }
                });
            }
            None => {}
        }
    }
}

fn storage_error(error: io::Error) -> Error {
    eprintln!("访问媒体目录失败：{error}");
    Error(StatusCode::INTERNAL_SERVER_ERROR, "访问媒体目录失败".into())
}

impl MediaStore {
    pub async fn open(directory: PathBuf) -> Result<Self> {
        fs::create_dir_all(&directory).await.map_err(|error| {
            eprintln!(
                "无法创建媒体目录 {}，请检查挂载和目录的读写权限。",
                directory.display()
            );
            storage_error(error)
        })?;
        // Older dev launches used ./media with this same SQLite database.
        // Never fall back across deployments or custom storage directories.
        let legacy_directory = (cfg!(debug_assertions)
            && std::env::var("CMS_DEV_LEGACY_MEDIA").as_deref() == Ok("1")
            && directory == Path::new("services/cms/data/media")
            && std::env::var("DATABASE_URL").as_deref()
                == Ok("sqlite://services/cms/data/dev.db?mode=rwc"))
        .then(|| PathBuf::from("media"));
        Ok(Self {
            directory,
            legacy_directory,
            http: s3::http_client()?,
            #[cfg(test)]
            _temp: None,
        })
    }

    #[cfg(test)]
    pub fn temporary() -> Self {
        let temp = std::sync::Arc::new(tempfile::tempdir().unwrap());
        Self {
            directory: temp.path().to_owned(),
            legacy_directory: None,
            http: s3::http_client().unwrap(),
            _temp: Some(temp),
        }
    }

    #[cfg(test)]
    pub fn test_directory(&self) -> &std::path::Path {
        &self.directory
    }

    #[cfg(test)]
    pub fn with_legacy_directory(mut self, path: &Path) -> Self {
        self.legacy_directory = Some(path.to_owned());
        self
    }

    fn file_path(&self, key: &str) -> Result<PathBuf> {
        if let Some((id, ext)) = key.split_once('.')
            && id.len() == 32
            && id.bytes().all(|b| b.is_ascii_hexdigit())
            && formats::mime(ext).is_some()
        {
            return Ok(self.directory.join(key));
        }
        Err(Error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "媒体文件记录无效".into(),
        ))
    }

    // Called only after looking up and validating a local UUID key. Both
    // preview and deletion resolve the same file. New writes always use directory.
    async fn existing_local(&self, primary: PathBuf, key: &str, size: usize) -> PathBuf {
        if let Some(dir) = &self.legacy_directory
            && matches!(fs::symlink_metadata(&primary).await, Err(e) if e.kind() == ErrorKind::NotFound)
            && fs::symlink_metadata(dir).await.is_ok_and(|m| m.is_dir())
        {
            let legacy = dir.join(key);
            if fs::symlink_metadata(&legacy)
                .await
                .is_ok_and(|m| m.is_file() && m.len() == size as u64)
            {
                return legacy;
            }
        }
        primary
    }

    async fn stage_local(&self, key: &str, data: &[u8]) -> Result<PendingFile> {
        let file_path = self.file_path(key)?;
        let pending;
        let mut file = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&file_path)
            .await
            .map_err(storage_error)?;
        pending = PendingFile(Some(Location::Local(file_path)));
        let result = async {
            file.write_all(data).await?;
            file.sync_all().await
        }
        .await;
        drop(file);
        result.map_err(storage_error)?;
        Ok(pending)
    }

    // Callers hold the CMS write lock so a whole import uses one destination.
    pub async fn save(
        &self,
        conn: &mut AnyConnection,
        path: &str,
        data: &[u8],
    ) -> Result<PendingFile> {
        if !path.starts_with("public/") || !portable(path) {
            return Err(Error::bad("媒体路径无效"));
        }
        let mime = media_type(path).ok_or_else(|| Error::bad("媒体类型无效"))?;
        let ext = path.rsplit_once('.').unwrap().1.to_ascii_lowercase();
        // Keep the private storage key within the original VARCHAR(40) even
        // for long custom suffixes. The user-facing path retains the suffix.
        let suffix = if ext.len() > 7 { "bin" } else { &ext };
        let key = format!("{}.{suffix}", Uuid::new_v4().simple());
        let settings = Settings::load(conn).await?;
        let pending = match settings.active.as_deref() {
            None => self.stage_local(&key, data).await?,
            Some(id) => {
                let object = settings.object(&self.http, id, &key)?;
                object.put(data, mime).await?;
                PendingFile(Some(Location::S3(Box::new(object))))
            }
        };

        let path_hash = hash(path);
        let inserted =
            sqlx::query("INSERT INTO cms_files (path_hash, source_path, payload) VALUES (?, ?, ?)")
                .bind(&path_hash)
                .bind(path.as_bytes())
                .bind(b"".as_slice())
                .execute(&mut *conn)
                .await;
        if let Err(error) = inserted {
            if error
                .as_database_error()
                .is_some_and(|db| db.is_unique_violation())
            {
                return Err(Error::conflict("相同路径的媒体已存在"));
            }
            return Err(error.into());
        }
        sqlx::query(
            "INSERT INTO cms_media_files (path_hash, file_key, file_size) VALUES (?, ?, ?)",
        )
        .bind(&path_hash)
        .bind(key)
        .bind(data.len() as i64)
        .execute(&mut *conn)
        .await?;
        let digest = checksum(data);
        sqlx::query("INSERT INTO cms_media_integrity(path_hash,digest) VALUES(?,?)")
            .bind(&path_hash)
            .bind(&digest)
            .execute(&mut *conn)
            .await?;
        if let Some(id) = settings.active {
            sqlx::query(
                "INSERT INTO cms_media_s3 (path_hash,profile_id,content_hash) VALUES (?,?,?)",
            )
            .bind(path_hash)
            .bind(id)
            .bind(digest)
            .execute(conn)
            .await?;
        }
        Ok(pending)
    }

    #[cfg(test)]
    pub async fn key(&self, conn: &mut AnyConnection, path: &str) -> Result<Option<String>> {
        Ok(self.lookup(conn, path).await?.map(|file| file.key))
    }

    pub async fn lookup(&self, conn: &mut AnyConnection, path: &str) -> Result<Option<StoredFile>> {
        let row = sqlx::query(
            "SELECT file_key,file_size,profile_id,COALESCE(s.content_hash,i.digest)
            FROM cms_media_files f LEFT JOIN cms_media_s3 s ON f.path_hash=s.path_hash
            LEFT JOIN cms_media_integrity i ON f.path_hash=i.path_hash WHERE f.path_hash=?",
        )
        .bind(hash(path))
        .fetch_optional(&mut *conn)
        .await?;
        let Some(row) = row else {
            return Ok(None);
        };
        let key: String = row.try_get(0)?;
        let size = row.try_get::<i64, _>(1)? as usize;
        let local = self.file_path(&key)?;
        let location = match row.try_get::<Option<String>, _>(2)? {
            Some(id) => {
                let settings = Settings::load(conn).await?;
                Location::S3(Box::new(settings.object(&self.http, &id, &key)?))
            }
            None => Location::Local(self.existing_local(local, &key, size).await),
        };
        Ok(Some(StoredFile {
            key,
            location,
            size,
            digest: row.try_get(3)?,
        }))
    }

    pub async fn read(&self, conn: &mut AnyConnection, path: &str) -> Result<Option<Vec<u8>>> {
        match self.lookup(conn, path).await? {
            Some(file) => file.read().await,
            None => Ok(None),
        }
    }
}
