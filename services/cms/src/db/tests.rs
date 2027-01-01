use super::*;
use crate::{app, cache::Cache, media::MediaStore, package, workspace};
use axum::{body::Body, extract::State, http::Request};
use std::sync::Arc;
use tower::ServiceExt;

fn sqlite(dir: &tempfile::TempDir) -> String {
    let path = dir.path().join("upgrade.db");
    format!(
        "sqlite:{}?mode=rwc",
        crate::public::segment(path.to_str().unwrap())
    )
}

#[tokio::test]
async fn sqlite_auto_creates_directories_and_reopens_without_replacing_data() {
    let dir = tempfile::tempdir().unwrap();
    for (name, options) in [
        ("default", ""),
        ("encoded", "?cache=private"),
        ("create", "?mode=rwc"),
    ] {
        let path = dir.path().join(name).join("中文 站点").join("cms.db");
        let url = format!(
            "sqlite:{}{options}",
            crate::public::segment(path.to_str().unwrap())
        );
        let pool = open(&url).await.unwrap();
        assert!(path.is_file());
        let revision =
            sqlx::query_scalar::<_, String>("SELECT revision FROM cms_revision WHERE singleton=1")
                .fetch_one(&pool)
                .await
                .unwrap();
        pool.close().await;
        let reopened = open(&url).await.unwrap();
        let value =
            sqlx::query_scalar::<_, String>("SELECT revision FROM cms_revision WHERE singleton=1")
                .fetch_one(&reopened)
                .await
                .unwrap();
        assert_eq!(revision, value);
        reopened.close().await;
    }
}

#[tokio::test]
async fn sqlite_auto_create_respects_explicit_modes_and_non_files() {
    let dir = tempfile::tempdir().unwrap();
    let folder = dir.path().join("missing");
    let file = folder.join("cms.db");
    let url = format!("sqlite:{}", crate::public::segment(file.to_str().unwrap()));
    for options in ["?mode=ro", "?mode=rw", "?immutable=1", "?mode=bad"] {
        assert!(open(&format!("{url}{options}")).await.is_err());
        assert!(!folder.exists());
    }
    let memory = open(&format!("{url}?mode=memory")).await.unwrap();
    memory.close().await;
    assert!(!folder.exists());
    std::fs::create_dir_all(&file).unwrap();
    let err = open(&url).await.unwrap_err();
    assert!(err.to_string().contains("目录"));
    assert!(file.is_dir());
}

fn fixture() -> Files {
    let doc = json!({
        "articles": [
            {"id":"one","slug":"first","title":"First","excerpt":"","contentPath":"one.md",
             "publishedAt":"2000-01-01T00:00:00Z","series":"guide"},
            {"id":"two","slug":"hidden","title":"Hidden","excerpt":"","contentPath":"two.md",
             "publishedAt":"2000-01-02T00:00:00Z","draft":true}
        ],
        "pages":[{"id":"p","slug":"info","title":"Info","excerpt":"","contentPath":"info.md",
                  "publishedAt":"2000-01-01T00:00:00Z","draft":true}],
        "extension":{"preserve":true}
    });
    Files::from([
        (
            SETTINGS.into(),
            b"siteTitle: Existing\nsiteDescription: site\n".to_vec(),
        ),
        (DOC.into(), yaml(&doc).unwrap()),
        (FRIENDS.into(), b"links: []\n".to_vec()),
        ("content/posts/one.md".into(), b"original body".to_vec()),
        ("content/posts/two.md".into(), b"unpublished".to_vec()),
        ("content/posts/info.md".into(), b"private page".to_vec()),
    ])
}

fn service(pool: AnyPool, media: MediaStore, token: bool) -> app::App {
    Arc::new(app::Service {
        pool,
        media,
        cache: Cache::new(false, None, 1024).unwrap(),
        token: token.then(|| app::digest("test-only")),
        origins: vec![],
        base_url: None,
    })
}

