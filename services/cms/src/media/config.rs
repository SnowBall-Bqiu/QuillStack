use super::{
    Location, StoredFile, migration,
    s3::{Object, Target},
};
use crate::{
    app::{App, Error, Result},
    db,
    site::hash,
};
use axum::{
    Json, Router,
    extract::State,
    http::StatusCode,
    routing::{get, post},
};
use chrono::Utc;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::{AnyConnection, Row};

pub fn admin_router() -> Router<App> {
    Router::new()
        .route("/media/storage", get(status).put(save))
        .route("/media/storage/test", post(test))
        .route("/media/storage/migrate", post(migrate))
}

#[derive(Deserialize, Serialize)]
struct Profile {
    id: String,
    target: Target,
    secret: String,
}

#[derive(Default, Deserialize, Serialize)]
pub(super) struct Settings {
    pub revision: String,
    pub active: Option<String>,
    profiles: Vec<Profile>,
    pub migration: migration::Progress,
}

#[derive(Deserialize)]
struct Input {
    #[serde(flatten)]
    target: Target,
    #[serde(default, rename = "secretAccessKey")]
    secret: String,
}

#[derive(Deserialize)]
struct Change {
    revision: String,
    mode: String,
    s3: Option<Input>,
    #[serde(default)]
    migrate: bool,
}

#[derive(Deserialize)]
struct Test {
    s3: Input,
}

#[derive(Deserialize)]
struct Migrate {
    revision: String,
}

impl Settings {
    pub async fn load(conn: &mut AnyConnection) -> Result<Self> {
        let bytes: Option<Vec<u8>> =
            sqlx::query_scalar("SELECT payload FROM cms_options WHERE opt_key='media_storage'")
                .fetch_optional(conn)
                .await?;
        match bytes {
            None => Ok(Self {
                revision: "0".into(),
                ..Self::default()
            }),
            Some(data) => serde_json::from_slice(&data).map_err(|_| {
                Error(
                    StatusCode::INTERNAL_SERVER_ERROR,
                    "无法读取媒体存储配置".into(),
                )
            }),
        }
    }

    pub async fn persist(&self, conn: &mut AnyConnection) -> Result<()> {
        sqlx::query("DELETE FROM cms_options WHERE opt_key='media_storage'")
            .execute(&mut *conn)
            .await?;
        sqlx::query("INSERT INTO cms_options(opt_key,payload) VALUES ('media_storage',?)")
            .bind(serde_json::to_vec(self)?)
            .execute(conn)
            .await?;
        Ok(())
    }

    fn profile(&self, id: &str) -> Result<&Profile> {
        self.profiles.iter().find(|p| p.id == id).ok_or_else(|| {
            Error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "找不到文件对应的存储配置".into(),
            )
        })
    }

    pub fn object(&self, http: &reqwest::Client, id: &str, key: &str) -> Result<Object> {
        let profile = self.profile(id)?;
        Object::new(http, &profile.target, &profile.secret, key)
    }

    fn check_change(&self, revision: &str) -> Result<()> {
        if revision != self.revision {
            return Err(Error::conflict("存储配置已更新，请重新读取后再保存"));
        }
        if self.migration.running() {
            return Err(Error::conflict("正在迁回文件，请等待任务完成"));
        }
        Ok(())
    }

    async fn verify(&self, app: &App, input: Input) -> Result<Profile> {
        let Input {
            mut target,
            mut secret,
        } = input;
        target.normalize()?;
        let previous = self
            .profiles
            .iter()
            .find(|p| p.target.same_location(&target));
        // Older clients omit the field. An explicit empty string disables CDN.
        if target.cdn_url.is_none() {
            target.cdn_url = previous.and_then(|p| p.target.cdn_url.clone());
        }
        if secret.is_empty() {
            let original = previous
                .filter(|p| p.target.access_key_id == target.access_key_id)
                .ok_or_else(|| {
                    Error::bad("新存储位置或新的 Access Key ID 需要填写 Secret Access Key")
                })?;
            secret.clone_from(&original.secret);
        }
        if secret.trim().is_empty() || secret.len() > 4096 || secret.chars().any(char::is_control) {
            return Err(Error::bad("S3 Secret Access Key 无效"));
        }
        Object::probe(&app.media.http, &target, &secret).await?;
        if let Some(old) = previous
            && (old.target.access_key_id != target.access_key_id
                || old.secret != secret
                || old.target.region != target.region)
        {
            verify_existing_object(app, &old.id, &target, &secret).await?;
        }
        // Credential rotation keeps the same profile. A different bucket or
        // prefix gets its own profile so existing objects remain addressable.
        let id = previous.map_or_else(db::new_version, |p| p.id.clone());
        Ok(Profile { id, target, secret })
    }
}

