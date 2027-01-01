use super::{app::*, cache::Cache, db, media::MediaStore, package, site::*};
use axum::{
    Router,
    body::{Body, to_bytes},
    http::Request,
};
use serde_json::{Value, json};
use std::{
    io::{Cursor, Read},
    sync::Arc,
};
use tower::ServiceExt;

mod appearance;
mod authoring;
mod config_versions;
mod media_names;
mod media_preferences;
mod media_references;
mod series;
mod storage;

#[tokio::test]
async fn jpeg_upload_accepts_encoded_filenames_and_checks_the_header() {
    let app = service(db::open("sqlite::memory:").await.unwrap());
    let jpeg = b"\xff\xd8\xff\xe0\x00\x10JFIF\x00";
    for extension in ["jpg", "JPEG"] {
        let name = crate::public::segment(&format!("全景照片 01&02.{extension}"));
        let path = format!("/api/admin/uploads?name={name}");
        let raw = call(&app, "POST", &path, true, jpeg.to_vec(), 200).await;
        let saved: Value = serde_json::from_slice(&raw).unwrap();
        let url = field(&saved, "url");
        assert!(url.ends_with(".jpg"));
        let list = api(&app, "GET", "/api/admin/media/library", Value::Null, 200).await;
        let item = list
            .as_array()
            .unwrap()
            .iter()
            .find(|item| item["url"] == url)
            .unwrap();
        assert_eq!(item["name"], format!("全景照片 01&02.{extension}"));
        let preview = format!("/api/admin/media?path={url}");
        assert_eq!(call(&app, "GET", &preview, true, vec![], 200).await, jpeg);
        call(
            &app,
            "POST",
            &path,
            true,
            b"\x89PNG\r\n\x1a\n".to_vec(),
            400,
        )
        .await;
    }
}

#[tokio::test]
async fn upload_display_names_are_private_safe_basenames() {
    let app = service(db::open("sqlite::memory:").await.unwrap());
    let library = "/api/admin/media/library";
    call(&app, "GET", library, false, vec![], 401).await;
    for (name, expected) in [
        (r"C:\private\工作/相册\猫咪 图.png", Some("猫咪 图.png")),
        ("../../照片.png", Some("照片.png")),
        ("bad\r\nname.png", None),
        ("bad\u{202e}name.png", None),
        ("bad:name.png", None),
        ("CON.png", None),
        (".png", None),
    ] {
        let input = format!("/api/admin/uploads?name={}", crate::public::segment(name));
        let raw = call(
            &app,
            "POST",
            &input,
            true,
            b"\x89PNG\r\n\x1a\n".to_vec(),
            200,
        )
        .await;
        let saved: Value = serde_json::from_slice(&raw).unwrap();
        let url = field(&saved, "url");
        let id = url
            .strip_prefix("/uploads/")
            .unwrap()
            .strip_suffix(".png")
            .unwrap();
        assert_eq!(id.len(), 32);
        assert!(id.bytes().all(|b| b.is_ascii_hexdigit()));
        let list = api(&app, "GET", library, Value::Null, 200).await;
        let item = list
            .as_array()
            .unwrap()
            .iter()
            .find(|item| item["url"] == url)
            .unwrap();
        assert_eq!(item.get("name").and_then(Value::as_str), expected);
    }
}

