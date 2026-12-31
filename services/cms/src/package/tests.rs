use super::*;
use crate::{
    app::{Service, digest, router},
    cache::Cache,
};
use axum::{
    Router,
    body::{Body, to_bytes},
    http::Request,
};
use std::sync::Arc;
use tower::ServiceExt;

fn fixture() -> Files {
    Files::from([
        (SETTINGS.into(),b"siteTitle: Blog\nsiteDescription: demo\ncategories: [{id: tech, name: Tech, color: '#abc'}]\nseo: {siteUrl: 'https://blog.example'}\n".to_vec()),
        (FRIENDS.into(),b"links: []\n".to_vec()),
        (DOC.into(),br#"articles:
  - {id: "24", title: "Example", excerpt: "", categoryId: design, slug: first, contentPath: content/doc/original.md, publishedAt: "2021-01-01T03:00:00+08:00"}
  - {id: "25", title: Later, excerpt: "", slug: later, contentPath: content/doc/future.md, publishedAt: "2999-01-01T00:00:00Z"}
pages:
  - {id: "24", title: Page, excerpt: "", slug: page, contentPath: content/pages/index.md, publishedAt: "2020-01-01T00:00:00Z"}
"#.to_vec()),
        ("content/doc/original.md".into(),b"original".to_vec()),
        ("content/doc/future.md".into(),b"![private](/future.png)".to_vec()),
        ("content/doc/草稿 1.markdown".into(),b"# Draft\n![draft](/draft.png)".to_vec()),
        ("content/pages/index.md".into(),b"page ![public](/front.png)".to_vec()),
        ("public/front.png".into(),b"front".to_vec()),
        ("public/draft.png".into(),b"draft".to_vec()),
        ("public/future.png".into(),b"later".to_vec()),
    ])
}

async fn call(app: &Router, method: &str, path: &str, body: Vec<u8>, code: u16) -> Vec<u8> {
    let req = Request::builder()
        .method(method)
        .uri(path)
        .header("authorization", "Bearer test-only")
        .header("content-type", "application/json")
        .body(Body::from(body))
        .unwrap();
    let response = app.clone().oneshot(req).await.unwrap();
    let result = response.status().as_u16();
    let data = to_bytes(response.into_body(), LIMIT).await.unwrap();
    assert_eq!(result, code, "{path} {}", String::from_utf8_lossy(&data));
    data.to_vec()
}
async fn scan(app: &Router, files: &Files) -> Value {
    let raw = call(
        app,
        "POST",
        "/api/admin/import?dryRun=true",
        archive(files.clone()).unwrap(),
        200,
    )
    .await;
    serde_json::from_slice(&raw).unwrap()
}
async fn write(app: &Router, files: &Files, options: Value, dry: bool, code: u16) -> Value {
    let mut data = format!("{options}\n").into_bytes();
    data.extend(archive(files.clone()).unwrap());
    let resp = call(
        app,
        "POST",
        &format!("/api/admin/import?review=true&dryRun={dry}"),
        data,
        code,
    )
    .await;
    serde_json::from_slice(&resp).unwrap()
}
async fn exercise(url: &str) {
    let pool = db::open(url).await.unwrap();
    let store = MediaStore::temporary();
    let app = router(Arc::new(Service {
        pool: pool.clone(),
        media: store.clone(),
        cache: Cache::new(false, None, 1024).unwrap(),
        token: Some(digest("test-only")),
        origins: vec![],
        base_url: None,
    }));
    let initial = fixture();
    let preview = scan(&app, &initial).await;
    assert_eq!(preview["unlisted"], json!(["content/doc/草稿 1.markdown"]));
    assert_eq!(preview["unknownCategories"], json!(["design"]));
    assert_eq!(preview["pages"], 1);
    let decisions = json!({"snapshot":preview["snapshot"],"drafts":preview["unlisted"],"categoryMap":{"design":"tech"}});
    let checked = write(&app, &initial, decisions.clone(), true, 200).await;
    assert_eq!(checked["added"], 4);
    call(&app, "GET", "/api/admin/settings", vec![], 404).await;
    assert!(
        store
            .read(&mut pool.acquire().await.unwrap(), "public/front.png")
            .await
            .unwrap()
            .is_none()
    );
    write(&app, &initial, decisions.clone(), false, 200).await;
    assert_eq!(
        db::file(&mut pool.acquire().await.unwrap(), "public/front.png")
            .await
            .unwrap(),
        Some(vec![])
    );
    write(&app, &initial, decisions, false, 409).await;
    let version = db::revision(&mut pool.acquire().await.unwrap())
        .await
        .unwrap();
    let repeat = import(&pool, &store, initial.clone(), false, false)
        .await
        .unwrap();
    assert_eq!(repeat.added, 0);
    assert_eq!(repeat.articles, 3);
    assert_eq!(
        db::revision(&mut pool.acquire().await.unwrap())
            .await
            .unwrap(),
        version
    );

    let index: Value = serde_json::from_slice(
        &call(&app, "GET", "/api/admin/export?report=true", vec![], 200).await,
    )
    .unwrap();
    for field in ["articles", "assets", "pages", "drafts", "scheduled"] {
        assert_eq!(index[field], 1, "{field}");
    }
    let url = format!("/api/admin/export?snapshot={}", field(&index, "snapshot"));
    let zip = call(&app, "GET", &url, vec![], 200).await;
    let contents = unpack(&zip).unwrap();
    assert_eq!(index["files"].as_array().unwrap().len(), contents.len());
    assert_eq!(index["siteUrl"], "https://blog.example");
    assert_eq!(index["reimportWarnings"], json!([]));
    for item in index["files"].as_array().unwrap() {
        assert_eq!(item["bytes"], contents[field(item, "name")].len());
    }
    assert!(!contents.contains_key("public/future.png"));
    assert!(!contents.contains_key("public/draft.png"));
    assert_eq!(contents["public/front.png"], b"front");
    assert_eq!(
        document(&contents, DOC).unwrap()["articles"][0]["categoryId"],
        "tech"
    );

    let mut source = initial.clone();
    source.insert("content/doc/original.md".into(), b"incoming".to_vec());
    source.insert("content/pages/index.md".into(), b"incoming page".to_vec());
    let update = scan(&app, &source).await;
    assert_eq!(update["updated"], 2);
    let article = "/api/admin/articles/24";
    let page = "/api/admin/pages/24";
    for (source, dest, content) in [
        (article, article, "current"),
        (page, page, "current page"),
        (
            article,
            "/api/admin/drafts/article/24",
            "unpublished changes",
        ),
    ] {
        let item: Value =
            serde_json::from_slice(&call(&app, "GET", source, vec![], 200).await).unwrap();
        let change = json!({"content":content, "editVersion":item["editVersion"]});
        call(&app, "PUT", dest, change.to_string().into_bytes(), 200).await;
    }
    write(
        &app,
        &source,
        json!({"snapshot":update["snapshot"]}),
        false,
        409,
    )
    .await;
    call(&app, "GET", &url, vec![], 409).await;
    let conflict = scan(&app, &source).await;
    assert_eq!(conflict["conflicts"], 2);
    assert!(
        conflict["changes"]
            .as_array()
            .unwrap()
            .iter()
            .any(|v| field(v, "key") == "article:24"
                && field(v, "local").contains("current")
                && field(v, "incoming").contains("incoming"))
    );
    write(
        &app,
        &source,
        json!({"snapshot":conflict["snapshot"]}),
        false,
        409,
    )
    .await;
    let choice = json!({"snapshot":conflict["snapshot"],"choices":{"article:24":"keep","page:24":"incoming"}});
    let applied = write(&app, &source, choice, false, 200).await;
    assert_eq!(applied["updated"], 1);
    let after = db::all_files(&mut pool.acquire().await.unwrap())
        .await
        .unwrap();
    assert_eq!(after["content/doc/original.md"], b"current");
    assert_eq!(after["content/pages/index.md"], b"incoming page");
    let summary: Value = serde_json::from_slice(
        &call(&app, "GET", "/api/admin/export?report=true", vec![], 200).await,
    )
    .unwrap();
    assert_eq!(summary["revisions"], 1);
    assert!(!summary.to_string().contains("unpublished changes"));
    let mut media = source.clone();
    media.insert("public/front.png".into(), b"overwritten".to_vec());
    let issue = scan(&app, &media).await;
    assert_eq!(issue["conflicts"], 1);
    assert_eq!(issue["changes"][0]["canReplace"], false);
    let retain = json!({"snapshot":issue["snapshot"],"choices":{"media:public/front.png":"keep","article:24":"keep"}});
    write(&app, &media, retain, false, 200).await;
    assert_eq!(
        store
            .read(&mut pool.acquire().await.unwrap(), "public/front.png")
            .await
            .unwrap()
            .unwrap(),
        b"front"
    );
    media.remove("public/front.png");
    media.insert("public/FRONT.PNG".into(), b"front".to_vec());
    let collision = scan(&app, &media).await;
    assert_eq!(collision["conflicts"], 1);
    let first = &collision["changes"][0];
    assert_eq!(first["key"], "media:public/FRONT.PNG");
    assert!(field(first, "local").contains("public/front.png\n5 字节"));
    pool.close().await;
}

#[tokio::test]
async fn migration_sqlite() {
    exercise("sqlite::memory:").await;
}

#[tokio::test]
async fn import_and_undo_do_not_reactivate_stale_editors() {
    let pool = db::open("sqlite::memory:").await.unwrap();
    let media = MediaStore::temporary();
    let mut source = fixture();
    source.insert(ABOUT.into(), b"old biography".to_vec());
    import(&pool, &media, source.clone(), false, true)
        .await
        .unwrap();
    let app = router(Arc::new(Service {
        pool: pool.clone(),
        media: media.clone(),
        cache: Cache::new(false, None, 1024).unwrap(),
        token: Some(digest("test-only")),
        origins: vec![],
        base_url: None,
    }));
    let read = async |path: &str| {
        serde_json::from_slice::<Value>(&call(&app, "GET", path, vec![], 200).await).unwrap()
    };
    let article = "/api/admin/articles/24";
    let page = "/api/admin/pages/24";
    let about = "/api/admin/about";
    let unchanged = "/api/admin/articles/25";
    let untouched = read(unchanged).await;
    let before = [read(article).await, read(page).await, read(about).await];
    let mut changed = source.clone();
    for path in ["content/doc/original.md", "content/pages/index.md", ABOUT] {
        changed.insert(path.into(), b"replacement".to_vec());
    }
    for files in [changed, source] {
        import(&pool, &media, files, false, false).await.unwrap();
    }
    for (uri, previous) in [article, page, about].into_iter().zip(before) {
        let current = read(uri).await;
        assert_eq!(current["content"], previous["content"]);
        assert_ne!(current["editVersion"], previous["editVersion"]);
        call(&app, "PUT", uri, previous.to_string().into_bytes(), 412).await;
    }
    assert_eq!(untouched, read(unchanged).await);
}

#[tokio::test]
async fn preflight_and_failed_batch_leave_no_media_on_disk() {
    let pool = db::open("sqlite::memory:").await.unwrap();
    let dir = tempfile::tempdir().unwrap();
    let store = MediaStore::open(dir.path().to_owned()).await.unwrap();
    import(&pool, &store, fixture(), true, false).await.unwrap();
    assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 0);
    // The second object fails after the first has already been staged.
    sqlx::query(
        "CREATE TRIGGER stop_batch BEFORE INSERT ON cms_media_files
         WHEN EXISTS (SELECT 1 FROM cms_media_files)
         BEGIN SELECT RAISE(ABORT, 'test rollback'); END",
    )
    .execute(&pool)
    .await
    .unwrap();
    assert!(
        import(&pool, &store, fixture(), false, false)
            .await
            .is_err()
    );
    assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 0);
    assert!(
        db::all_files(&mut pool.acquire().await.unwrap())
            .await
            .unwrap()
            .is_empty()
    );
    sqlx::query("DROP TRIGGER stop_batch")
        .execute(&pool)
        .await
        .unwrap();
    import(&pool, &store, fixture(), false, false)
        .await
        .unwrap();
    assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 3);
    import(&pool, &store, fixture(), false, false)
        .await
        .unwrap();
    assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 3);
}