// A probe only establishes access to an object created by the new identity.
// Check an existing object as well before replacing a profile used by old
// uploads. Pick the smallest one and release the database connection before I/O.
async fn verify_existing_object(
    app: &App,
    profile: &str,
    target: &Target,
    secret: &str,
) -> Result<()> {
    let sample = sqlx::query_as::<_, (String, i64, Option<String>)>(
        "SELECT f.file_key, f.file_size, COALESCE(s.content_hash,i.digest)
         FROM cms_media_s3 s JOIN cms_media_files f ON s.path_hash=f.path_hash
         LEFT JOIN cms_media_integrity i ON i.path_hash=f.path_hash
         WHERE s.profile_id=? ORDER BY f.file_size, f.file_key LIMIT 1",
    )
    .bind(profile)
    .fetch_optional(&app.pool)
    .await?;
    let Some((key, size, digest)) = sample else {
        return Ok(());
    };
    app.media.file_path(&key)?;
    let object = Object::new(&app.media.http, target, secret, &key)?;
    let file = StoredFile {
        key,
        size: usize::try_from(size).map_err(|_| Error::bad("媒体文件大小记录无效"))?,
        digest,
        location: Location::S3(Box::new(object)),
    };
    match file.read().await {
        Ok(Some(_)) => Ok(()),
        Ok(None) => Err(Error(
            StatusCode::BAD_GATEWAY,
            "找不到原有 S3 文件，已保留旧配置".into(),
        )),
        Err(err) => Err(Error(
            err.0,
            format!("原有 S3 文件校验失败，已保留旧配置。{err}"),
        )),
    }
}

// Resolve visibility and location together, before returning a redirect or
// consulting the byte cache. Only S3 images need the private profile lookup.
pub(crate) async fn public_cdn_url(conn: &mut AnyConnection, path: &str) -> Result<Option<String>> {
    let row = sqlx::query(
        "SELECT s.profile_id,f.file_key FROM cms_media m
        JOIN cms_media_files f ON f.path_hash=m.asset_key
        LEFT JOIN cms_media_s3 s ON s.path_hash=f.path_hash
        WHERE m.asset_key=? AND m.visible_ms<=? LIMIT 1",
    )
    .bind(hash(path))
    .bind(Utc::now().timestamp_millis())
    .fetch_optional(&mut *conn)
    .await?
    .ok_or_else(Error::missing)?;
    let Some(id) = row.try_get::<Option<String>, _>(0)? else {
        return Ok(None);
    };
    let settings = Settings::load(conn).await?;
    let key: String = row.try_get(1)?;
    Ok(settings.profile(&id)?.target.cdn_object_url(&key))
}

async fn status(State(app): State<App>) -> Result<Json<Value>> {
    let mut tx = app.pool.begin().await?;
    let settings = Settings::load(&mut tx).await?;
    let stats = sqlx::query(
        "SELECT COUNT(*), CAST(COALESCE(SUM(file_size),0) AS SIGNED)
        FROM cms_media_s3 s JOIN cms_media_files f ON s.path_hash=f.path_hash",
    )
    .fetch_one(&mut *tx)
    .await?;
    let profiles: Vec<_> = settings
        .profiles
        .iter()
        .map(|p| {
            let mut target = json!(p.target);
            target["id"] = json!(p.id);
            target["hasSecret"] = json!(!p.secret.is_empty());
            target
        })
        .collect();
    Ok(Json(json!({
        "mode": if settings.active.is_some() {"s3"} else {"local"},
        "directory": app.media.directory,
        "revision": settings.revision,
        "profileId": settings.active,
        "profiles": profiles,
        "remoteCount": stats.try_get::<i64,_>(0)?,
        "remoteBytes": stats.try_get::<i64,_>(1)?,
        "migration": settings.migration.status(),
    })))
}