async fn workspace(database: &str) {
    let pool = db::open(database).await.unwrap();
    let media = MediaStore::temporary();
    let app = service_with_media(pool.clone(), media.clone());
    let setup = json!({"siteTitle":"新站","author":"作者","description":"站点说明","email":"hello@example.org","siteUrl":"https://example.org"});
    let status = api(&app, "GET", "/api/public/installation", Value::Null, 200).await;
    assert_eq!(status["initialized"], false);
    api(&app, "POST", "/api/admin/initialize", setup.clone(), 200).await;
    api(&app, "POST", "/api/admin/initialize", setup, 409).await;
    for (enabled, mode) in [(false, "off"), (true, "memory")] {
        let cache = api(
            &app,
            "PUT",
            "/api/admin/cache",
            json!({"enabled":enabled}),
            200,
        )
        .await;
        assert_eq!(cache["mode"], mode);
        assert_eq!(
            crate::workspace::cache_enabled(&mut pool.acquire().await.unwrap())
                .await
                .unwrap(),
            Some(enabled)
        );
    }
    let asset: Value = serde_json::from_slice(
        &call(
            &app,
            "POST",
            "/api/admin/uploads?name=local.png",
            true,
            b"\x89PNG\r\n\x1a\nimage".to_vec(),
            200,
        )
        .await,
    )
    .unwrap();
    let url = field(&asset, "url");
    let path = format!("public{url}");
    {
        let mut conn = pool.acquire().await.unwrap();
        assert_eq!(db::file(&mut conn, &path).await.unwrap().unwrap(), b"");
        assert_eq!(
            media.read(&mut conn, &path).await.unwrap().unwrap(),
            b"\x89PNG\r\n\x1a\nimage"
        );
    }
    let remove = format!("/api/admin/media/library?path={url}");
    let library = "/api/admin/media/library";
    let listed = api(&app, "GET", library, Value::Null, 200).await;
    assert_eq!(listed[0]["public"], false);
    assert_eq!(listed[0]["name"], "local.png");
    let category = json!({"id":"art","name":"设计","color":"#345456"});
    put_current(
        &app,
        "/api/admin/taxonomy",
        json!({"kind":"category","categories":[category]}),
        200,
    )
    .await;
    let article=api(&app,"POST","/api/admin/articles",json!({"title":"彩色","slug":"color","categoryId":"art","tags":["orange"],"content":"可见","draft":false}),200).await;
    let rev = format!("/api/admin/drafts/article/{}", field(&article, "id"));
    let image = format!("/share/images/articles/{}", field(&article, "id"));
    assert!(
        call(&app, "GET", &image, false, vec![], 200)
            .await
            .starts_with(b"\x89PNG")
    );
    let revision = api(
        &app,
        "PUT",
        &rev,
        json!({"content":"未公开修订","imageUrl":url,"editVersion":article["editVersion"]}),
        200,
    )
    .await;
    assert_eq!(
        api(&app, "GET", &rev, Value::Null, 200).await["changes"]["content"],
        "未公开修订"
    );
    assert_eq!(
        api(
            &app,
            "GET",
            "/api/public/articles/resolve?prefix=posts&key=color",
            Value::Null,
            200
        )
        .await["content"],
        "可见"
    );
    api(&app, "DELETE", &remove, Value::Null, 409).await;
    api(
        &app,
        "DELETE",
        &versioned(&rev, &revision),
        Value::Null,
        200,
    )
    .await;
    for (kind, from, to) in [("category", "art", ""), ("tag", "orange", "amber")] {
        assert_eq!(
            put_current(
                &app,
                "/api/admin/taxonomy",
                json!({"kind":kind,"from":from,"to":to}),
                200
            )
            .await["changed"],
            1
        );
    }
    let totals = api(&app, "GET", "/api/admin/taxonomy", Value::Null, 200).await;
    assert_eq!(totals["tags"], json!({"amber":1}));
    assert_eq!(totals["categories"], json!({}));
    put_current(&app, "/api/admin/about", json!({"content":"关于页面"}), 200).await;
    let page = api(
        &app,
        "POST",
        "/api/admin/pages",
        json!({"title":"项目","slug":"work","content":"独立正文","draft":false,"imageUrl":url}),
        200,
    )
    .await;
    let id = field(&page, "id");
    let endpoint = format!("/api/admin/pages/{id}");
    let resolve = "/api/public/pages/work";
    assert_eq!(
        api(&app, "GET", resolve, Value::Null, 200).await["content"],
        "独立正文"
    );
    assert_eq!(
        api(&app, "GET", library, Value::Null, 200).await[0]["public"],
        true
    );
    let exported =
        package::unpack(&call(&app, "GET", "/api/admin/export", true, vec![], 200).await).unwrap();
    assert_eq!(
        exported[&format!("content/pages/{id}.md")],
        "独立正文".as_bytes()
    );
    assert_eq!(exported[ABOUT], "关于页面".as_bytes());
    assert_eq!(exported[&path], b"\x89PNG\r\n\x1a\nimage");
    assert!(!exported.iter().any(|(path, data)| {
        path.contains("local.png") || String::from_utf8_lossy(data).contains("local.png")
    }));
    let replay = package::import(&pool, &media, exported.clone(), true, false)
        .await
        .unwrap();
    assert_eq!(
        (replay.conflicts, replay.updated, replay.skipped),
        (0, 0, 2)
    );
    let round = db::open("sqlite::memory:").await.unwrap();
    let round_media = MediaStore::temporary();
    package::import(&round, &round_media, exported, false, true)
        .await
        .unwrap();
    let imported = service_with_media(round, round_media);
    let list = api(&imported, "GET", library, Value::Null, 200).await;
    assert_eq!(list[0]["url"], url);
    assert!(list[0].get("name").is_none());
    assert_eq!(
        api(&imported, "GET", resolve, Value::Null, 200).await["title"],
        "项目"
    );
    let updated_page = api(
        &app,
        "PUT",
        &endpoint,
        json!({"draft":true,"content":"撤回后编辑","editVersion":page["editVersion"]}),
        200,
    )
    .await;
    api(&app, "GET", resolve, Value::Null, 404).await;
    call(&app, "GET", url, false, vec![], 404).await;
    api(&app, "DELETE", &remove, Value::Null, 409).await;
    let withdrawn =
        package::unpack(&call(&app, "GET", "/api/admin/export", true, vec![], 200).await).unwrap();
    assert!(!withdrawn.contains_key(&format!("content/pages/{id}.md")));
    assert!(!withdrawn.contains_key(&format!("public{url}")));
    api(
        &app,
        "DELETE",
        &versioned(&endpoint, &updated_page),
        Value::Null,
        200,
    )
    .await;
    let media_key = media
        .key(&mut pool.acquire().await.unwrap(), &path)
        .await
        .unwrap()
        .unwrap();
    api(&app, "DELETE", &remove, Value::Null, 200).await;
    let remaining: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM cms_media_names")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(remaining, 0);
    assert!(
        media
            .key(&mut pool.acquire().await.unwrap(), &path)
            .await
            .unwrap()
            .is_none()
    );
    assert!(!media.test_directory().join(media_key).exists());
    media_names::rename_in_workspace(&app, &pool, &media).await;
    pool.close().await;
}

#[tokio::test]
async fn sqlite_workspace() {
    workspace("sqlite::memory:").await;
}

#[tokio::test]
#[ignore = "需要独立空白 MySQL 数据库"]
async fn mysql_workspace() {
    let url = std::env::var("CMS_TEST_MYSQL_URL").unwrap();
    assert!(
        url::Url::parse(&url)
            .unwrap()
            .path()
            .starts_with("/quillstack_test_")
    );
    workspace(&url).await;
}

fn fixture() -> Files {
    Files::from([
        (
            SETTINGS.to_string(),
            br##"siteTitle: Blog
siteDescription: example
adminToken: private
header:
  future: keep
  heroImageUrl: /media/photo.png
articleRoutes: {postsId: true, postSlug: false, postId: true}
categories:
  - {id: tech, name: Technology, color: "#40f"}
seo:
  siteUrl: https://blog.example
sitemap:
  enabled: true
"##
            .to_vec(),
        ),
        (
            FRIENDS.to_string(),
            b"links: []\napplyInfo:\n  agreement: |-\n    a\n    b\n".to_vec(),
        ),
        (
            DOC.to_string(),
            r#"articles:
  - id: "01"
    slug: Old-Post
    title: Article
    excerpt: ""
    contentPath: content/doc/测试 [1].md
    publishedAt: "2020-01-01T00:03:00+08:00"
    tags: [Rust, 中文]
    categoryId: tech
    extra: preserve
  - id: "02"
    slug: latest
    title: Latest
    excerpt: abc
    contentPath: latest.md
    publishedAt: "2021-01-01T00:03:00.000Z"
    tags: [Rust]
  - id: "03"
    slug: draft
    title: Secret
    excerpt: ""
    contentPath: draft.md
    status: draft
    publishedAt: "2020-01-01T00:00:00Z"
  - id: "04"
    slug: future
    title: Later
    excerpt: ""
    contentPath: future.md
    publishedAt: "2999-01-01T00:00:00Z"
"#
            .as_bytes()
            .to_vec(),
        ),
        (
            "content/doc/测试 [1].md".into(),
            "中文正文 🍉\r\n".as_bytes().to_vec(),
        ),
        ("content/posts/latest.md".into(), b"hello Article".to_vec()),
        (
            "content/posts/draft.md".into(),
            b"secret ![](/media/hidden.png)".to_vec(),
        ),
        (
            "content/posts/future.md".into(),
            b"future <img src='/media/later.png'>".to_vec(),
        ),
        ("public/media/hidden.png".into(), b"draft".to_vec()),
        ("public/media/later.png".into(), b"later".to_vec()),
        ("content/doc/unlisted.md".into(), b"unlisted".to_vec()),
        ("public/media/photo.png".into(), b"image".to_vec()),
    ])
}