async fn initialize(state: &app::App, title: &str) -> u16 {
    let data = json!({"siteTitle":title,"author":"owner","email":"site@example.org",
                      "siteUrl":"https://blog.example"});
    let req = Request::post("/api/admin/initialize")
        .header("content-type", "application/json")
        .header("authorization", "Bearer test-only")
        .body(Body::from(data.to_string()))
        .unwrap();
    app::router(state.clone())
        .oneshot(req)
        .await
        .unwrap()
        .status()
        .as_u16()
}

#[tokio::test]
async fn explicit_install_preserves_private_uploads_and_has_only_one_winner() {
    let pool = open("sqlite::memory:").await.unwrap();
    let media = MediaStore::temporary();
    let no_token = service(pool.clone(), media.clone(), false);
    let status = workspace::installation(State(no_token.clone()))
        .await
        .unwrap()
        .0;
    assert_eq!(
        status,
        json!({"database":"SQLite","initialized":false,"setupTokenConfigured":false})
    );
    assert_eq!(initialize(&no_token, "denied").await, 401);
    let path = "public/uploads/private.png";
    {
        let mut conn = pool.acquire().await.unwrap();
        assert_eq!(site_state(&mut conn).await.unwrap(), SiteState::Empty);
        media
            .save(&mut conn, path, b"original")
            .await
            .unwrap()
            .keep();
        assert_eq!(site_state(&mut conn).await.unwrap(), SiteState::MediaOnly);
    }
    let auto = package::import(&pool, &media, fixture(), false, true)
        .await
        .unwrap();
    assert!(!auto.ok);
    let state = service(pool.clone(), media.clone(), true);
    let (a, b) = tokio::join!(initialize(&state, "A"), initialize(&state, "B"));
    assert!(matches!((a, b), (200, 409) | (409, 200)));
    let status = workspace::installation(State(state)).await.unwrap().0;
    assert_eq!(
        status,
        json!({"database":"SQLite","initialized":true,"setupTokenConfigured":true})
    );
    let mut conn = pool.acquire().await.unwrap();
    assert_eq!(
        config(&mut conn, SETTINGS).await.unwrap()["siteTitle"],
        if a == 200 { "A" } else { "B" }
    );
    assert_eq!(
        media.read(&mut conn, path).await.unwrap().unwrap(),
        b"original"
    );
    assert!(crate::media::public_cdn_url(&mut conn, path).await.is_err());
    assert_eq!(
        config(&mut conn, DOC).await.unwrap(),
        json!({"articles":[]})
    );
}

#[tokio::test]
async fn defaults_cannot_publish_a_private_favicon_or_its_alias() {
    let pool = open("sqlite::memory:").await.unwrap();
    let state = service(pool.clone(), MediaStore::temporary(), true);
    let path = "public/favicon.ico";
    state
        .media
        .save(&mut pool.acquire().await.unwrap(), path, b"private")
        .await
        .unwrap()
        .keep();
    assert_eq!(initialize(&state, "site").await, 409);
    let mut tx = pool.begin().await.unwrap();
    crate::media::rename_path(&mut tx, path, "public/renamed.ico")
        .await
        .unwrap();
    tx.commit().await.unwrap();
    assert_eq!(initialize(&state, "site").await, 409);
    let mut conn = pool.acquire().await.unwrap();
    assert!(file(&mut conn, SETTINGS).await.unwrap().is_none());
    assert_eq!(
        state
            .media
            .read(&mut conn, "public/renamed.ico")
            .await
            .unwrap()
            .unwrap(),
        b"private"
    );
}

#[tokio::test]
async fn interrupted_upgrade_rolls_back_then_repairs_legacy_tags_only_once() {
    let dir = tempfile::tempdir().unwrap();
    interrupted_upgrade(&sqlite(&dir)).await;
}