async fn test(State(app): State<App>, Json(input): Json<Test>) -> Result<Json<Value>> {
    let settings = Settings::load(&mut *app.pool.acquire().await?).await?;
    settings.verify(&app, input.s3).await?;
    Ok(Json(json!({"ok":true})))
}

async fn save(State(app): State<App>, Json(change): Json<Change>) -> Result<Json<Value>> {
    // Test outside the write transaction. Recheck the revision after the
    // network round trip before applying any change.
    let profile = match (change.mode.as_str(), change.s3) {
        ("local", None) => None,
        ("s3", Some(input)) if !change.migrate => {
            let settings = Settings::load(&mut *app.pool.acquire().await?).await?;
            settings.check_change(&change.revision)?;
            Some(settings.verify(&app, input).await?)
        }
        _ => return Err(Error::bad("请选择本地目录或填写完整的 S3 配置")),
    };
    apply(app, change.revision, profile, change.migrate, false).await
}

async fn migrate(State(app): State<App>, Json(input): Json<Migrate>) -> Result<Json<Value>> {
    apply(app, input.revision, None, true, true).await
}

async fn apply(
    app: App,
    revision: String,
    profile: Option<Profile>,
    migrate: bool,
    migration_only: bool,
) -> Result<Json<Value>> {
    let mut tx = app.pool.begin().await?;
    db::lock(&mut tx).await?;
    let mut settings = Settings::load(&mut tx).await?;
    settings.check_change(&revision)?;
    if migration_only && settings.active.is_some() {
        return Err(Error::conflict("请先切换到本地存储"));
    }
    settings.active = profile.as_ref().map(|p| p.id.clone());
    if let Some(profile) = profile {
        settings.profiles.retain(|p| p.id != profile.id);
        settings.profiles.insert(0, profile);
    }
    let paths = if migrate {
        sqlx::query_scalar::<_, Vec<u8>>(
            "SELECT source_path FROM cms_files f JOIN cms_media_s3 s ON s.path_hash=f.path_hash",
        )
        .fetch_all(&mut *tx)
        .await?
    } else {
        Vec::new()
    };
    settings.migration = migration::Progress::new(paths.len());
    settings.revision = db::new_version();
    settings.persist(&mut tx).await?;
    tx.commit().await?;
    if !paths.is_empty() {
        tokio::spawn(migration::run(app.clone(), settings.revision, paths));
    }
    status(State(app)).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{app::Service, cache::Cache, media::MediaStore};
    use axum::{
        body::Bytes,
        http::{Method, Uri},
    };
    use std::{
        collections::HashMap,
        sync::{Arc, Mutex},
    };

    const PATH: &str = "public/uploads/retained.png";

    async fn fixture() -> (App, String) {
        let objects = Arc::new(Mutex::new(HashMap::<String, Bytes>::new()));
        let bucket = Router::new().fallback(move |method: Method, uri: Uri, bytes: Bytes| {
            let objects = objects.clone();
            async move {
                let mut files = objects.lock().unwrap();
                // This identity owns its own probe, but cannot read older objects.
                if method == Method::GET
                    && uri.path().starts_with("/assets/old/")
                    && !uri.path().contains("quillstack-test-")
                    && uri.query().unwrap_or_default().contains("restricted")
                {
                    return (StatusCode::FORBIDDEN, Bytes::new());
                }
                match method {
                    Method::PUT => {
                        files.insert(uri.path().into(), bytes);
                    }
                    Method::DELETE => {
                        files.remove(uri.path());
                    }
                    Method::GET => {
                        return files
                            .get(uri.path())
                            .map(|data| (StatusCode::OK, data.clone()))
                            .unwrap_or((StatusCode::NOT_FOUND, Bytes::new()));
                    }
                    _ => panic!("unexpected S3 operation"),
                }
                (StatusCode::OK, Bytes::new())
            }
        });
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let endpoint = format!("http://{}", listener.local_addr().unwrap());
        tokio::spawn(async move { axum::serve(listener, bucket).await.unwrap() });
        let app = Arc::new(Service {
            pool: db::open("sqlite::memory:").await.unwrap(),
            media: MediaStore::temporary(),
            cache: Cache::new(false, None, 1024).unwrap(),
            token: None,
            origins: vec![],
            base_url: None,
        });
        let _ = configure(&app, &endpoint, "0", "original", "old")
            .await
            .unwrap();
        let mut tx = app.pool.begin().await.unwrap();
        app.media
            .save(&mut tx, PATH, b"original")
            .await
            .unwrap()
            .keep();
        tx.commit().await.unwrap();
        (app, endpoint)
    }

    async fn configure(
        app: &App,
        endpoint: &str,
        revision: &str,
        access: &str,
        prefix: &str,
    ) -> Result<Json<Value>> {
        let input = json!({
            "revision": revision, "mode": "s3",
            "s3": { "endpoint": endpoint, "bucket": "assets", "prefix": prefix,
                "region": "us-east-1", "pathStyle": true, "accessKeyId": access,
                "secretAccessKey": "fixture-secret" }
        });
        save(
            State(app.clone()),
            Json(serde_json::from_value(input).unwrap()),
        )
        .await
    }

    #[tokio::test]
    async fn rotating_keys_checks_existing_objects_and_preserves_the_previous_access_on_failure() {
        let (app, endpoint) = fixture().await;
        let Json(initial) = status(State(app.clone())).await.unwrap();
        let revision = initial["revision"].as_str().unwrap();
        let denied = configure(&app, &endpoint, revision, "restricted", "old")
            .await
            .unwrap_err();
        assert_eq!(denied.0, StatusCode::BAD_GATEWAY);
        assert!(!denied.1.contains("fixture-secret"));
        assert_eq!(status(State(app.clone())).await.unwrap().0, initial);
        let Json(rotated) = configure(&app, &endpoint, revision, "replacement", "old")
            .await
            .unwrap();
        assert_eq!(rotated["profileId"], initial["profileId"]);
        let Json(fresh) = configure(
            &app,
            &endpoint,
            rotated["revision"].as_str().unwrap(),
            "restricted",
            "new",
        )
        .await
        .unwrap();
        assert_ne!(fresh["profileId"], initial["profileId"]);
        assert_eq!(
            app.media
                .read(&mut app.pool.acquire().await.unwrap(), PATH)
                .await
                .unwrap()
                .unwrap(),
            b"original"
        );
    }

    #[tokio::test]
    async fn expired_migration_cannot_resume_writes_until_a_new_job_is_started() {
        use tokio::time::{Duration, sleep, timeout};
        let (app, _) = fixture().await;
        let mut tx = app.pool.begin().await.unwrap();
        let mut suspended = Settings::load(&mut tx).await.unwrap();
        suspended.active = None;
        suspended.migration = serde_json::from_value(json!({
            "total": 1, "completed": 0, "failed": 0, "expires": 0
        }))
        .unwrap();
        suspended.persist(&mut tx).await.unwrap();
        tx.commit().await.unwrap();
        migration::run(
            app.clone(),
            suspended.revision.clone(),
            vec![PATH.as_bytes().to_vec()],
        )
        .await;
        let Json(stale) = status(State(app.clone())).await.unwrap();
        assert_eq!(stale["remoteCount"], 1);
        assert_eq!(stale["migration"]["running"], false);
        assert!(stale["migration"]["error"].is_string());
        assert_eq!(
            std::fs::read_dir(app.media.test_directory())
                .unwrap()
                .count(),
            0
        );

        let Json(started) = migrate(
            State(app.clone()),
            Json(Migrate {
                revision: suspended.revision,
            }),
        )
        .await
        .unwrap();
        assert_ne!(started["revision"], stale["revision"]);
        let done = timeout(Duration::from_secs(5), async {
            loop {
                let Json(current) = status(State(app.clone())).await.unwrap();
                if current["migration"]["running"] == false {
                    return current;
                }
                sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .unwrap();
        assert_eq!(done["remoteCount"], 0);
        assert_eq!(done["migration"]["completed"], 1);
        assert_eq!(
            app.media
                .read(&mut app.pool.acquire().await.unwrap(), PATH)
                .await
                .unwrap()
                .unwrap(),
            b"original"
        );
    }
}