async fn call(
    app: &Router,
    verb: &str,
    uri: &str,
    admin: bool,
    body: Vec<u8>,
    expected: u16,
) -> Vec<u8> {
    let mut request = Request::builder()
        .method(verb)
        .uri(uri)
        .header("Origin", "http://localhost:9100")
        .header("Content-Type", "application/json");
    if admin {
        request = request.header("Authorization", "Bearer test-only");
    }
    let response = app
        .clone()
        .oneshot(request.body(Body::from(body)).unwrap())
        .await
        .unwrap();
    let status = response.status();
    if uri.starts_with("/api/admin/") {
        assert!(
            !response
                .headers()
                .contains_key("access-control-allow-origin")
        );
    }
    let bytes = to_bytes(response.into_body(), package::LIMIT)
        .await
        .unwrap();
    assert_eq!(
        status.as_u16(),
        expected,
        "{verb} {uri}: {}",
        String::from_utf8_lossy(&bytes)
    );
    bytes.to_vec()
}

fn versioned(uri: &str, source: &Value) -> String {
    format!("{uri}?editVersion={}", field(source, "editVersion"))
}

#[tokio::test]
async fn editor_versions_protect_documents_and_revisions() {
    let pool = db::open("sqlite::memory:").await.unwrap();
    let app = service(pool.clone());
    let other = service(pool.clone());
    let setup = json!({"siteTitle":"新站","author":"作者","email":"hello@example.org","siteUrl":"https://example.org"});
    api(&app, "POST", "/api/admin/initialize", setup, 200).await;
    for kind in ["article", "page"] {
        let list = format!("/api/admin/{kind}s");
        let post =
            json!({"title":"初稿","slug":"hello","content":"正文","draft":false,"tags":["first"]});
        let created = api(&app, "POST", &list, post, 200).await;
        let id = field(&created, "id");
        let uri = format!("{list}/{id}");
        let revision = format!("/api/admin/drafts/{kind}/{id}");
        let before = api(&other, "GET", &uri, Value::Null, 200).await;
        assert!(before["revision"].is_null());
        assert!(!field(&before, "editVersion").is_empty());
        assert_eq!(created["editVersion"], before["editVersion"]);
        for target in [&uri, &revision] {
            api(&app, "PUT", target, json!({"content":"无版本"}), 412).await;
            api(&app, "DELETE", target, Value::Null, 412).await;
        }
        let patch = json!({"content":"未公开内容","editVersion":before["editVersion"]});
        let saved = api(&app, "PUT", &revision, patch.clone(), 200).await;
        for target in [&uri, &revision] {
            api(&other, "PUT", target, patch.clone(), 412).await;
            api(
                &other,
                "DELETE",
                &versioned(target, &before),
                Value::Null,
                412,
            )
            .await;
        }
        let fresh = api(&other, "GET", &uri, Value::Null, 200).await;
        assert_eq!(fresh["editVersion"], saved["editVersion"]);
        assert_eq!(fresh["content"], "正文");
        assert_eq!(
            fresh["revision"]["changes"],
            json!({"content":"未公开内容"})
        );
        assert_eq!(fresh["revision"]["outdated"], false);
        let public = if kind == "page" {
            "/api/public/pages/hello"
        } else {
            "/api/public/articles/resolve?prefix=posts&key=hello"
        };
        let reader = api(&other, "GET", public, Value::Null, 200).await;
        assert!(reader.get("editVersion").is_none() && reader.get("revision").is_none());

        // Discard restores identical content, but must not revive old edit tokens.
        let discarded = api(
            &app,
            "DELETE",
            &versioned(&revision, &fresh),
            Value::Null,
            200,
        )
        .await;
        assert_ne!(discarded["editVersion"], before["editVersion"]);
        api(&other, "PUT", &uri, patch.clone(), 412).await;
        let change = json!({"editVersion":discarded["editVersion"],"content":"更新后的正文"});
        let updated = api(&app, "PUT", &uri, change.clone(), 200).await;
        api(&other, "PUT", &uri, change.clone(), 412).await;
        api(&other, "PUT", &revision, change, 412).await;
        let item = api(&other, "GET", &uri, Value::Null, 200).await;
        assert_eq!(item["content"], "更新后的正文");
        assert_eq!(item["editVersion"], updated["editVersion"]);
        if kind == "article" {
            let draft = json!({"editVersion":item["editVersion"],"content":"待校对"});
            let saved = api(&app, "PUT", &revision, draft, 200).await;
            let tags = json!({"kind":"tag","from":"first","to":"second"});
            put_current(&app, "/api/admin/taxonomy", tags, 200).await;
            let renamed = api(&other, "GET", &uri, Value::Null, 200).await;
            assert_eq!(renamed["tags"], json!(["second"]));
            assert_eq!(renamed["revision"]["outdated"], true);
            api(&other, "DELETE", &versioned(&uri, &saved), Value::Null, 412).await;
        } else {
            // A migration can change just the Markdown file, leaving its
            // metadata and timestamps identical. Other files must not matter.
            put_current(
                &other,
                "/api/admin/about",
                json!({"content":"其他页面"}),
                200,
            )
            .await;
            let snapshot = api(&app, "GET", &uri, Value::Null, 200).await;
            assert_eq!(snapshot["editVersion"], item["editVersion"]);
            let mut tx = pool.begin().await.unwrap();
            db::lock(&mut tx).await.unwrap();
            let path = format!("content/pages/{id}.md");
            db::save(&mut tx, &path, b"imported text").await.unwrap();
            tx.commit().await.unwrap();
            let stale = json!({"editVersion":item["editVersion"],"content":"旧版本"});
            api(&other, "PUT", &uri, stale, 412).await;
            let page = api(&app, "GET", &uri, Value::Null, 200).await;
            assert_eq!(page["content"], "imported text");
        }
    }
}