#[tokio::test]
#[ignore = "Requires an empty disposable CMS_TEST_MYSQL_URL database"]
async fn interrupted_upgrade_mysql() {
    let url = std::env::var("CMS_TEST_MYSQL_URL").unwrap();
    let parsed = url::Url::parse(&url).unwrap();
    assert_eq!(parsed.scheme(), "mysql");
    assert!(parsed.path().starts_with("/quillstack_test_"));
    sqlx::any::install_default_drivers();
    let pool = AnyPool::connect(&url).await.unwrap();
    let tables: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM information_schema.tables WHERE table_schema=DATABASE()",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(tables, 0, "MySQL upgrade test needs an empty database");
    pool.close().await;
    interrupted_upgrade(&url).await;
}

async fn interrupted_upgrade(url: &str) {
    let pool = open(url).await.unwrap();
    let mysql = url.starts_with("mysql:");
    let source = fixture();
    package::import(&pool, &MediaStore::temporary(), source.clone(), false, true)
        .await
        .unwrap();
    let mut legacy = document(&source, DOC).unwrap();
    legacy["articles"][1]["tags"] = Value::Null;
    let mut raw = yaml(&legacy).unwrap();
    raw.extend_from_slice(b"# original comment\n");
    save(&mut pool.acquire().await.unwrap(), DOC, &raw)
        .await
        .unwrap();
    sqlx::query("UPDATE cms_options SET payload=? WHERE opt_key='index_schema'")
        .bind(b"1:".as_slice())
        .execute(&pool)
        .await
        .unwrap();
    let before = revision(&mut pool.acquire().await.unwrap()).await.unwrap();
    if mysql {
        // Fail late in the rebuild, after replacing the article indexes. This
        // works without privileged trigger creation on binary-logging servers.
        remove_file(&mut pool.acquire().await.unwrap(), "content/posts/info.md")
            .await
            .unwrap();
    } else {
        sqlx::query(
            "CREATE TRIGGER stop_rebuild BEFORE INSERT ON cms_articles
            BEGIN SELECT RAISE(ABORT, 'interrupted'); END",
        )
        .execute(&pool)
        .await
        .unwrap();
    }
    pool.close().await;
    let error = open(url).await.unwrap_err();
    if mysql {
        assert!(error.1.contains("info.md"));
    } else {
        assert_eq!(error.0, axum::http::StatusCode::INTERNAL_SERVER_ERROR);
    }
    let check = AnyPool::connect(url).await.unwrap();
    let marker: Vec<u8> =
        sqlx::query_scalar("SELECT payload FROM cms_options WHERE opt_key='index_schema'")
            .fetch_one(&check)
            .await
            .unwrap();
    assert_eq!(marker, b"1:");
    assert_eq!(
        revision(&mut check.acquire().await.unwrap()).await.unwrap(),
        before
    );
    assert_eq!(
        file(&mut check.acquire().await.unwrap(), DOC)
            .await
            .unwrap()
            .unwrap(),
        raw
    );
    assert_eq!(
        find(&mut check.acquire().await.unwrap(), "first")
            .await
            .unwrap()["title"],
        "First"
    );
    if mysql {
        let path = "content/posts/info.md";
        save(&mut check.acquire().await.unwrap(), path, &source[path])
            .await
            .unwrap();
    } else {
        sqlx::query("DROP TRIGGER stop_rebuild")
            .execute(&check)
            .await
            .unwrap();
    }
    check.close().await;
    let mut stable = None;
    for _ in 0..2 {
        let pool = open(url).await.unwrap();
        let backups: Vec<Vec<u8>> = sqlx::query_scalar(
            "SELECT payload FROM cms_options WHERE opt_key LIKE 'backup:tags:%'",
        )
        .fetch_all(&pool)
        .await
        .unwrap();
        assert_eq!(backups.as_slice(), std::slice::from_ref(&raw));
        assert_eq!(
            config(&mut pool.acquire().await.unwrap(), DOC)
                .await
                .unwrap(),
            document(&source, DOC).unwrap()
        );
        let version = revision(&mut pool.acquire().await.unwrap()).await.unwrap();
        assert_ne!(version, before);
        assert_eq!(stable.get_or_insert_with(|| version.clone()), &version);
        pool.close().await;
    }
}