fn with_links(ids: &[&str]) -> Files {
    let mut files = fixture();
    let links: Vec<_> = ids
        .iter()
        .map(|id| {
            json!({
                "id":id,"name":id,"url":"https://example.org","avatar":"/front.png","description":""
            })
        })
        .collect();
    files.insert(FRIENDS.into(), yaml(&json!({"links":links})).unwrap());
    files
}

#[test]
fn friend_order_is_three_way_and_replayable() {
    let original = with_links(&["a", "b", "c"]);
    let local = with_links(&["b", "a", "c"]);
    let source = with_links(&["c", "a", "b"]);
    let auto = Decisions::default();
    let mut base = merge::History::new();
    merge::prepare(&Files::new(), &original, &mut base, &auto).unwrap();

    let (report, kept, _) = merge::prepare(&local, &original, &mut base.clone(), &auto).unwrap();
    assert!(report.ok);
    assert!(
        report
            .changes
            .iter()
            .any(|c| c["key"] == "friendOrder" && c["status"] == "kept")
    );
    assert_eq!(kept[FRIENDS], local[FRIENDS]);
    let (report, changed, _) =
        merge::prepare(&original, &source, &mut base.clone(), &auto).unwrap();
    assert!(report.ok);
    assert_eq!(changed[FRIENDS], source[FRIENDS]);

    let (report, _, _) = merge::prepare(&local, &source, &mut base.clone(), &auto).unwrap();
    assert_eq!(report.conflicts, 1);
    assert!(
        report
            .changes
            .iter()
            .any(|c| c["key"] == "friendOrder" && c["canReplace"] == true)
    );
    for (choice, winner) in [("keep", &local), ("incoming", &source)] {
        let mut history = base.clone();
        let options = Decisions {
            snapshot: report.snapshot.clone(),
            choices: HashMap::from([("friendOrder".into(), choice.into())]),
            ..Decisions::default()
        };
        let (resolved, merged, _) =
            merge::prepare(&local, &source, &mut history, &options).unwrap();
        assert!(resolved.ok);
        assert_eq!(merged[FRIENDS], winner[FRIENDS]);
        let (replay, stable, _) = merge::prepare(&merged, &source, &mut history, &auto).unwrap();
        assert!(replay.ok);
        assert_eq!(stable, merged);
    }

    // Legacy sites have no order digest. An actual reorder needs a decision,
    // while a partial source cannot silently push CMS-only cards to the end.
    let mut legacy = merge::History::new();
    let (review, _, _) = merge::prepare(&local, &source, &mut legacy, &auto).unwrap();
    assert_eq!(review.conflicts, 1);
    let partial = with_links(&["a", "c", "d"]);
    let (review, combined, _) = merge::prepare(&original, &partial, &mut base, &auto).unwrap();
    assert!(review.ok);
    assert_eq!(
        document(&combined, FRIENDS).unwrap(),
        document(&with_links(&["a", "b", "c", "d"]), FRIENDS).unwrap()
    );
}