async fn put_current(app: &Router, uri: &str, mut changes: Value, code: u16) -> Value {
    let current = api(app, "GET", uri, Value::Null, 200).await;
    changes["editVersion"] = current["editVersion"].clone();
    api(app, "PUT", uri, changes, code).await
}

async fn api(app: &Router, verb: &str, uri: &str, body: Value, code: u16) -> Value {
    let v = call(
        app,
        verb,
        uri,
        uri.starts_with("/api/admin"),
        serde_json::to_vec(&body).unwrap(),
        code,
    )
    .await;
    serde_json::from_slice(&v).unwrap()
}

fn service(pool: sqlx::AnyPool) -> Router {
    service_with_media(pool, MediaStore::temporary())
}

fn service_with_media(pool: sqlx::AnyPool, media: MediaStore) -> Router {
    router(Arc::new(Service {
        pool,
        media,
        token: Some(digest("test-only")),
        origins: vec!["http://localhost:9100".into()],
        base_url: None,
        cache: Cache::new(true, None, 1024 * 1024).unwrap(),
    }))
}

#[test]
fn footer_defaults_and_validation() {
    let mut settings = document(&fixture(), SETTINGS).unwrap();
    let public = public_settings(settings.clone());
    let defaults = &public["footer"];
    for key in ["enabled", "showHalo", "showRss"] {
        assert_eq!(defaults[key], true);
        settings["footer"] = json!({(key):"false"});
        assert!(validate_settings(&settings).is_err());
    }
    assert_eq!(defaults["brandHref"], "/");
    assert_eq!(defaults["logoIcon"], "Code");
    assert_eq!(defaults["rssLabel"], "订阅 RSS");
    assert_eq!(defaults["rssHref"], "");
    for key in ["brandHref", "rssHref", "rssLabel", "logoIcon"] {
        settings["footer"] = json!({(key):false});
        assert!(validate_settings(&settings).is_err());
    }
    for logo in [
        "Code",
        "Feather",
        "Anchor",
        "OldThemeIcon",
        "Legacy icon",
        "",
        "/brand.svg",
        "https://img.example/logo",
    ] {
        settings["footer"] = json!({"logoIcon":logo});
        validate_settings(&settings).unwrap();
    }
    for href in [
        "",
        "/",
        "docs",
        "../about",
        "#",
        "?next=https://blog.example",
        "http://blog.example",
        "https://blog.example",
        "mailto:hello@example.org",
        "tel:+123",
    ] {
        settings["footer"] = json!({
            "brandHref":href,"rssHref":href,
            "legalLinks":[{"id":"one","label":"链接","href":href}]
        });
        validate_settings(&settings).unwrap();
    }
    for href in [
        "//other.example",
        " /\\other.example",
        "/a\nb",
        "ftp://files.example",
        "bad:link",
        "https:///missing-host",
        "https://",
    ] {
        for bad in [
            json!({"brandHref":href}),
            json!({"rssHref":href}),
            json!({"logoIcon":href}),
            json!({"socialLinks":[{"id":"one","label":"链接","href":href}]}),
            json!({"legalLinks":[{"id":"one","label":"链接","href":href}]}),
            json!({"linkSections":[{"id":"s","title":"栏目","links":[{"id":"one","label":"链接","href":href}]}]}),
        ] {
            settings["footer"] = bad;
            assert!(
                validate_settings(&settings).is_err(),
                "{}",
                settings["footer"]
            );
        }
    }
}

#[tokio::test]
async fn footer_settings_round_trip() {
    let pool = db::open("sqlite::memory:").await.unwrap();
    let media = MediaStore::temporary();
    let app = service_with_media(pool.clone(), media.clone());
    let mut files = fixture();
    let mut settings = document(&files, SETTINGS).unwrap();
    settings["footer"] = json!({"logoIcon":"OldThemeIcon","extension":"preserve"});
    files.insert(SETTINGS.into(), yaml(&settings).unwrap());
    let logo = "public/media/雪 logo.png";
    let url = "/media/%E9%9B%AA%20logo.png?v=2";
    files.insert(logo.into(), b"logo".to_vec());
    package::import(&pool, &media, files, false, true)
        .await
        .unwrap();
    let admin = "/api/admin/settings";
    let reader = "/api/public/settings";
    assert_eq!(
        api(&app, "GET", reader, Value::Null, 200).await["footer"]["logoIcon"],
        "OldThemeIcon"
    );
    call(&app, "GET", url, false, vec![], 404).await;
    let footer = json!({
        "enabled":true,"showHalo":false,"showRss":false,"logoIcon":url,
        "text":"版权","brandName":"站名","brandDescription":"简介","madeIn":"本地",
        "brandHref":"","rssLabel":"文章订阅","rssHref":"./feeds/blog.xml",
        "socialLinks":[{"id":"mail","label":"联系","href":"mailto:hello@example.org"}],
        "linkSections":[{"id":"docs","title":"文档","links":[
            {"id":"intro","label":"介绍","href":"#intro"},
            {"id":"help","label":"帮助","href":"/help"}
        ]}],
        "legalLinks":[{"id":"terms","label":"条款","href":"https://blog.example/terms"}]
    });
    let saved = put_current(&app, admin, json!({"footer":footer}), 200).await;
    assert_eq!(saved["footer"], footer);
    put_current(&app, admin, json!({"footer":{"showRss":null}}), 400).await;
    for endpoint in [admin, reader] {
        assert_eq!(
            api(&app, "GET", endpoint, Value::Null, 200).await["footer"],
            footer
        );
    }
    let raw = db::config(&mut pool.acquire().await.unwrap(), SETTINGS)
        .await
        .unwrap();
    assert_eq!(raw["footer"]["extension"], "preserve");
    assert_eq!(call(&app, "GET", url, false, vec![], 200).await, b"logo");
    let exported =
        package::unpack(&call(&app, "GET", "/api/admin/export", true, vec![], 200).await).unwrap();
    assert_eq!(document(&exported, SETTINGS).unwrap()["footer"], footer);
    assert_eq!(exported[logo], b"logo");

    let round = db::open("sqlite::memory:").await.unwrap();
    let round_media = MediaStore::temporary();
    package::import(&round, &round_media, exported, false, true)
        .await
        .unwrap();
    let restored = service_with_media(round, round_media);
    assert_eq!(
        api(&restored, "GET", reader, Value::Null, 200).await["footer"],
        footer
    );
    assert_eq!(
        call(&restored, "GET", url, false, vec![], 200).await,
        b"logo"
    );
    let updated = put_current(
        &restored,
        admin,
        json!({"footer":{"enabled":false,"logoIcon":"","rssHref":""}}),
        200,
    )
    .await;
    assert_eq!(updated["footer"]["enabled"], false);
    assert_eq!(updated["footer"]["logoIcon"], "");
    assert_eq!(updated["footer"]["rssHref"], "");
    assert_eq!(updated["footer"]["linkSections"], footer["linkSections"]);
    call(&restored, "GET", url, false, vec![], 404).await;
}

