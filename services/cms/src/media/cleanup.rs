//! Removing a library entry and scheduling cleanup form one transaction.
//! The durable task records the storage location and immutable key. A later
//! upload under the same public URL never becomes the target of a retry.
use super::{Location, Settings, StoredFile, hash};
use crate::{
    app::{App, Error, Result},
    db,
};
use axum::http::StatusCode;
use serde::{Deserialize, Serialize};
use sqlx::AnyConnection;
use std::path::{Path, PathBuf};

#[derive(Serialize, Deserialize)]
struct Job {
    path: String,
    size: usize,
    profile: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    local_root: Option<String>,
    digest: Option<String>,
    name: Option<Vec<u8>>,
    aliases: Vec<Vec<u8>>,
}

async fn directory_id(path: &Path) -> Result<String> {
    let root = tokio::fs::canonicalize(path)
        .await
        .map_err(super::storage_error)?;
    Ok(super::checksum(root.as_os_str().as_encoded_bytes()))
}

pub(crate) async fn schedule(
    conn: &mut AnyConnection,
    path: &str,
    file: &StoredFile,
) -> Result<String> {
    let id = hash(path);
    let job = Job {
        path: path.into(),
        size: file.size,
        digest: file.digest.clone(),
        local_root: match &file.location {
            Location::Local(path) => {
                Some(directory_id(path.parent().ok_or_else(|| Error::bad("媒体目录无效"))?).await?)
            }
            Location::S3(_) => None,
        },
        profile: sqlx::query_scalar("SELECT profile_id FROM cms_media_s3 WHERE path_hash=?")
            .bind(&id)
            .fetch_optional(&mut *conn)
            .await?,
        name: sqlx::query_scalar("SELECT display_name FROM cms_media_names WHERE path_hash=?")
            .bind(&id)
            .fetch_optional(&mut *conn)
            .await?,
        aliases: sqlx::query_scalar("SELECT alias_path FROM cms_media_aliases WHERE target_hash=?")
            .bind(&id)
            .fetch_all(&mut *conn)
            .await?,
    };
    sqlx::query("INSERT INTO cms_media_cleanup(file_key,payload,attempts) VALUES(?,?,0)")
        .bind(&file.key)
        .bind(serde_json::to_vec(&job)?)
        .execute(&mut *conn)
        .await?;
    db::remove_file(conn, path).await?;
    Ok(file.key.clone())
}

impl Job {
    async fn local_path(&self, app: &App, key: &str, primary: PathBuf) -> Result<PathBuf> {
        let Some(root) = self.local_root.as_deref() else {
            // An old job has no evidence that a fallback copy was its
            // original target. It may already have removed the primary file.
            if app
                .media
                .existing_local(primary.clone(), key, self.size)
                .await
                != primary
            {
                return Err(Error::conflict(
                    "旧清理任务无法确认原媒体目录，已保留旧目录文件",
                ));
            }
            return Ok(primary);
        };
        // Replaying an already completed unlink must never fall through to
        // another copy in the legacy directory, even if both are identical.
        if directory_id(&app.media.directory).await? == root {
            return Ok(primary);
        }
        if let Some(legacy) = &app.media.legacy_directory
            && tokio::fs::symlink_metadata(legacy)
                .await
                .is_ok_and(|m| m.is_dir())
            && directory_id(legacy).await? == root
        {
            return Ok(legacy.join(key));
        }
        Err(Error::conflict(
            "清理任务的原媒体目录不可用，请检查存储挂载",
        ))
    }