#[tokio::test]
async fn incremental_import_does_not_count_or_copy_the_existing_gallery() {
    let pool = db::open("sqlite::memory:").await.unwrap();
    let store = MediaStore::temporary();
    let mut files = fixture();
    import(&pool, &store, files.clone(), false, true)
        .await
        .unwrap();
    {
        let mut conn = pool.acquire().await.unwrap();
        let name = "public/uploads/photo.png";
        // Leave these unrelated path markers without physical originals.
        // Neither the import nor the public export should try to open them.
        sqlx::query(
            "WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<5001)
            INSERT INTO cms_files(path_hash,source_path,payload)
            SELECT 'prior-'||i, CAST('public/uploads/'||i||'.png' AS BLOB),
            zeroblob(0) FROM n",
        )
        .execute(&mut *conn)
        .await
        .unwrap();
        store
            .save(&mut conn, name, b"original media")
            .await
            .unwrap()
            .keep();
        let sources = import_sources(&mut conn, &store, &files, false)
            .await
            .unwrap();
        assert!(sources[name].is_empty());
        assert_eq!(sources["public/front.png"], b"front");
    }
    files.insert("content/doc/original.md".into(), b"new text".to_vec());
    let preview = import(&pool, &store, files.clone(), true, false)
        .await
        .unwrap();
    assert!(preview.ok);
    assert_eq!(preview.updated, 1);
    reviewed_import(
        &pool,
        &store,
        files,
        false,
        false,
        Decisions {
            snapshot: preview.snapshot,
            ..Decisions::default()
        },
    )
    .await
    .unwrap();
    let (archive, report) = export(&pool, &store, false, true, None).await.unwrap();
    assert_eq!(report["assets"], 1);
    assert_eq!(unpack(&archive).unwrap()["public/front.png"], b"front");
    let mut conn = pool.acquire().await.unwrap();
    assert_eq!(
        db::file(&mut conn, "content/doc/original.md")
            .await
            .unwrap()
            .unwrap(),
        b"new text"
    );
    assert_eq!(
        store
            .read(&mut conn, "public/uploads/photo.png")
            .await
            .unwrap()
            .unwrap(),
        b"original media"
    );
}