async fn exercise(database_url: &str) {
    let pool = db::open(database_url).await.unwrap();
    let media = MediaStore::temporary();
    let a = service_with_media(pool.clone(), media.clone());
    let b = service_with_media(pool.clone(), media);
    let files = fixture();
    let zip = package::archive(files.clone()).unwrap();
    call(&a, "POST", "/api/admin/import", false, zip.clone(), 401).await;
    call(&a, "GET", "/api/admin/settings", true, vec![], 404).await;
    let pre: Value = serde_json::from_slice(
        &call(
            &a,
            "POST",
            "/api/admin/import?dryRun=true",
            true,
            zip.clone(),
            200,
        )
        .await,
    )
    .unwrap();
    assert_eq!(pre["added"], 4);
    call(&a, "GET", "/api/admin/settings", true, vec![], 404).await;
    call(&a, "POST", "/api/admin/import", true, zip.clone(), 200).await;
    let repeat: Value =
        serde_json::from_slice(&call(&a, "POST", "/api/admin/import", true, zip, 200).await)
            .unwrap();
    assert_eq!(repeat["skipped"], 4);
    let exported = call(&a, "GET", "/api/admin/export", true, vec![], 200).await;
    let exported = package::unpack(&exported).unwrap();
    assert_eq!(
        articles(&document(&exported, DOC).unwrap()).unwrap().len(),
        2
    );
    assert!(exported.contains_key("public/media/photo.png"));
    for path in [
        "content/doc/unlisted.md",
        "content/posts/draft.md",
        "content/posts/future.md",
        "public/media/hidden.png",
        "public/media/later.png",
    ] {
        assert!(!exported.contains_key(path));
    }
    for uri in [
        "/media/hidden.png",
        "/media/later.png",
        "/content/posts/future.md",
    ] {
        call(&a, "GET", uri, false, vec![], 404).await;
    }
    let archive = api(&a, "GET", "/api/public/archives", Value::Null, 200).await;
    assert_eq!(archive.as_array().unwrap().len(), 2);
    assert_eq!(archive[0].as_object().unwrap().len(), 3);
    assert_eq!(archive[0]["slug"], "latest");
    let selection = api(
        &a,
        "GET",
        "/api/public/archives?selection=1",
        Value::Null,
        200,
    )
    .await;
    assert_eq!(selection.as_array().unwrap().len(), 2);
    let export_path = "/api/public/articles/resolve?prefix=posts&key=latest&selectionKey=";
    for (row, status) in [(0, 200), (1, 404)] {
        let key = selection[row]["selectionKey"].as_str().unwrap();
        assert_eq!(key.len(), 64);
        api(
            &a,
            "GET",
            &format!("{export_path}{key}"),
            Value::Null,
            status,
        )
        .await;
    }
    let counts = api(&a, "GET", "/api/public/taxonomy", Value::Null, 200).await;
    assert_eq!(counts["total"], 2);
    assert_eq!(counts["categories"], json!({"tech": 1}));
    assert_eq!(
        counts["tags"],
        json!([{"name":"Rust","count":2},{"name":"中文","count":1}])
    );
    assert_eq!(
        counts["tags"],
        api(&a, "GET", "/api/public/tags", Value::Null, 200).await
    );
    let settings = api(&a, "GET", "/api/public/settings", Value::Null, 200).await;
    assert!(settings.get("adminToken").is_none() && settings["header"].get("future").is_none());
    assert_eq!(settings["author"]["name"], "Blog");
    assert_eq!(settings["pagination"]["postsPerPage"], 10);
    assert!(
        document(&exported, SETTINGS)
            .unwrap()
            .get("adminToken")
            .is_none()
    );
    assert_eq!(
        call(&a, "GET", "/media/photo.png", false, vec![], 200).await,
        b"image"
    );
    let page = api(
        &a,
        "GET",
        "/api/public/articles?pageSize=1",
        Value::Null,
        200,
    )
    .await;
    assert_eq!(page["total"], 2);
    let ranked = api(
        &a,
        "GET",
        "/api/public/articles?sort=relevance&q=article",
        Value::Null,
        200,
    )
    .await;
    assert_eq!(ranked["items"][0]["id"], "01");
    assert_eq!(page["items"][0]["slug"], "latest");
    assert!(page["items"][0].get("content").is_none());
    for suffix in [
        "?q=%E4%B8%AD%E6%96%87",
        "?tag=%E4%B8%AD%E6%96%87",
        "?category=tech",
        "?q=old-post",
    ] {
        let v = api(
            &a,
            "GET",
            &format!("/api/public/articles{suffix}"),
            Value::Null,
            200,
        )
        .await;
        assert_eq!(v["total"], 1);
    }
    let v = api(
        &a,
        "GET",
        "/api/admin/articles?status=scheduled",
        Value::Null,
        200,
    )
    .await;
    assert_eq!(v["items"][0]["id"], "04");
    for uri in [
        "/api/public/articles/resolve?prefix=posts&key=draft",
        "/api/public/articles/resolve?prefix=posts&key=04",
        "/api/public/articles/resolve?prefix=post&key=Old-Post",
        "/share/03",
        "/share/04",
    ] {
        call(&a, "GET", uri, false, vec![], 404).await;
    }
    let path = "/api/public/articles/resolve?prefix=posts&key=Old-Post";
    for uri in [path, "/api/public/articles/resolve?prefix=post&key=01"] {
        let article = api(&b, "GET", uri, Value::Null, 200).await;
        assert_eq!(article["content"], "中文正文 🍉\r\n");
        assert_eq!(article["next"]["slug"], "latest");
        assert_eq!(article["related"][0]["slug"], "latest");
        assert_eq!(article["category"]["id"], "tech");
    }
    for uri in ["/share/01", "/rss.xml", "/sitemap.xml"] {
        let text = String::from_utf8(call(&a, "GET", uri, false, vec![], 200).await).unwrap();
        assert!(text.contains("https://blog.example/posts/Old-Post"));
        assert!(!text.contains("/posts/draft") && !text.contains("/posts/future"));
    }
    let old = api(&a, "GET", "/api/admin/articles/01", Value::Null, 200).await;
    api(
        &a,
        "PUT",
        "/api/admin/articles/01",
        json!({"slug":"LaTeSt","editVersion":old["editVersion"]}),
        409,
    )
    .await;
    assert_eq!(
        api(&b, "GET", path, Value::Null, 200).await["title"],
        "Article"
    );
    let edited = api(
        &a,
        "PUT",
        "/api/admin/articles/01",
        json!({"content":"替换","draft":false,"pinned":true,"editVersion":old["editVersion"]}),
        200,
    )
    .await;
    assert_eq!(
        api(&b, "GET", path, Value::Null, 200).await["content"],
        "替换"
    );
    let updated = api(
        &b,
        "GET",
        "/api/public/articles?sort=updated",
        Value::Null,
        200,
    )
    .await;
    assert_eq!(updated["total"], 1);
    assert_eq!(updated["items"][0]["id"], "01");
    assert_eq!(
        api(&a, "GET", "/api/public/articles", Value::Null, 200).await["items"][0]["id"],
        "01"
    );
    assert_eq!(
        api(
            &a,
            "GET",
            "/api/public/articles?sort=date",
            Value::Null,
            200
        )
        .await["items"][0]["id"],
        "02"
    );
    api(
        &a,
        "PUT",
        "/api/admin/articles/01",
        json!({"draft":true,"editVersion":edited["editVersion"]}),
        200,
    )
    .await;
    api(&b, "GET", path, Value::Null, 404).await;
    put_current(
        &a,
        "/api/admin/settings",
        json!({"siteTitle":"新博客"}),
        200,
    )
    .await;
    let settings = api(&b, "GET", "/api/public/settings", Value::Null, 200).await;
    assert_eq!(settings["siteTitle"], "新博客");
    let post =
        json!({"slug":"first","title":"新文章","draft":false,"content":"test","tags":["Rust"]});
    let item = api(&a, "POST", "/api/admin/articles", post.clone(), 200).await;
    api(&b, "POST", "/api/admin/articles", post, 409).await;
    api(
        &a,
        "DELETE",
        &versioned(
            &format!("/api/admin/articles/{}", field(&item, "id")),
            &item,
        ),
        Value::Null,
        200,
    )
    .await;
    api(&a, "POST", "/api/admin/reindex", Value::Null, 200).await;
    let files =
        package::unpack(&call(&a, "GET", "/api/admin/export", true, vec![], 200).await).unwrap();
    assert_eq!(document(&files, DOC).unwrap()["articles"][0]["id"], "02");
    let raw = db::all_files(&mut pool.acquire().await.unwrap())
        .await
        .unwrap();
    assert_eq!(
        document(&raw, DOC).unwrap()["articles"][0]["extra"],
        "preserve"
    );
    assert_eq!(
        document(&raw, SETTINGS).unwrap()["header"]["future"],
        "keep"
    );
    assert_eq!(raw[FRIENDS], fixture()[FRIENDS]);
    let public_friends = document(&files, FRIENDS).unwrap();
    assert_eq!(public_friends["description"], "");
    assert_eq!(public_friends["applyInfo"]["title"], "申请友链");
    assert_eq!(
        public_friends["applyInfo"]["email"],
        "noreply@example.invalid"
    );
    assert_eq!(public_friends["applyInfo"]["agreement"], "a\nb");
    assert_eq!(
        document(&files, SETTINGS).unwrap()["seo"]["fallbackOgImage"],
        "/media/photo.png"
    );
    let upload = call(
        &a,
        "POST",
        "/api/admin/uploads?name=test.png",
        true,
        b"\x89PNG\r\n\x1a\n123".to_vec(),
        200,
    )
    .await;
    let result: Value = serde_json::from_slice(&upload).unwrap();
    let url = field(&result, "url");
    call(&b, "GET", url, false, vec![], 404).await;
    let preview = format!("/api/admin/media?path={url}");
    call(&b, "GET", &preview, false, vec![], 401).await;
    assert_eq!(
        call(&b, "GET", &preview, true, vec![], 200).await,
        b"\x89PNG\r\n\x1a\n123"
    );
    let draft = api(&a, "GET", "/api/admin/articles/03", Value::Null, 200).await;
    let live = api(
        &a,
        "PUT",
        "/api/admin/articles/03",
        json!({"draft":false,"imageUrl":url,"editVersion":draft["editVersion"]}),
        200,
    )
    .await;
    call(&b, "GET", url, false, vec![], 200).await;
    call(&b, "GET", "/media/hidden.png", false, vec![], 200).await;
    api(
        &a,
        "PUT",
        "/api/admin/articles/03",
        json!({"draft":true,"editVersion":live["editVersion"]}),
        200,
    )
    .await;
    call(&b, "GET", url, false, vec![], 404).await;
    call(&b, "GET", "/media/hidden.png", false, vec![], 404).await;
    let mut conflict = fixture();
    let mut conflict_doc = document(&conflict, DOC).unwrap();
    conflict_doc["articles"][1]["slug"] = json!("OLD-post");
    conflict.insert(DOC.into(), yaml(&conflict_doc).unwrap());
    let rejected = package::archive(conflict).unwrap();
    let dry: Value = serde_json::from_slice(
        &call(
            &a,
            "POST",
            "/api/admin/import?dryRun=true",
            true,
            rejected.clone(),
            200,
        )
        .await,
    )
    .unwrap();
    assert_eq!(dry["conflicts"], 2);
    assert!(
        dry["changes"]
            .as_array()
            .unwrap()
            .iter()
            .any(|row| row["key"] == "setting:siteTitle" && row["status"] == "conflict")
    );
    call(&a, "POST", "/api/admin/import", true, rejected, 409).await;
    assert_eq!(
        api(&a, "GET", "/api/public/about", Value::Null, 200).await["content"],
        ""
    );
    let mut about = fixture();
    let text = "## 关于本站\n\n![头像](/media/about.png)";
    about.insert(ABOUT.into(), text.as_bytes().to_vec());
    about.insert("public/media/about.png".into(), b"portrait".to_vec());
    let mut local_settings = document(&about, SETTINGS).unwrap();
    local_settings["siteTitle"] = json!("新博客");
    about.insert(SETTINGS.into(), yaml(&local_settings).unwrap());
    call(
        &a,
        "POST",
        "/api/admin/import",
        true,
        package::archive(about.clone()).unwrap(),
        200,
    )
    .await;
    assert_eq!(
        api(&a, "GET", "/api/public/about", Value::Null, 200).await["content"],
        text
    );
    assert_eq!(
        call(&b, "GET", "/media/about.png", false, vec![], 200).await,
        b"portrait"
    );
    let public_files =
        package::unpack(&call(&a, "GET", "/api/admin/export", true, vec![], 200).await).unwrap();
    assert_eq!(public_files[ABOUT], text.as_bytes());
    assert_eq!(public_files["public/media/about.png"], b"portrait");
    let mut reserved = about.clone();
    let mut bad_doc = document(&reserved, DOC).unwrap();
    bad_doc["articles"][0]["contentPath"] = json!(ABOUT);
    reserved.insert(DOC.into(), yaml(&bad_doc).unwrap());
    call(
        &a,
        "POST",
        "/api/admin/import?dryRun=true",
        true,
        package::archive(reserved).unwrap(),
        400,
    )
    .await;
    // Existing published resources cannot be overwritten by an incoming draft.
    about.insert(
        "content/posts/draft.md".into(),
        b"![](/media/photo.png)".to_vec(),
    );
    about.insert("public/media/photo.png".into(), b"private picture".to_vec());
    let blocked = package::archive(about).unwrap();
    let report: Value = serde_json::from_slice(
        &call(
            &a,
            "POST",
            "/api/admin/import?dryRun=true",
            true,
            blocked.clone(),
            200,
        )
        .await,
    )
    .unwrap();
    // Preflight now lists the body conflict as well as the blocked media overwrite.
    assert_eq!(report["conflicts"], 2);
    assert!(
        report["changes"]
            .as_array()
            .unwrap()
            .iter()
            .any(|row| row["key"] == "media:public/media/photo.png" && row["status"] == "blocked")
    );
    call(&a, "POST", "/api/admin/import", true, blocked, 409).await;
    assert_eq!(
        call(&b, "GET", "/media/photo.png", false, vec![], 200).await,
        b"image"
    );
    pool.close().await;
    let reopened = db::open(database_url).await.unwrap();
    let stored = db::config(&mut reopened.acquire().await.unwrap(), SETTINGS)
        .await
        .unwrap();
    // Reimporting the same source must preserve the CMS-side title edit.
    assert_eq!(stored["siteTitle"], "新博客");
    reopened.close().await;
}