    // Preserve the previous API for an explicit permission denial, only when
    // the original can be read back. Never replace an intervening upload.
    async fn restore(&self, conn: &mut AnyConnection, key: &str) -> Result<()> {
        db::lock(conn).await?;
        let id = hash(&self.path);
        for path in
            std::iter::once(self.path.as_bytes()).chain(self.aliases.iter().map(Vec::as_slice))
        {
            let path = std::str::from_utf8(path).map_err(|_| Error::bad("旧路径编码错误"))?;
            let occupied: i64 =
                sqlx::query_scalar("SELECT COUNT(*) FROM cms_media_aliases WHERE alias_hash=?")
                    .bind(hash(path))
                    .fetch_one(&mut *conn)
                    .await?;
            if occupied != 0 || db::file(conn, path).await?.is_some() {
                return Err(Error::conflict("媒体路径已被占用，旧对象保留在待清理列表"));
            }
        }
        sqlx::query("INSERT INTO cms_files(path_hash,source_path,payload) VALUES(?,?,?)")
            .bind(&id)
            .bind(self.path.as_bytes())
            .bind(b"".as_slice())
            .execute(&mut *conn)
            .await?;
        sqlx::query("INSERT INTO cms_media_files(path_hash,file_key,file_size) VALUES(?,?,?)")
            .bind(&id)
            .bind(key)
            .bind(self.size as i64)
            .execute(&mut *conn)
            .await?;
        if let Some(profile) = &self.profile {
            sqlx::query(
                "INSERT INTO cms_media_s3(path_hash,profile_id,content_hash) VALUES(?,?,?)",
            )
            .bind(&id)
            .bind(profile)
            .bind(self.digest.as_deref())
            .execute(&mut *conn)
            .await?;
        }
        if let Some(digest) = &self.digest {
            sqlx::query("INSERT INTO cms_media_integrity(path_hash,digest) VALUES(?,?)")
                .bind(&id)
                .bind(digest)
                .execute(&mut *conn)
                .await?;
        }
        if let Some(name) = &self.name {
            sqlx::query("INSERT INTO cms_media_names(path_hash,display_name) VALUES(?,?)")
                .bind(&id)
                .bind(name)
                .execute(&mut *conn)
                .await?;
        }
        for bytes in &self.aliases {
            let alias = std::str::from_utf8(bytes).map_err(|_| Error::bad("旧路径编码错误"))?;
            sqlx::query(
                "INSERT INTO cms_media_aliases(alias_hash,alias_path,target_hash) VALUES(?,?,?)",
            )
            .bind(hash(alias))
            .bind(bytes)
            .bind(&id)
            .execute(&mut *conn)
            .await?;
        }
        Ok(())
    }
}

pub(crate) async fn finish(app: &App, key: &str, interactive: bool) -> Result<()> {
    // This transaction only serializes consumers of the already committed
    // job. Even a failed acknowledgement leaves an idempotent retry.
    let mut tx = app.pool.begin().await?;
    if sqlx::query("UPDATE cms_media_cleanup SET attempts=attempts+1 WHERE file_key=?")
        .bind(key)
        .execute(&mut *tx)
        .await?
        .rows_affected()
        == 0
    {
        return Ok(());
    }
    let payload: Vec<u8> =
        sqlx::query_scalar("SELECT payload FROM cms_media_cleanup WHERE file_key=?")
            .bind(key)
            .fetch_one(&mut *tx)
            .await?;
    let job: Job = serde_json::from_slice(&payload)?;
    let in_use: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM cms_media_files WHERE file_key=?")
        .bind(key)
        .fetch_one(&mut *tx)
        .await?;
    if in_use != 0 {
        return Err(Error::conflict("文件仍在使用，已停止清理"));
    }
    let local = app.media.file_path(key)?;
    let mut refused = false;
    if let Some(profile) = job.profile.as_deref() {
        let object = Settings::load(&mut tx)
            .await?
            .object(&app.media.http, profile, key)?;
        if !object.try_delete().await? {
            let file = StoredFile {
                key: key.into(),
                size: job.size,
                digest: job.digest.clone(),
                location: Location::S3(Box::new(object)),
            };
            if interactive && file.read().await?.is_some() {
                job.restore(&mut tx, key).await?;
                refused = true;
            } else {
                return Err(Error(
                    StatusCode::BAD_GATEWAY,
                    "S3 拒绝删除，已保留待清理记录".into(),
                ));
            }
        }
    } else {
        let path = job.local_path(app, key, local).await?;
        if tokio::fs::symlink_metadata(&path)
            .await
            .is_ok_and(|m| !m.is_file() || m.len() != job.size as u64)
        {
            return Err(Error::conflict("待清理的本地文件已变化，请检查存储目录"));
        }
        let file = StoredFile {
            key: key.into(),
            size: job.size,
            digest: job.digest.clone(),
            location: Location::Local(path.clone()),
        };
        if file.read().await?.is_some()
            && let Err(error) = tokio::fs::remove_file(path).await
            && error.kind() != std::io::ErrorKind::NotFound
        {
            return Err(super::storage_error(error));
        }
    }
    sqlx::query("DELETE FROM cms_media_cleanup WHERE file_key=?")
        .bind(key)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    if refused {
        return Err(Error(
            StatusCode::BAD_GATEWAY,
            "S3 拒绝删除，原件已核对并保留。请检查权限。".into(),
        ));
    }
    Ok(())
}