#[tokio::test]
async fn missing_static_address_is_detected_before_building_the_project() {
    let pool = db::open("sqlite::memory:").await.unwrap();
    let store = MediaStore::temporary();
    let mut files = fixture();
    files.insert(
        SETTINGS.into(),
        b"siteTitle: Blog\nsiteDescription: demo\n".to_vec(),
    );
    import(&pool, &store, files, false, true).await.unwrap();
    let (_, report) = export(&pool, &store, false, true, None).await.unwrap();
    assert_eq!(report["siteUrl"], "");
    let err = export(&pool, &store, true, true, None).await.unwrap_err();
    assert!(err.1.contains("站点公开地址"));
}
#[tokio::test]
#[ignore = "Requires an empty disposable CMS_TEST_MYSQL_URL database"]
async fn migration_mysql() {
    let url = std::env::var("CMS_TEST_MYSQL_URL").unwrap();
    let parsed = url::Url::parse(&url).unwrap();
    assert_eq!(parsed.scheme(), "mysql");
    assert!(parsed.path().starts_with("/quillstack_test_"));
    exercise(&url).await;
}

#[tokio::test]
async fn scope_review_protects_other_content_and_saved_domain() {
    let pool = db::open("sqlite::memory:").await.unwrap();
    let store = MediaStore::temporary();
    let initial = fixture();
    import(&pool, &store, initial.clone(), false, true)
        .await
        .unwrap();
    let app = router(Arc::new(Service {
        pool: pool.clone(),
        media: store.clone(),
        cache: Cache::new(false, None, 1024).unwrap(),
        token: Some(digest("test-only")),
        origins: vec![],
        base_url: Some("https://running.example".into()),
    }));
    let mut incoming = with_links(&["test"]);
    incoming.insert(SETTINGS.into(),b"siteTitle: New name\nsiteDescription: new description\nseo: {siteUrl: 'https://other.example'}\n".to_vec());
    incoming.insert("content/doc/original.md".into(), b"new article".to_vec());
    incoming.insert("content/pages/index.md".into(), b"not selected".to_vec());
    incoming.insert("public/new.png".into(), b"not selected".to_vec());
    incoming.insert(ABOUT.into(), b"not selected".to_vec());
    let inspect = async |scope: &str| {
        let raw = call(
            &app,
            "POST",
            &format!("/api/admin/import?dryRun=true&scopes={scope}"),
            archive(incoming.clone()).unwrap(),
            200,
        )
        .await;
        serde_json::from_slice::<Value>(&raw).unwrap()
    };
    let first = inspect("articles").await;
    assert_eq!(first["updated"], 1);
    assert_eq!(first["conflicts"], 0);
    write(
        &app,
        &incoming,
        json!({"snapshot":first["snapshot"],"scopes":["settings"]}),
        false,
        409,
    )
    .await;
    write(
        &app,
        &incoming,
        json!({"snapshot":first["snapshot"],"scopes":["articles"]}),
        false,
        200,
    )
    .await;
    let mut expected = initial.clone();
    expected.insert("content/doc/original.md".into(), b"new article".to_vec());
    let all = db::all_files(&mut pool.acquire().await.unwrap())
        .await
        .unwrap();
    for (name, bytes) in &expected {
        if !name.starts_with("public/") {
            assert_eq!(&all[name], bytes, "{name}");
        }
    }
    assert!(!all.contains_key("public/new.png") && !all.contains_key(ABOUT));
    let settings = inspect("settings").await;
    assert_eq!(settings["conflicts"], 3);
    let mut request = json!({"snapshot":settings["snapshot"],"scopes":["settings"]});
    write(&app, &incoming, request.clone(), false, 409).await;
    request["choices"] = json!({"setting:siteTitle":"incoming","setting:siteDescription":"keep","setting:seo.siteUrl":"keep"});
    let checked = write(&app, &incoming, request.clone(), true, 200).await;
    assert_eq!(checked["conflicts"], 0);
    write(&app, &incoming, request, false, 200).await;
    let after = db::all_files(&mut pool.acquire().await.unwrap())
        .await
        .unwrap();
    let s = document(&after, SETTINGS).unwrap();
    assert_eq!(s["siteTitle"], "New name");
    assert_eq!(s["siteDescription"], "demo");
    assert_eq!(s["seo"]["siteUrl"], "https://blog.example");
    assert_eq!(s["categories"][0]["id"], "tech");
    for (name, bytes) in all {
        if name != SETTINGS {
            assert_eq!(after[&name], bytes)
        }
    }
    for (url, expected) in [
        ("/api/admin/settings", "https://blog.example"),
        ("/api/public/settings", "https://running.example"),
    ] {
        let response: Value =
            serde_json::from_slice(&call(&app, "GET", url, vec![], 200).await).unwrap();
        assert_eq!(response["seo"]["siteUrl"], expected);
    }
}