#[tokio::test]
async fn sqlite_end_to_end() {
    let dir = tempfile::tempdir_in(".").unwrap();
    exercise(&format!(
        "sqlite://{}/test.db?mode=rwc",
        dir.path().file_name().unwrap().to_string_lossy()
    ))
    .await;
}

#[tokio::test]
#[ignore = "需要独立的空白 MySQL 测试库 CMS_TEST_MYSQL_URL"]
async fn mysql_end_to_end() {
    let url = std::env::var("CMS_TEST_MYSQL_URL").unwrap();
    assert!(
        url::Url::parse(&url)
            .unwrap()
            .path()
            .starts_with("/quillstack_test_")
    );
    exercise(&url).await;
}

#[tokio::test]
async fn real_site_round_trip() {
    real_site("sqlite::memory:").await;
}

#[tokio::test]
#[ignore = "需要独立空白 MySQL 数据库"]
async fn real_site_mysql() {
    let url = std::env::var("CMS_TEST_MYSQL_URL").unwrap();
    assert!(
        url::Url::parse(&url)
            .unwrap()
            .path()
            .starts_with("/quillstack_test_")
    );
    real_site(&url).await;
}

async fn real_site(database: &str) {
    let dir = std::path::Path::new("../../content");
    if !dir.is_dir() {
        return;
    }
    let source = package::read_directory(dir).unwrap();
    let pool = db::open(database).await.unwrap();
    let media = MediaStore::temporary();
    let first = package::import(&pool, &media, source.clone(), false, true)
        .await
        .unwrap();
    assert_eq!(
        first.articles,
        articles(&document(&source, DOC).unwrap()).unwrap().len()
    );
    let mut conn = pool.acquire().await.unwrap();
    let mut extracted = db::all_files(&mut conn).await.unwrap();
    for (path, data) in extracted
        .iter_mut()
        .filter(|(path, _)| path.starts_with("public/"))
    {
        assert!(data.is_empty());
        *data = media.read(&mut conn, path).await.unwrap().unwrap();
    }
    drop(conn);
    assert_eq!(source, extracted);
    let exported =
        crate::publication::published(extracted.clone(), chrono::Utc::now().timestamp_millis())
            .unwrap();
    let public_doc = document(&exported, DOC).unwrap();
    let chosen = articles(&public_doc).unwrap();
    for item in chosen {
        let path = article_path(field(item, "contentPath")).unwrap();
        assert_eq!(source[&path], exported[&path]);
    }
    let original = document(&source, DOC).unwrap();
    if original == public_doc {
        assert_eq!(source[DOC], exported[DOC]);
    }
    if let Ok(template) = std::fs::File::open("../../_qs/template.zip") {
        let full = package::project(template, exported.clone()).unwrap();
        assert_eq!(package::unpack(&full).unwrap(), exported);
    }
    let repeated = package::import(&pool, &media, exported, false, false)
        .await
        .unwrap();
    assert_eq!(repeated.added, 0);
    assert_eq!(repeated.skipped, chosen.len());
    let mut conn = pool.acquire().await.unwrap();
    for meta in articles(&document(&source, DOC).unwrap()).unwrap() {
        for key in ["slug", "id"] {
            assert_eq!(&db::find(&mut conn, field(meta, key)).await.unwrap(), meta);
        }
    }
}