pub(crate) fn start(app: App) {
    tokio::spawn(async move {
        let mut interval = tokio::time::interval(std::time::Duration::from_secs(60));
        loop {
            interval.tick().await;
            let jobs = sqlx::query_scalar::<_, String>(
                "SELECT file_key FROM cms_media_cleanup ORDER BY attempts,file_key",
            )
            .fetch_all(&app.pool)
            .await;
            match jobs {
                Ok(keys) => {
                    for key in keys {
                        if let Err(e) = finish(&app, &key, false).await {
                            eprintln!("媒体清理暂未完成，将重试。{e}");
                        }
                    }
                }
                Err(_) => eprintln!("暂时无法读取媒体清理队列，将重试。"),
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{app::Service, cache::Cache, media::MediaStore};
    use std::sync::Arc;

    fn state(pool: sqlx::AnyPool, media: MediaStore) -> App {
        Arc::new(Service {
            pool,
            media,
            token: None,
            origins: vec![],
            base_url: None,
            cache: Cache::new(false, None, 1024).unwrap(),
        })
    }

    async fn pending(app: &App) -> String {
        let mut tx = app.pool.begin().await.unwrap();
        let path = "public/uploads/example.png";
        app.media
            .save(&mut tx, path, b"original")
            .await
            .unwrap()
            .keep();
        let file = app.media.lookup(&mut tx, path).await.unwrap().unwrap();
        let key = schedule(&mut tx, path, &file).await.unwrap();
        tx.commit().await.unwrap();
        key
    }

    #[tokio::test]
    async fn retry_after_unlink_does_not_delete_the_legacy_copy() {
        let old = MediaStore::temporary();
        let app = state(
            db::open("sqlite::memory:").await.unwrap(),
            MediaStore::temporary().with_legacy_directory(old.test_directory()),
        );
        let key = pending(&app).await;
        let backup = old.test_directory().join(&key);
        std::fs::write(&backup, b"original").unwrap();
        // The process stopped after unlinking the primary file, before
        // committing the removal of the cleanup job.
        std::fs::remove_file(app.media.test_directory().join(&key)).unwrap();
        finish(&app, &key, false).await.unwrap();
        assert_eq!(std::fs::read(backup).unwrap(), b"original");
        let jobs: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM cms_media_cleanup")
            .fetch_one(&app.pool)
            .await
            .unwrap();
        assert_eq!(jobs, 0);
    }

    #[tokio::test]
    async fn a_changed_media_directory_cannot_consume_another_directorys_job() {
        let app = state(
            db::open("sqlite::memory:").await.unwrap(),
            MediaStore::temporary(),
        );
        let key = pending(&app).await;
        let moved = state(app.pool.clone(), MediaStore::temporary());
        let other = moved.media.test_directory().join(&key);
        std::fs::write(&other, b"new data").unwrap();
        assert!(finish(&moved, &key, false).await.is_err());
        assert_eq!(std::fs::read(&other).unwrap(), b"new data");
        let original = app.media.test_directory().join(&key);
        assert_eq!(std::fs::read(&original).unwrap(), b"original");
        finish(&app, &key, false).await.unwrap();
        assert!(!original.exists());
        assert!(other.is_file());
    }

    #[tokio::test]
    async fn legacy_cleanup_records_still_check_integrity_before_unlink() {
        let old = MediaStore::temporary();
        let app = state(
            db::open("sqlite::memory:").await.unwrap(),
            MediaStore::temporary().with_legacy_directory(old.test_directory()),
        );
        let key = pending(&app).await;
        let bytes: Vec<u8> = sqlx::query_scalar("SELECT payload FROM cms_media_cleanup")
            .fetch_one(&app.pool)
            .await
            .unwrap();
        let mut legacy: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        legacy.as_object_mut().unwrap().remove("local_root");
        sqlx::query("UPDATE cms_media_cleanup SET payload=?")
            .bind(serde_json::to_vec(&legacy).unwrap())
            .execute(&app.pool)
            .await
            .unwrap();
        let file = app.media.test_directory().join(&key);
        std::fs::write(&file, b"new data").unwrap();
        assert!(finish(&app, &key, false).await.is_err());
        assert_eq!(std::fs::read(&file).unwrap(), b"new data");
        let backup = old.test_directory().join(&key);
        std::fs::write(&backup, b"original").unwrap();
        std::fs::remove_file(&file).unwrap();
        assert!(finish(&app, &key, false).await.is_err());
        assert_eq!(std::fs::read(&backup).unwrap(), b"original");
        std::fs::write(&file, b"original").unwrap();
        finish(&app, &key, false).await.unwrap();
        assert!(!file.exists());
        assert!(backup.exists());
    }
}