#[test]
fn scoped_config_actions_are_explicit_and_replay_safe() {
    let mut initial = fixture();
    let mut current = document(&initial, SETTINGS).unwrap();
    current["header"] = json!({"futurePrivate":"private"});
    initial.insert(SETTINGS.into(), yaml(&current).unwrap());
    let mut proposed = crate::publication::settings(&current);
    let mut options = Decisions {
        scopes: Some(std::collections::BTreeSet::from(["settings".into()])),
        ..Decisions::default()
    };
    let changes = |config: &Value, options: &Decisions| {
        let files = Files::from([(SETTINGS.into(), yaml(config).unwrap())]);
        merge::prepare(&initial, &files, &mut merge::History::new(), options).unwrap()
    };
    let (report, merged, _) = changes(&proposed, &options);
    assert_eq!(report.conflicts, 0);
    assert_eq!(initial, merged);
    proposed["header"]["title"] = json!("New banner");
    proposed["theme"]["seasons"] = json!({"spring":{"primaryColor":"#334455"}});
    proposed["seo"]["siteUrl"] = json!("https://new.example");
    let (report, _, _) = changes(&proposed, &options);
    assert_eq!(report.conflicts, 3);
    assert!(
        !serde_json::to_string(&report)
            .unwrap()
            .contains("futurePrivate")
    );
    for action in ["keep", "incoming"] {
        options.choices = report
            .changes
            .iter()
            .map(|r| (field(r, "key").to_owned(), action.to_string()))
            .collect();
        let (review, merged, _) = changes(&proposed, &options);
        assert!(review.ok);
        let new = document(&merged, SETTINGS).unwrap();
        assert_eq!(new["header"]["futurePrivate"], "private");
        if action == "keep" {
            assert_eq!(merged, initial)
        } else {
            assert_eq!(new["header"]["title"], "New banner");
            assert_eq!(new["theme"]["seasons"]["spring"]["primaryColor"], "#334455");
        }
    }
}

#[test]
fn translation_pairs_follow_the_selected_article_on_either_side_of_an_import() {
    let mut local = fixture();
    let mut settings = document(&local, SETTINGS).unwrap();
    settings["i18n"] = json!({"enabled":true,"posts":[{"zh":"first","en":"later"}]});
    let mut bytes = yaml(&settings).unwrap();
    bytes.extend_from_slice(b"# Keep local formatting on a no-op.\n");
    local.insert(SETTINGS.into(), bytes);
    let mut source = local.clone();
    let mut doc = document(&source, DOC).unwrap();
    doc["articles"][0]["slug"] = json!("renamed");
    source.insert(DOC.into(), yaml(&doc).unwrap());
    settings["i18n"]["posts"][0]["zh"] = json!("renamed");
    source.insert(SETTINGS.into(), yaml(&settings).unwrap());
    for (article, pair, expected) in [
        ("incoming", "keep", "renamed"),
        ("keep", "incoming", "first"),
    ] {
        let decisions = Decisions {
            choices: HashMap::from([
                ("article:24".into(), article.into()),
                ("setting:i18n.posts".into(), pair.into()),
            ]),
            ..Default::default()
        };
        let (report, merged, selected) =
            merge::prepare(&local, &source, &mut merge::History::new(), &decisions).unwrap();
        assert!(report.ok);
        assert_eq!(selected["articles"][0]["slug"], expected);
        if expected == "first" {
            assert_eq!(merged[SETTINGS], local[SETTINGS]);
        }
        assert_eq!(
            document(&merged, SETTINGS).unwrap()["i18n"]["posts"],
            json!([{"zh":expected,"en":"later"}])
        );
    }
}

#[test]
fn replaying_normalized_tags_preserves_category_mapping_and_local_drafts() {
    let mut source = fixture();
    let mut doc = document(&source, DOC).unwrap();
    doc["articles"][0]["tags"] = json!(["  rust ", "rust"]);
    source.insert(DOC.into(), yaml(&doc).unwrap());
    let mut history = merge::History::new();
    let mapping = Decisions {
        category_map: HashMap::from([("design".into(), "tech".into())]),
        ..Default::default()
    };
    let (_, mut local, mut saved) =
        merge::prepare(&Files::new(), &source, &mut history, &mapping).unwrap();
    assert_eq!(saved["articles"][0]["tags"], json!(["rust"]));
    assert_eq!(saved["articles"][0]["categoryId"], "tech");
    let auto = Decisions::default();
    let (report, replay, _) = merge::prepare(&local, &source, &mut history.clone(), &auto).unwrap();
    assert!(report.ok);
    assert_eq!(report.updated, 0);
    assert_eq!(replay, local);

    saved["articles"][0]["draft"] = json!(true);
    local.insert(DOC.into(), yaml(&saved).unwrap());
    for decisions in [&auto, &mapping] {
        let (report, replay, _) =
            merge::prepare(&local, &source, &mut history.clone(), decisions).unwrap();
        assert!(report.ok);
        assert_eq!(replay, local);
    }
}

#[test]
fn moved_articles_preserve_unlisted_manuscripts() {
    let initial = fixture();
    let mut files = initial.clone();
    let mut doc = document(&files, DOC).unwrap();
    doc["articles"][0]["contentPath"] = json!("content/doc/new.md");
    files.insert(DOC.into(), yaml(&doc).unwrap());
    files.insert("content/doc/new.md".into(), b"new".to_vec());
    let old = "content/doc/original.md";
    let decisions = Decisions {
        choices: HashMap::from([("article:24".into(), "incoming".into())]),
        drafts: HashSet::from([old.into()]),
        ..Decisions::default()
    };
    let (plan, merged, doc) =
        merge::prepare(&initial, &files, &mut merge::History::new(), &decisions).unwrap();
    assert!(plan.ok && plan.unlisted.contains(&old.to_owned()));
    assert_eq!(merged[old], initial[old]);
    assert!(
        articles(&doc)
            .unwrap()
            .iter()
            .any(|m| m["contentPath"] == old && m["draft"] == true)
    );
}