#[tokio::test]
async fn current_marker_cannot_hide_missing_projections_or_stale_visibility() {
    let dir = tempfile::tempdir().unwrap();
    let url = sqlite(&dir);
    let mut pool = open(&url).await.unwrap();
    let source = fixture();
    package::import(&pool, &MediaStore::temporary(), source, false, true)
        .await
        .unwrap();
    {
        let mut conn = pool.acquire().await.unwrap();
        let mut item = find(&mut conn, "first").await.unwrap();
        item["title"] = json!("Pending edit");
        manifest::put(&mut conn, 0, &item).await.unwrap();
        // Simulate an incomplete restore, with old child rows still present.
        sqlx::query("PRAGMA foreign_keys=OFF")
            .execute(&mut *conn)
            .await
            .unwrap();
        sqlx::query("DROP TABLE cms_articles")
            .execute(&mut *conn)
            .await
            .unwrap();
    }
    for damage in [
        None,
        Some("DELETE FROM cms_routes"),
        Some("UPDATE cms_articles SET is_draft=0"),
        Some("UPDATE cms_pages SET visible_ms=0"),
        Some("DELETE FROM cms_media WHERE owner_key='friends'"),
    ] {
        if let Some(query) = damage {
            sqlx::query(query).execute(&pool).await.unwrap();
        }
        let previous = revision(&mut pool.acquire().await.unwrap()).await.unwrap();
        pool.close().await;
        pool = open(&url).await.unwrap();
        let mut conn = pool.acquire().await.unwrap();
        assert_ne!(revision(&mut conn).await.unwrap(), previous);
        assert!(indexes_complete(&mut conn).await.unwrap());
        assert_eq!(
            find(&mut conn, "first").await.unwrap()["title"],
            "Pending edit"
        );
        assert_eq!(
            archive(&mut conn, Utc::now().timestamp_millis())
                .await
                .unwrap()
                .len(),
            1
        );
        assert!(
            crate::pages::cards(&mut conn, false)
                .await
                .unwrap()
                .is_empty()
        );
    }
    pool.close().await;
}

#[tokio::test]
async fn incomplete_restore_and_newer_indexes_are_never_seeded_or_downgraded() {
    let dir = tempfile::tempdir().unwrap();
    let url = sqlite(&dir);
    let pool = open(&url).await.unwrap();
    package::import(&pool, &MediaStore::temporary(), fixture(), false, true)
        .await
        .unwrap();
    let newer = format!("{}:", INDEX_VERSION + 1).into_bytes();
    sqlx::query("UPDATE cms_options SET payload=? WHERE opt_key='index_schema'")
        .bind(&newer)
        .execute(&pool)
        .await
        .unwrap();
    let previous = revision(&mut pool.acquire().await.unwrap()).await.unwrap();
    assert!(open(&url).await.unwrap_err().1.contains("更新版本"));
    let marker: Vec<u8> =
        sqlx::query_scalar("SELECT payload FROM cms_options WHERE opt_key='index_schema'")
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(marker, newer);
    sqlx::query("DELETE FROM cms_options WHERE opt_key='index_schema'")
        .execute(&pool)
        .await
        .unwrap();
    remove_file(&mut pool.acquire().await.unwrap(), SETTINGS)
        .await
        .unwrap();
    assert!(open(&url).await.unwrap_err().1.contains("不完整"));
    sqlx::query("DELETE FROM cms_files")
        .execute(&pool)
        .await
        .unwrap();
    assert!(open(&url).await.unwrap_err().1.contains("不完整"));
    assert!(
        can_initialize(&mut pool.acquire().await.unwrap())
            .await
            .is_err()
    );
    assert_eq!(
        revision(&mut pool.acquire().await.unwrap()).await.unwrap(),
        previous
    );
    assert_eq!(
        find(&mut pool.acquire().await.unwrap(), "first")
            .await
            .unwrap()["title"],
        "First"
    );
    pool.close().await;
}