#[test]
#[ignore = "需要根项目已安装的 Node、tsx、yaml 和 Zod"]
fn static_zod_checks_exported_legacy_configs() {
    use std::io::Write;
    use std::process::{Command, Stdio};
    let mut raw = fixture();
    let mut entries = document(&raw, DOC).unwrap();
    let labels = [
        "AI",
        "ai",
        "C#",
        "C++",
        "A:B",
        "100%",
        "中文 标签",
        "abc.def",
        "CON",
        "COM¹.txt",
        "e\u{301}",
        "é",
        "का",
        "한글",
        "Зима",
        "🙂",
        "~t-test",
        "Foo.",
        "X+y",
    ];
    entries["articles"][0]["tags"] = json!(labels);
    entries["articles"][0]["publishedAt"] = json!("2024-01-02t10:11:01.12345z");
    entries["articles"][1]["publishedAt"] = json!("2024-01-02 11:11:10+08:00");
    check_routing(articles(&entries).unwrap()).unwrap();
    raw.insert(DOC.into(), yaml(&entries).unwrap());
    let files = crate::publication::published(raw, chrono::Utc::now().timestamp_millis()).unwrap();
    let sources: Vec<_> = CONFIGS
        .iter()
        .map(|k| std::str::from_utf8(&files[*k]).unwrap())
        .collect();
    let mut child = Command::new("node")
        .args([
            "--import",
            "tsx",
            "-e",
            r#"
        const schemas=require('../../src/lib/types.ts');
        const yaml=require('yaml');
        const assert=require('node:assert/strict');
        const {tagAliases}=require('../../src/lib/tag-aliases.ts');
        const {files,aliases}=JSON.parse(require('fs').readFileSync(0,'utf8'));
        const [,doc]=[schemas.siteSettingsSchema, schemas.siteDocSchema, schemas.friendLinkSettingsSchema]
          .map((schema,i)=>schema.parse(yaml.parse(files[i])));
        assert.equal(doc.articles[0].publishedAt,'2024-01-02T10:11:01.12345Z');
        assert.equal(doc.articles[1].publishedAt,'2024-01-02T11:11:10+08:00');
        assert.deepEqual(tagAliases(doc.articles[0].tags),aliases);
    "#,
        ])
        .stdin(Stdio::piped())
        .spawn()
        .unwrap();
    child
        .stdin
        .take()
        .unwrap()
        .write_all(
            &serde_json::to_vec(&json!({"files":sources,"aliases":tag_aliases(labels)})).unwrap(),
        )
        .unwrap();
    assert!(child.wait().unwrap().success());
}