#[test]
fn reject_invalid_static_config_and_duplicate_zip_paths() {
    for path in ["md", ".markdown", "content/posts/.md"] {
        assert!(article_path(path).is_err(), "{path}");
    }
    assert!(article_path("content/posts/.notes.MD").is_ok());
    for href in [json!(""), json!(false)] {
        assert!(validate_settings(&json!({"siteTitle":"title","siteDescription":"","navigation":[{"id":"n","label":"nav","href":href}]})).is_err());
    }
    for email in [
        "hello..world@example.org",
        "a.@b.net",
        "ab@.example.org",
        "a@b..org",
    ] {
        assert!(validate_friends(&json!({"links":[],"applyInfo":{"email":email}})).is_err());
    }
    assert!(valid_email("a+b@example.net"));
    let mut packet = archive(Files::from([
        ("content/a.md".into(), vec![1]),
        ("content/b.md".into(), vec![2]),
    ]))
    .unwrap();
    for i in 0..packet.len() - 12 {
        if packet[i..].starts_with(b"content/b.md") {
            packet[i + 8] = b'a';
        }
    }
    assert!(unpack(&packet).is_err());
}

#[test]
fn media_larger_than_twelve_mib_roundtrips() {
    let files = Files::from([(
        "public/files/archives/large.pdf".into(),
        vec![0; 13_000_000],
    )]);
    let packet = archive(files.clone()).unwrap();
    assert_eq!(unpack(&packet).unwrap(), files);
}

#[test]
fn selective_import_respects_local_positions_and_rejects_empty_public_content() {
    let initial = fixture();
    let mut slice = initial.clone();
    let mut doc = document(&slice, DOC).unwrap();
    doc["articles"].as_array_mut().unwrap().remove(0);
    slice.insert(DOC.into(), yaml(&doc).unwrap());
    let options = Decisions {
        scopes: Some(["articles".to_owned()].into()),
        ..Decisions::default()
    };
    let (report, merged, _) =
        merge::prepare(&initial, &slice, &mut merge::History::new(), &options).unwrap();
    assert!(report.ok);
    assert_eq!(report.skipped, 1);
    assert_eq!(merged, initial);
    slice.insert("content/doc/future.md".into(), b" \n ".to_vec());
    let (report, merged, _) =
        merge::prepare(&initial, &slice, &mut merge::History::new(), &options).unwrap();
    assert!(!report.ok);
    assert_eq!(merged, initial);
    assert!(report.warnings.join(" ").contains("非空"));
    let mut empty = initial.clone();
    empty.insert("content/pages/index.md".into(), vec![]);
    let (report, _, _) = merge::prepare(
        &Files::new(),
        &empty,
        &mut merge::History::new(),
        &Decisions::default(),
    )
    .unwrap();
    assert!(!report.ok);
    assert!(report.warnings.join(" ").contains("非空"));
}

#[test]
fn isolated_manuscripts_and_ignored_zip_entries_are_explicit() {
    let initial = fixture();
    let manuscript = "content/doc/only.md".to_owned();
    let files = Files::from([
        (manuscript.clone(), b"# Title".to_vec()),
        ("public/ex.bin".into(), b"unrelated".to_vec()),
    ]);
    let zip = archive(files).unwrap();
    let (mut decisions, incoming, ignored) = split(&zip, false, Some("unlisted")).unwrap();
    assert_eq!(ignored, vec!["public/ex.bin"]);
    assert_eq!(incoming.len(), 1);
    let (report, merged, _) =
        merge::prepare(&initial, &incoming, &mut merge::History::new(), &decisions).unwrap();
    assert_eq!(report.unlisted, vec![manuscript.clone()]);
    assert_eq!(
        report.existing_unlisted,
        vec!["content/doc/草稿 1.markdown"]
    );
    let (next, _, _) = merge::prepare(
        &merged,
        &Files::new(),
        &mut merge::History::new(),
        &decisions,
    )
    .unwrap();
    assert!(next.unlisted.is_empty());
    assert_eq!(next.existing_unlisted.len(), 2);
    decisions.drafts.insert(manuscript);
    let (report, _, doc) = merge::prepare(
        &merged,
        &Files::new(),
        &mut merge::History::new(),
        &decisions,
    )
    .unwrap();
    assert_eq!(report.added, 1);
    assert_eq!(doc["articles"][2]["draft"], true);
    let unsafe_zip = archive(Files::from([("public/../extra.bin".into(), vec![])])).unwrap();
    assert!(split(&unsafe_zip, false, Some("articles")).is_err());
}

#[test]
fn reserved_media_must_be_relocated_explicitly() {
    let mut incoming = fixture();
    incoming.insert("public/posts/cover.png".into(), b"cover".to_vec());
    incoming.insert(
        "content/doc/original.md".into(),
        b"![](/posts/cover.png)".to_vec(),
    );
    let (blocked, _, _) = merge::prepare(
        &Files::new(),
        &incoming,
        &mut merge::History::new(),
        &Decisions::default(),
    )
    .unwrap();
    assert!(!blocked.ok);
    let options = Decisions {
        snapshot: blocked.snapshot,
        move_reserved_media: true,
        ..Decisions::default()
    };
    let (report, merged, _) = merge::prepare(
        &Files::new(),
        &incoming,
        &mut merge::History::new(),
        &options,
    )
    .unwrap();
    assert!(report.ok);
    assert_eq!(merged["public/images/posts/cover.png"], b"cover");
    assert_eq!(
        merged["content/doc/original.md"],
        b"![](/images/posts/cover.png)"
    );
    assert_eq!(
        incoming["content/doc/original.md"],
        b"![](/posts/cover.png)"
    );
}

