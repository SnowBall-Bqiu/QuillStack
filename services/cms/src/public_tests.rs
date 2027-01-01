use super::*;
use crate::{app, cache::Cache, media::MediaStore};
use axum::{
    Router,
    body::{Body, to_bytes},
    http::Request,
};
use std::sync::Arc;
use tower::ServiceExt;

#[test]
fn link_metadata_uses_only_the_public_site_and_escapes_image_alt() {
    let settings = json!({"seo":{"siteUrl":"https://blog.example/"}});
    let meta = json!({"title":"Preview", "imageHint":"A \"cover\" <&>"});
    let html = document_head(&settings, &meta, "/posts/a", "/share/images/articles/1").unwrap();
    assert!(html.contains(
        r#"property="og:image:secure_url" content="https://blog.example/share/images/articles/1""#
    ));
    assert!(
        html.contains(r#"name="twitter:image:alt" content="A &quot;cover&quot; &lt;&amp;&gt;""#)
    );
    let local = json!({"seo":{"siteUrl":"http://127.0.0.1:9100"}});
    assert!(
        !document_head(&local, &meta, "/", "/share/images/site")
            .unwrap()
            .contains("og:image:secure_url")
    );
}

async fn call(router: &Router, path: &str, code: u16) -> (axum::http::HeaderMap, Vec<u8>) {
    let response = router
        .clone()
        .oneshot(Request::builder().uri(path).body(Body::empty()).unwrap())
        .await
        .unwrap();
    let (parts, body) = response.into_parts();
    let data = to_bytes(body, 1024 * 1024).await.unwrap();
    assert_eq!(
        parts.status.as_u16(),
        code,
        "{path}: {}",
        String::from_utf8_lossy(&data)
    );
    (parts.headers, data.to_vec())
}

async fn owner(router: &Router, method: &str, path: &str, body: Vec<u8>) -> Value {
    let response = router
        .clone()
        .oneshot(
            Request::builder()
                .method(method)
                .uri(path)
                .header("Authorization", "Bearer plugin-preview-tests")
                .header(CONTENT_TYPE, "application/json")
                .body(Body::from(body))
                .unwrap(),
        )
        .await
        .unwrap();
    let (parts, body) = response.into_parts();
    let data: Value = serde_json::from_slice(&to_bytes(body, 1024 * 1024).await.unwrap()).unwrap();
    assert!(parts.status.is_success(), "{path}: {data}");
    data
}

#[test]
fn public_language_choices_are_validated_and_only_include_published_pairs() {
    let settings = json!({"siteTitle":"原名","siteDescription":"本站简介",
        "i18n":{"enabled":true,"defaultLanguage":"en",
            "en":{"siteTitle":"A journal","navigation":[{"id":"about","label":"About","private":"hidden"}]},
            "posts":[{"zh":"first","en":"first-en"},{"zh":"other","en":"draft-en"},{"zh":"gone","en":"gone-en"}]}});
    validate_settings(&settings).unwrap();
    let mut config = public_settings(settings.clone());
    let doc = json!({"articles":[
        {"slug":"first","publishedAt":"2020-01-01T00:00:00Z"},
        {"slug":"first-en","publishedAt":"2020-01-01T00:00:00Z"},
        {"slug":"other","publishedAt":"2020-01-01T00:00:00Z"},
        {"slug":"draft-en","publishedAt":"2020-01-01T00:00:00Z","status":"draft"},
        {"slug":"gone","publishedAt":"2020-01-01T00:00:00Z"}
    ]});
    crate::publication::filter_translations(&mut config, &doc, Utc::now().timestamp_millis())
        .unwrap();
    assert_eq!(
        config["i18n"]["posts"],
        json!([{"zh":"first","en":"first-en"}])
    );
    assert_eq!(config["i18n"]["en"]["siteTitle"], "A journal");
    assert!(!config.to_string().contains("hidden"));
    for invalid in [
        json!({"defaultLanguage":"fr"}),
        json!({"posts":[{"zh":"same","en":"same"}]}),
        json!({"posts":[{"zh":"../secret","en":"ok"}]}),
    ] {
        let mut bad = settings.clone();
        bad["i18n"] = invalid;
        assert!(validate_settings(&bad).is_err());
    }
}

#[tokio::test]
async fn snapshot_tracks_timed_articles_and_pages_without_a_write() {
    let pool = db::open("sqlite::memory:").await.unwrap();
    let state = Arc::new(app::Service {
        pool,
        media: MediaStore::temporary(),
        cache: Cache::new(true, None, 1024 * 1024).unwrap(),
        base_url: None,
        token: None,
        origins: vec![],
    });
    let mut conn = state.pool.acquire().await.unwrap();
    db::save(&mut conn, SETTINGS, b"siteTitle: Test\nsiteDescription: ''")
        .await
        .unwrap();
    let article = json!({"id":"post","slug":"post","publishedAt":"2031-01-01T00:00:00Z"});
    let page = json!({"id":"page","slug":"page","publishedAt":"2031-01-01T00:00:01Z"});
    db::index(&mut conn, &article, "article", 0, None)
        .await
        .unwrap();
    crate::pages::index(&mut conn, &page, "page", None)
        .await
        .unwrap();
    drop(conn);
    let due = date_ms(field(&article, "publishedAt")).unwrap();
    let snapshot = async |time| settings_at(&state, time).await.unwrap().0;
    let before = snapshot(due - 1).await;
    let first = snapshot(due).await;
    let second = snapshot(due + 1000).await;
    assert_ne!(before, first);
    assert_eq!(first, snapshot(due + 999).await);
    assert_ne!(first, second);
    assert_eq!(second, snapshot(due + 1001).await);
}

#[tokio::test]
async fn enabled_plugin_pages_only_are_indexed_and_shareable() {
    let pool = db::open("sqlite::memory:").await.unwrap();
    crate::plugins::start(pool.clone()).await.unwrap();
    let settings = json!({"siteTitle":"测试","siteDescription":"站点描述","sitemap":{"enabled":true},
        "seo":{"fallbackOgImage":"https://images.example/fallback.png"}});
    db::save(
        &mut pool.acquire().await.unwrap(),
        SETTINGS,
        &yaml(&settings).unwrap(),
    )
    .await
    .unwrap();
    let router = app::router(Arc::new(app::Service {
        pool,
        media: MediaStore::temporary(),
        cache: Cache::new(true, None, 1024 * 1024).unwrap(),
        base_url: Some("https://blog.example/".into()),
        token: Some(app::digest("plugin-preview-tests")),
        origins: vec![],
    }));
    let file = include_bytes!("../../../docs/plugins/examples/page.json").to_vec();
    let preview = owner(&router, "POST", "/api/admin/plugins/inspect", file.clone()).await;
    let install = format!(
        "/api/admin/plugins/install?grants=ui.public&sha256={}",
        preview["sha256"].as_str().unwrap()
    );
    owner(&router, "POST", &install, file).await;
    let control = "/api/admin/plugins/example.reading";
    let preview_path = "/share/plugins/example.reading/reading";
    let image_path = "/share/images/plugins/example.reading/reading";
    for action in ["disable", "enable", "disable"] {
        owner(
            &router,
            "PUT",
            control,
            json!({"action":action}).to_string().into_bytes(),
        )
        .await;
        let map = String::from_utf8(call(&router, "/sitemap.xml", 200).await.1).unwrap();
        assert_eq!(
            map.contains("https://blog.example/reading-guide"),
            action == "enable"
        );
        if action == "enable" {
            let doc = String::from_utf8(call(&router, preview_path, 200).await.1).unwrap();
            assert!(doc.contains(image_path));
            let image = call(&router, image_path, 307).await;
            assert_eq!(image.0[LOCATION], "https://images.example/fallback.png");
            let initial = String::from_utf8(
                call(&router, "/api/public/document/reading-guide", 200)
                    .await
                    .1,
            )
            .unwrap();
            assert!(initial.contains("<h1>阅读指南</h1>"));
            assert!(initial.contains("怎样查找文章和订阅更新。"));
            assert!(
                initial.contains(r#"rel="canonical" href="https://blog.example/reading-guide""#)
            );
            assert!(initial.contains(image_path));
        } else {
            call(&router, preview_path, 404).await;
            call(&router, image_path, 404).await;
            call(&router, "/api/public/document/reading-guide", 404).await;
        }
    }
}

#[test]
fn missing_page_uses_the_site_default_and_respects_enabled_reader_preferences() {
    let disabled =
        document::missing_page(&json!({"i18n":{"enabled":false,"defaultLanguage":"en"}}));
    assert!(disabled.contains("<title>找不到页面</title>"));
    assert!(!disabled.contains("localStorage"));
    let enabled = document::missing_page(
        &json!({"siteTitle":"private-site-marker","i18n":{"enabled":true,"defaultLanguage":"en"}}),
    );
    assert!(enabled.contains(r#"<html lang="en">"#));
    assert!(enabled.contains("<title>Page not found</title>"));
    assert!(enabled.contains("qs.readerLanguage"));
    assert!(enabled.contains(r#"href="/archives">Browse archives</a>"#));
    assert!(!enabled.contains("private-site-marker"));
    assert!(!enabled.contains("/assets/reader.js"));
}

#[tokio::test]
async fn bundled_frontend_and_api_are_served_from_one_listener() {
    let root = tempfile::tempdir().unwrap();
    let web = root.path();
    for dir in ["admin", "assets"] {
        std::fs::create_dir(web.join(dir)).unwrap();
    }
    for path in [
        "admin/index.html",
        "favicon.ico",
        "assets/admin.css",
        "assets/site.css",
        "assets/reader.js",
        "assets/reader.css",
        "assets/chunk-123.js",
        "assets/private.txt",
    ] {
        std::fs::write(web.join(path), path).unwrap();
    }
    assert!(crate::web::routes(web).is_err());
    std::fs::write(web.join("assets/admin.js"), "admin").unwrap();
    let app = Arc::new(app::Service {
        pool: db::open("sqlite::memory:").await.unwrap(),
        media: MediaStore::temporary(),
        cache: Cache::new(false, None, 1024).unwrap(),
        base_url: None,
        token: None,
        origins: vec![],
    });
    let router = app::with_web(app, crate::web::routes(web).unwrap(), og::Images::new(None));
    let (headers, body) = call(&router, "/admin/?page=library", 200).await;
    assert_eq!(body, b"admin/index.html");
    assert_eq!(headers[CACHE_CONTROL], "no-store");
    assert_eq!(
        call(&router, "/admin?foo=1", 308).await.0[LOCATION],
        "/admin/?foo=1"
    );
    assert_eq!(
        call(&router, "/index.html?foo=1", 308).await.0[LOCATION],
        "/?foo=1"
    );
    assert_eq!(
        call(&router, "/search/page/3?q=demo&page=4", 308).await.0[LOCATION],
        "/search?q=demo&page=3"
    );
    for (path, mime) in [
        ("/assets/admin.js", "text/javascript"),
        ("/assets/chunk-123.js", "text/javascript"),
        ("/assets/site.css", "text/css"),
        ("/favicon.ico", "image/x-icon"),
        ("/healthz", "application/json"),
    ] {
        let (headers, bytes) = call(&router, path, 200).await;
        assert!(!bytes.is_empty());
        assert!(headers[CONTENT_TYPE].to_str().unwrap().starts_with(mime));
    }
    for path in [
        "/assets/private.txt",
        "/assets/missing.js",
        "/admin/missing.js",
        "/runtime-config.json",
        "/api/unknown",
        "/admin/%2E%2E/private",
    ] {
        call(&router, path, 404).await;
    }
    call(&router, "/api/admin/settings", 401).await;
}

#[tokio::test]
async fn public_share_images_feed_and_sitemap() {
    let pool = db::open("sqlite::memory:").await.unwrap();
    let media = MediaStore::temporary();
    let router = app::router(Arc::new(app::Service {
        pool: pool.clone(),
        media: media.clone(),
        cache: Cache::new(true, None, 1024 * 1024).unwrap(),
        base_url: Some("https://blog.example/".into()),
        token: None,
        origins: vec![],
    }));
    let mut settings = json!({"siteTitle":"博客 & 日志","siteDescription":"简介","author":{"name":"作者"},
        "articleRoutes":{"postsId":true,"postSlug":true,"postId":true},
        "pagination":{"postsPerPage":1},"categories":[{"id":"tech","name":"技术","color":"#111"}],
        "seo":{"rss":{"enabled":true},"keywords":["Rust & Web","中文"],"twitterHandle":"@blog","fallbackOgImage":"https://images.example/fallback.jpg"},
        "sitemap":{"enabled":true,"changefreq":"monthly","priority":0.85}});
    let post = json!({"id":"demo","slug":"中文","title":"示例 </script> & 标题","excerpt":"测试","categoryId":"tech",
        "publishedAt":"2025-01-01T00:00:00Z","updatedAt":"2025-01-05T00:00:00Z","tags":["中文"],
        "imageUrl":"/uploads/cover.png?x=1","contentPath":"content/doc/demo.md"});
    let remote = json!({"id":"second","slug":"second-story","title":"Remote","categoryId":"tech",
        "publishedAt":"2024-01-01T00:00:00Z","tags":["中文"],"pinned":true,
        "imageUrl":"https://images.example/cover.jpg?a=1&b=2"});
    let mut hidden = post.clone();
    hidden["id"] = json!("waiting");
    hidden["slug"] = json!("scheduled");
    hidden["publishedAt"] = json!("2999-01-01T00:00:00Z");
    let mut page = remote.clone();
    page["slug"] = json!("guide");
    page["id"] = json!("page-id");
    page["contentPath"] = json!("content/pages/guide.md");
    {
        let mut tx = pool.begin().await.unwrap();
        db::lock(&mut tx).await.unwrap();
        db::save(&mut tx, SETTINGS, &yaml(&settings).unwrap())
            .await
            .unwrap();
        db::save(&mut tx, FRIENDS, b"links: []\n").await.unwrap();
        media
            .save(&mut tx, "public/uploads/cover.png", b"cover-bytes")
            .await
            .unwrap()
            .keep();
        db::save(
            &mut tx,
            "content/doc/demo.md",
            "## 可直接阅读\n\n这是 **文章正文**。".as_bytes(),
        )
        .await
        .unwrap();
        db::save(&mut tx, "content/pages/guide.md", b"An independent page.")
            .await
            .unwrap();
        db::index(&mut tx, &post, "", 0, None).await.unwrap();
        db::index(&mut tx, &remote, "", 1, None).await.unwrap();
        db::index(&mut tx, &hidden, "", 2, None).await.unwrap();
        crate::pages::index(&mut tx, &page, "", None).await.unwrap();
        tx.commit().await.unwrap();
    }
    let image_path = "/share/images/articles/demo";
    let preview = call(&router, "/share/images/site", 307).await;
    assert_eq!(preview.0[LOCATION], "https://images.example/fallback.jpg");
    for route in [
        "",
        "/page/2",
        "/category/tech",
        "/tags/%E4%B8%AD%E6%96%87/page/2",
        "/tags",
        "/archives",
        "/about",
        "/search?q=tech",
        "/search?q=unknown&page=2",
        "/search?q=tech&page=99",
        "/category/tech?page=999",
        "/about?page=0",
        "/friends?page=bad",
        "/search?q=%E4%B8%AD%E6%96%87&page=2",
    ] {
        let endpoint = if route.is_empty() {
            "/".to_string()
        } else {
            route.to_owned()
        };
        let raw = String::from_utf8(call(&router, &endpoint, 200).await.1).unwrap();
        assert!(raw.contains("reader-fallback"));
        assert!(raw.contains("/assets/reader.css"));
        assert!(raw.contains(r#"property="og:image""#));
        assert!(raw.contains("twitter:card"));
        assert!(raw.contains(r#"rel="canonical" href="https://blog.example/"#));
        assert_eq!(raw.contains("noindex"), route.starts_with("/search"));
        assert!(!raw.contains("scheduled"));
        if route == "/page/2" {
            assert!(raw.contains("示例 &lt;/script&gt; &amp; 标题"));
            assert!(!raw.contains("second-story"));
        }
    }
    for route in [
        "page/0",
        "page/999",
        "category/missing",
        "category/tech/page/3",
        "tags/missing",
    ] {
        call(&router, &format!("/api/public/document/{route}"), 404).await;
    }
    let html = String::from_utf8(call(&router, "/share/demo", 200).await.1).unwrap();
    let api = "https://blog.example";
    assert!(html.contains(&format!(
        r#"property="og:image" content="{api}{image_path}""#
    )));
    assert!(html.contains("https://blog.example/posts/%E4%B8%AD%E6%96%87"));
    assert!(html.contains("application/rss+xml"));
    assert!(html.contains("article:modified_time"));
    assert!(html.contains(r#"<meta name="keywords" content="Rust &amp; Web, 中文">"#));
    assert!(html.contains(r#"<meta name="twitter:creator" content="@blog">"#));
    assert_eq!(html.matches("</script>").count(), 1);
    for path in [
        "/api/public/document/posts/%E4%B8%AD%E6%96%87",
        "/api/public/document/post/demo/",
        "/posts/%E4%B8%AD%E6%96%87?utm_source=chat",
        "/post/demo",
    ] {
        let (headers, body) = call(&router, path, 200).await;
        let html = String::from_utf8(body).unwrap();
        assert_eq!(headers[CACHE_CONTROL], "no-store");
        assert!(
            headers[CONTENT_TYPE]
                .to_str()
                .unwrap()
                .starts_with("text/html")
        );
        assert!(html.contains("<h2>可直接阅读</h2>"));
        assert!(html.contains("<strong>文章正文</strong>"));
        assert!(
            html.contains(
                r#"rel="canonical" href="https://blog.example/posts/%E4%B8%AD%E6%96%87""#
            )
        );
        assert!(html.contains(&format!(
            r#"property="og:image" content="{api}{image_path}""#
        )));
        assert!(html.contains(r#"src="/assets/reader.js""#));
        assert!(html.contains(r#"href="/assets/reader.css""#));
        assert!(!html.contains("http-equiv"));
    }
    let page_html = call(&router, "/pages/guide", 200).await.1;
    assert!(
        String::from_utf8(page_html)
            .unwrap()
            .contains("<p>An independent page.</p>")
    );
    for path in [
        "/posts/scheduled",
        "/posts/missing",
        "/pages/missing",
        "/api/public/document/posts/scheduled",
        "/api/public/document/posts/missing",
        "/api/public/document/pages/missing",
        "/api/public/document/unknown",
    ] {
        let (headers, html) = call(&router, path, 404).await;
        assert_eq!(headers[CACHE_CONTROL], "no-store");
        assert!(
            String::from_utf8(html)
                .unwrap()
                .contains(r#"name="robots" content="noindex""#)
        );
    }
    let image = call(&router, image_path, 200).await;
    assert_eq!(image.0[CONTENT_TYPE], "image/png");
    assert_eq!(image.0[CACHE_CONTROL], "no-store");
    assert_eq!(image.1, b"cover-bytes");
    for path in [
        "/share/images/articles/second",
        "/share/images/pages/page-id",
    ] {
        let reply = call(&router, path, 307).await;
        assert_eq!(
            reply.0[LOCATION],
            "https://images.example/cover.jpg?a=1&b=2"
        );
    }
    call(&router, "/share/waiting", 404).await;
    call(&router, "/share/images/articles/waiting", 404).await;
    let feed = String::from_utf8(call(&router, "/rss.xml", 200).await.1).unwrap();
    assert_eq!(feed.matches("<item>").count(), 2);
    assert!(feed.contains("<title>博客 &amp; 日志 RSS</title>"));
    assert!(feed.contains("<lastBuildDate>Sun, 05 Jan 2025 00:00:00 GMT</lastBuildDate>"));
    assert!(feed.find("%E4%B8%AD").unwrap() < feed.find("second-story").unwrap());
    let map = String::from_utf8(call(&router, "/sitemap.xml", 200).await.1).unwrap();
    assert!(map.contains("</lastmod><changefreq>monthly</changefreq><priority>0.85</priority>"));
    assert!(map.contains(
        "https://blog.example/</loc><changefreq>daily</changefreq><priority>1</priority>"
    ));
    for path in [
        "/page/2",
        "/category/tech/page/2",
        "/tags/%E4%B8%AD%E6%96%87/page/2",
        "/pages/guide",
    ] {
        assert!(map.contains(&format!("https://blog.example{path}</loc>")));
    }
    assert!(!map.contains("/page/1") && !map.contains("scheduled") && !map.contains("/share/"));
    {
        let mut tx = pool.begin().await.unwrap();
        db::lock(&mut tx).await.unwrap();
        db::remove_index(&mut tx, "demo").await.unwrap();
        let mut draft = post;
        draft["draft"] = json!(true);
        db::index(&mut tx, &draft, "", 0, None).await.unwrap();
        settings["seo"]["rss"]["enabled"] = json!(false);
        settings["sitemap"]["enabled"] = json!(false);
        db::save(&mut tx, SETTINGS, &yaml(&settings).unwrap())
            .await
            .unwrap();
        tx.commit().await.unwrap();
    }
    for path in [
        "/share/demo",
        image_path,
        "/uploads/cover.png",
        "/posts/%E4%B8%AD%E6%96%87",
        "/rss.xml",
        "/sitemap.xml",
        "/api/public/document/posts/%E4%B8%AD%E6%96%87",
    ] {
        call(&router, path, 404).await;
    }
    let page = String::from_utf8(call(&router, "/share/pages/page-id", 200).await.1).unwrap();
    assert!(!page.contains("application/rss+xml"));
    assert!(page.contains("https://blog.example/pages/guide"));
}

#[tokio::test]
async fn playback_requires_a_public_reference_and_keeps_downloads() {
    let pool = db::open("sqlite::memory:").await.unwrap();
    let media = MediaStore::temporary();
    let router = app::router(Arc::new(app::Service {
        pool: pool.clone(),
        media: media.clone(),
        cache: Cache::new(true, None, 1024 * 1024).unwrap(),
        base_url: None,
        token: None,
        origins: vec![],
    }));
    let mut tx = pool.begin().await.unwrap();
    db::lock(&mut tx).await.unwrap();
    for file in ["public/files/song.mp3", "public/files/future.mp4"] {
        media
            .save(&mut tx, file, b"ID30123456789")
            .await
            .unwrap()
            .keep();
    }
    let post =
        json!({"id":"sound","slug":"sound","title":"Audio","publishedAt":"2021-01-01T00:00:00Z"});
    db::index(
        &mut tx,
        &post,
        "@[audio](/files/song.mp3 \"My recording\")",
        0,
        None,
    )
    .await
    .unwrap();
    let hidden = json!({"id":"film","slug":"film","title":"Video","draft":true,"publishedAt":"2021-01-01T00:00:00Z"});
    db::index(&mut tx, &hidden, "@[video](/files/future.mp4)", 1, None)
        .await
        .unwrap();
    tx.commit().await.unwrap();
    let (headers, body) = call(&router, "/files/song.mp3", 200).await;
    assert_eq!(headers[CONTENT_DISPOSITION], "attachment");
    assert_eq!(headers[ACCEPT_RANGES], "bytes");
    assert_eq!(body, b"ID30123456789");
    for (file, range, code) in [
        ("future.mp4", "bytes=0-1", 404),
        ("song.mp3", "bytes=99-", 416),
        ("song.mp3", "bytes=3-5", 206),
    ] {
        let req = Request::builder()
            .uri(format!("/files/{file}"))
            .header(RANGE, range)
            .body(Body::empty())
            .unwrap();
        let response = router.clone().oneshot(req).await.unwrap();
        assert_eq!(response.status().as_u16(), code);
        if code == 206 {
            assert_eq!(response.headers()[CONTENT_RANGE], "bytes 3-5/13");
            assert_eq!(response.headers()[CONTENT_TYPE], "audio/mpeg");
            assert!(!response.headers().contains_key(CONTENT_DISPOSITION));
            assert_eq!(
                &to_bytes(response.into_body(), 80).await.unwrap()[..],
                b"012"
            );
        }
    }
}

#[test]
fn media_ranges_are_bounded() {
    assert_eq!(byte_range("bytes=0-0", 90), Some(0..1));
    assert_eq!(byte_range("bytes=80-100", 90), Some(80..90));
    assert_eq!(byte_range("bytes=60-", 90), Some(60..90));
    assert_eq!(byte_range("bytes=-2", 90), Some(88..90));
    assert_eq!(byte_range("bytes=-500", 90), Some(0..90));
    for invalid in [
        "bytes=",
        "bytes=1-0",
        "bytes=90-",
        "bytes=-0",
        "bytes=0-1,4-5",
        "bytes=+1-4",
        "bytes=0-999999999999999999999999",
    ] {
        assert_eq!(byte_range(invalid, 90), None);
    }
}

#[tokio::test]
async fn search_matches_visible_content_and_tag_pages_respect_exact_case() {
    let pool = db::open("sqlite::memory:").await.unwrap();
    let mut conn = pool.acquire().await.unwrap();
    db::save(
        &mut conn,
        SETTINGS,
        &yaml(&json!({"siteTitle":"test","pagination":{"postsPerPage":120}})).unwrap(),
    )
    .await
    .unwrap();
    for (i, (tag, body)) in [
        ("AI", "![cover](assets/file.png)\n\n~~~\nAPI\n~~~"),
        ("ai", "[link](https://example.org/image.png)"),
        ("AI", "正文 **API** 文字"),
    ]
    .iter()
    .enumerate()
    {
        let id = format!("id-{i}");
        let m = json!({"id":id,"slug":id,"title":"API","tags":[tag,format!("tag-{i}")],"publishedAt":"2022-01-01T00:00:00Z"});
        db::index(&mut conn, &m, body, i, None).await.unwrap();
    }
    let mut query = List {
        q: "png".into(),
        sort: "relevance".into(),
        page_size: 120,
        ..Default::default()
    };
    assert_eq!(
        db::list(&mut conn, &query, false).await.unwrap()["total"],
        0
    );
    for (id, draft, date) in [
        ("draft", true, "2020-01-01T00:00:00Z"),
        ("future", false, "2999-01-01T00:00:00Z"),
    ] {
        let meta = json!({"id":id,"slug":id,"draft":draft,"title":"private","publishedAt":date});
        db::index(&mut conn, &meta, "unreleased", 4, None)
            .await
            .unwrap();
    }
    let index = db::search_index(&mut conn, 1).await.unwrap();
    assert_eq!(index["total"], 3);
    assert_eq!(index["items"][2]["content"], "正文 API 文字");
    assert!(!index.to_string().contains("unreleased"));
    assert!(!index.to_string().contains("png"));
    assert_eq!(
        db::search_index(&mut conn, 2).await.unwrap()["items"],
        json!([])
    );
    query.q = "api".into();
    let ranked = db::list(&mut conn, &query, false).await.unwrap();
    assert_eq!(ranked["pageSize"], 120);
    assert_eq!(ranked["items"][0]["id"], "id-2");
    assert_eq!(ranked["items"][0]["snippet"], "正文 API 文字");
    query.q.clear();
    query.tag = "AI".into();
    query.page_size = 1;
    let first = db::list(&mut conn, &query, false).await.unwrap();
    assert_eq!(first["total"], 2);
    assert_eq!(first["relatedTags"], json!(["tag-0", "tag-2"]));
    query.tag = "ai".into();
    assert_eq!(
        db::list(&mut conn, &query, false).await.unwrap()["total"],
        1
    );
}

#[test]
fn scheduled_article_metadata_and_language_are_consistent() {
    let settings = json!({"siteTitle":"站点","author":{"name":"作者"},"seo":{"siteUrl":"https://blog.example"},
        "i18n":{"enabled":true,"defaultLanguage":"zh-CN","en":{"siteTitle":"English & Co.","author":"Alex"},
            "posts":[{"zh":"cn","en":"intro"}]}});
    let meta = json!({"slug":"intro","title":"Introduction","publishedAt":"2026-12-26T10:00:00+08:00","updatedAt":"2026-12-26T01:30:00Z"});
    let head = document_head(&settings, &meta, "/posts/intro", "/image").unwrap();
    assert!(head.contains("Introduction | English &amp; Co."));
    assert!(head.contains(r#""inLanguage":"en""#));
    assert!(head.contains("Alex"));
    assert!(head.contains(r#""dateModified":"2026-12-26T10:00:00+08:00""#));
    let mut xml = String::new();
    sitemap_url(&mut xml, "/posts/intro", "daily", 1.0, Some(&meta));
    assert!(xml.contains("<lastmod>2026-12-26T10:00:00+08:00</lastmod>"));
    assert_eq!(Identity::new(&settings, Some("cn")).title, "站点");
}