#[test]
fn project_template_preserves_code_and_replaces_examples() {
    let template = package::archive(Files::from([
        ("package.json".into(), b"{}".to_vec()),
        ("src/index.ts".into(), b"code".to_vec()),
        ("content/doc/demo.md".into(), b"example".to_vec()),
    ]))
    .unwrap();
    let zip = package::project(Cursor::new(template), fixture()).unwrap();
    let mut archive = zip::ZipArchive::new(Cursor::new(zip)).unwrap();
    assert!(archive.by_name("content/doc/demo.md").is_err());
    assert!(archive.by_name("src/index.ts").is_ok());
    let mut body = String::new();
    archive
        .by_name("content/doc/测试 [1].md")
        .unwrap()
        .read_to_string(&mut body)
        .unwrap();
    assert_eq!(body, "中文正文 🍉\r\n");
}

#[test]
fn rejects_invalid_paths_and_unregistered_files() {
    assert!(article_path("../escape.md").is_err());
    assert!(article_path(r"C:\content\a.md").is_err());
    assert_eq!(
        article_path(r"content\doc\历史.markdown").unwrap(),
        "content/doc/历史.markdown"
    );
    for name in ["public/../private.png", "config/.env", "public/script.js"] {
        let bytes = package::archive(Files::from([(name.to_string(), vec![])])).unwrap();
        assert!(package::unpack(&bytes).is_err());
    }
}

#[tokio::test]
async fn reader_metrics_are_opt_in_anonymous_private_and_ephemeral() {
    let pool = db::open("sqlite::memory:").await.unwrap();
    let app = service(pool.clone());
    api(&app,"POST","/api/admin/initialize",json!({"siteTitle":"新站","author":"作者","email":"hello@example.org","siteUrl":"https://example.org"}),200).await;
    let batch = json!([{"name":"load_ms","page":"posts","value":150},{"name":"rejection","page":"home","value":1}]);
    let raw = serde_json::to_vec(&batch).unwrap();
    call(&app, "POST", "/api/metrics", false, raw.clone(), 404).await;
    call(&app, "GET", "/api/admin/metrics", false, vec![], 401).await;
    let mut site = api(&app, "GET", "/api/admin/settings", Value::Null, 200).await;
    site["readerServices"] = json!({"monitor":"report","reportPath":"/api/metrics"});
    api(&app, "PUT", "/api/admin/settings", site, 200).await;
    for bad in [
        json!([{"name":"error","page":"home","value":1,"stack":"private"}]),
        json!([{"name":"load_ms","page":"/posts/private","value":45}]),
        json!([{"name":"error","page":"tags","value":2}]),
    ] {
        api(&app, "POST", "/api/metrics", bad, 400).await;
    }
    call(&app, "POST", "/api/metrics", false, raw, 204).await;
    let list = api(&app, "GET", "/api/admin/metrics", Value::Null, 200).await;
    assert_eq!(list.as_array().unwrap().len(), 2);
    assert_eq!(list[1]["value"], 150);
    assert_eq!(list[0]["name"], "rejection");
    assert_eq!(
        api(
            &service(pool),
            "GET",
            "/api/admin/metrics",
            Value::Null,
            200
        )
        .await,
        json!([])
    );
}

#[tokio::test]
async fn reader_service_links_and_public_settings_exclude_private_fields() {
    let pool = db::open("sqlite::memory:").await.unwrap();
    let app = service(pool);
    api(&app,"POST","/api/admin/initialize",json!({"siteTitle":"Blog","author":"Owner","email":"hello@example.org","siteUrl":"https://example.org"}),200).await;
    let mut site = api(&app, "GET", "/api/admin/settings", Value::Null, 200).await;
    for value in [
        "https://example.org/account?confirm=private",
        "https://user:secret@example.org",
        "http://example.org",
        "//example.org",
        "https:///account",
    ] {
        site["readerServices"] = json!({"newsletterUrl":value});
        api(&app, "PUT", "/api/admin/settings", site.clone(), 400).await;
    }
    let url = "https://blog.example.org/account";
    site["readerServices"] =
        json!({"newsletterUrl":url,"token":"private","repository":"org/site","friendIssues":true});
    api(&app, "PUT", "/api/admin/settings", site, 200).await;
    let reader = api(&app, "GET", "/api/public/settings", Value::Null, 200).await;
    assert_eq!(
        reader["readerServices"],
        json!({"newsletterUrl":url,"repository":"org/site","friendIssues":true})
    );
}