#[tokio::test]
async fn relocated_import_can_be_repeated_but_cannot_reuse_a_media_alias() {
    let pool = db::open("sqlite::memory:").await.unwrap();
    let media = MediaStore::temporary();
    let mut incoming = fixture();
    let src = "public/posts/cover.png";
    let dest = "public/images/posts/cover.png";
    incoming.insert(src.into(), b"cover".to_vec());
    incoming.insert(
        "content/doc/original.md".into(),
        b"![](/posts/cover.png)".to_vec(),
    );
    for _ in 0..2 {
        let scan = import(&pool, &media, incoming.clone(), true, false)
            .await
            .unwrap();
        assert!(!scan.ok);
        let applied = reviewed_import(
            &pool,
            &media,
            incoming.clone(),
            false,
            false,
            Decisions {
                snapshot: scan.snapshot,
                move_reserved_media: true,
                ..Default::default()
            },
        )
        .await
        .unwrap();
        assert!(applied.ok);
    }
    incoming.insert(src.into(), b"different".to_vec());
    let options = || Decisions {
        move_reserved_media: true,
        ..Default::default()
    };
    assert!(
        reviewed_import(&pool, &media, incoming.clone(), false, false, options())
            .await
            .is_err()
    );
    {
        let mut tx = pool.begin().await.unwrap();
        assert_eq!(media.read(&mut tx, dest).await.unwrap().unwrap(), b"cover");
        crate::media::rename_path(&mut tx, dest, "public/images/posts/later.png")
            .await
            .unwrap();
        tx.commit().await.unwrap();
    }
    let err = reviewed_import(&pool, &media, incoming, true, false, options())
        .await
        .err()
        .unwrap();
    assert!(err.1.contains("旧链接跳转"));
}

#[test]
fn import_media_hint_only_uses_real_rendered_links_and_omits_query_strings() {
    let mut incoming = fixture();
    incoming.insert(
        "content/doc/original.md".into(),
        b"`![](./hidden.png)`\n\n![](./photos/bad.png?key=secret)".to_vec(),
    );
    let (report, _, _) = merge::prepare(
        &Files::new(),
        &incoming,
        &mut merge::History::new(),
        &Decisions::default(),
    )
    .unwrap();
    assert!(report.ok);
    let messages = report.warnings.join(" ");
    assert!(messages.contains("content/doc/original.md") && messages.contains("./photos/bad.png"));
    assert!(!messages.contains("secret") && !messages.contains("hidden"));
}

#[test]
fn selected_zip_only_inflates_requested_bodies_and_accounts_for_selected_files() {
    let mut files = fixture();
    let mut doc = document(&files, DOC).unwrap();
    doc["articles"][0]["contentPath"] = json!("legacy\\Original.markdown");
    files.insert(DOC.into(), yaml(&doc).unwrap());
    let legacy = "content/posts/legacy/Original.markdown";
    let body = files.remove("content/doc/original.md").unwrap();
    files.insert(legacy.into(), body);
    let zip = archive(files).unwrap();
    for (scope, paths) in [
        ("articles", vec![legacy, "content/doc/future.md"]),
        ("pages", vec!["content/pages/index.md"]),
        ("unlisted", vec!["content/doc/草稿 1.markdown"]),
        (
            "pages,unlisted",
            vec!["content/pages/index.md", "content/doc/草稿 1.markdown"],
        ),
    ] {
        let (_, selected, ignored) = split(&zip, false, Some(scope)).unwrap();
        assert_eq!(selected.len(), paths.len() + 1);
        assert!(selected.contains_key(DOC));
        assert!(paths.iter().all(|p| selected.contains_key(*p)));
        assert_eq!(ignored.len() + selected.len(), 10);
    }
    // Simulate a large page without allocating a 64 MiB test file.
    let mut large = zip;
    let name = b"content/pages/index.md";
    let start = large.windows(name.len()).rposition(|s| s == name).unwrap() - 46;
    assert_eq!(&large[start..start + 4], b"PK\x01\x02");
    large[start + 24..start + 28].copy_from_slice(&((FILE_LIMIT + 1) as u32).to_le_bytes());
    assert!(split(&large, false, Some("articles")).is_ok());
    assert!(split(&large, false, Some("pages")).is_err());
}

#[test]
fn retained_media_and_site_use_the_real_path_without_touching_remote_links() {
    let local = fixture();
    let mut history = merge::History::new();
    merge::prepare(&Files::new(), &local, &mut history, &Decisions::default()).unwrap();
    let mut incoming = local.clone();
    let mut settings = document(&incoming, SETTINGS).unwrap();
    settings["seo"]["siteUrl"] = json!("https://source.example/blog/");
    incoming.insert(SETTINGS.into(), yaml(&settings).unwrap());
    incoming.remove("public/front.png");
    incoming.insert("public/FRONT.PNG".into(), b"other".to_vec());
    let path = "content/doc/original.md";
    let original = b"![](https://source.example/blog/FRONT.PNG?v=1#test)\n\n![](../FRONT.PNG)\n\nhttps://source.example/blog/FRONT.PNG\n\n![](https://outside.example/FRONT.PNG)\n\n![](https://source.example/blog/unrelated.png)\n\n`![](/FRONT.PNG)`";
    incoming.insert(path.into(), original.to_vec());
    let choices = Decisions {
        choices: HashMap::from([
            ("setting:seo.siteUrl".into(), "keep".into()),
            ("media:public/FRONT.PNG".into(), "keep".into()),
        ]),
        ..Default::default()
    };
    let (report, merged, _) = merge::prepare(&local, &incoming, &mut history, &choices).unwrap();
    assert!(report.ok, "{:?}", report.warnings);
    assert_eq!(merged[SETTINGS], local[SETTINGS]);
    assert_eq!(merged["public/front.png"], b"front");
    assert!(!merged.contains_key("public/FRONT.PNG"));
    assert_eq!(incoming[path], original);
    let text = std::str::from_utf8(&merged[path]).unwrap();
    assert!(text.contains("![](https://blog.example/front.png?v=1#test)"));
    assert!(text.contains("![](/front.png)"));
    assert!(text.contains("\nhttps://blog.example/front.png\n"));
    assert!(text.contains("![](https://outside.example/FRONT.PNG)"));
    assert!(text.contains("![](https://source.example/blog/unrelated.png)"));
    assert!(text.contains("`![](/FRONT.PNG)`"));
    let (repeat, replay, _) = merge::prepare(&merged, &incoming, &mut history, &choices).unwrap();
    assert!(repeat.ok);
    assert_eq!(merged, replay);
}

#[test]
fn reject_file_and_directory_collisions_across_packages() {
    let local = fixture();
    let incoming = Files::from([
        ("public/Front.png/child.png".into(), b"child".to_vec()),
        ("public/front.png-name.png".into(), b"adjacent".to_vec()),
    ]);
    let choices = Decisions {
        scopes: Some(["media".to_owned()].into()),
        ..Default::default()
    };
    let error =
        merge::prepare(&local, &incoming, &mut merge::History::new(), &choices).unwrap_err();
    assert!(error.1.contains("目录路径冲突"));
}

#[tokio::test]
async fn legacy_theme_defaults_never_export_a_private_favicon() {
    let pool = db::open("sqlite::memory:").await.unwrap();
    let store = MediaStore::temporary();
    let mut source = fixture();
    let icon = "public/favicon.ico";
    source.insert(icon.into(), b"owner-only".to_vec());
    import(&pool, &store, source.clone(), false, true)
        .await
        .unwrap();
    let (bytes, report) = export(&pool, &store, false, true, None).await.unwrap();
    assert_eq!(report["assets"], 1);
    assert!(!unpack(&bytes).unwrap().contains_key(icon));
    assert_eq!(
        store
            .read(&mut pool.acquire().await.unwrap(), icon)
            .await
            .unwrap()
            .unwrap(),
        b"owner-only"
    );

    source.insert(
        "content/doc/original.md".into(),
        b"![public](/favicon.ico)".to_vec(),
    );
    import(&pool, &store, source, false, false).await.unwrap();
    let (bytes, report) = export(&pool, &store, false, true, None).await.unwrap();
    assert_eq!(report["assets"], 2);
    assert_eq!(unpack(&bytes).unwrap()[icon], b"owner-only");
}

#[tokio::test]
async fn automatic_seeding_rechecks_for_surviving_drafts_under_the_write_lock() {
    let pool = db::open("sqlite::memory:").await.unwrap();
    let media = MediaStore::temporary();
    sqlx::query("INSERT INTO cms_drafts(item_key,payload) VALUES(?,?)")
        .bind(hash("orphan"))
        .bind(b"private revision".as_slice())
        .execute(&pool)
        .await
        .unwrap();
    let error = import(&pool, &media, fixture(), false, true)
        .await
        .unwrap_err();
    assert!(error.1.contains("不完整"));
    assert!(
        db::all_files(&mut pool.acquire().await.unwrap())
            .await
            .unwrap()
            .is_empty()
    );
    let saved: Vec<u8> = sqlx::query_scalar("SELECT payload FROM cms_drafts")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(saved, b"private revision");
}

#[tokio::test]
async fn late_rebuild_failure_rolls_back_existing_content_indexes_and_staged_uploads() {
    let pool = db::open("sqlite::memory:").await.unwrap();
    let directory = tempfile::tempdir().unwrap();
    let store = MediaStore::open(directory.path().to_owned()).await.unwrap();
    let mut source = fixture();
    import(&pool, &store, source.clone(), false, true)
        .await
        .unwrap();
    let before = db::all_files(&mut pool.acquire().await.unwrap())
        .await
        .unwrap();
    let (archive, _) = export(&pool, &store, false, true, None).await.unwrap();
    sqlx::query("CREATE TRIGGER reject_pages BEFORE INSERT ON cms_pages BEGIN SELECT RAISE(ABORT,'test rollback'); END")
        .execute(&pool).await.unwrap();
    source.insert("public/new.png".into(), b"new".to_vec());
    source.insert("content/doc/original.md".into(), b"![](/new.png)".to_vec());
    assert!(
        import(&pool, &store, source.clone(), false, false)
            .await
            .is_err()
    );
    let after = db::all_files(&mut pool.acquire().await.unwrap())
        .await
        .unwrap();
    assert_eq!(before, after);
    assert_eq!(std::fs::read_dir(directory.path()).unwrap().count(), 3);
    let (unchanged, _) = export(&pool, &store, false, true, None).await.unwrap();
    assert_eq!(archive, unchanged);
    sqlx::query("DROP TRIGGER reject_pages")
        .execute(&pool)
        .await
        .unwrap();
    let retry = import(&pool, &store, source, false, false).await.unwrap();
    assert!(retry.ok);
    assert_eq!(retry.updated, 1);
    assert_eq!(std::fs::read_dir(directory.path()).unwrap().count(), 4);
}
