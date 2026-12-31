use super::*;

async fn setup() -> (sqlx::AnyPool, Router) {
    let pool = db::open("sqlite::memory:").await.unwrap();
    let app = service(pool.clone());
    let setup = json!({"siteTitle":"站点","author":"作者","email":"hello@example.org","siteUrl":"https://example.org"});
    api(&app, "POST", "/api/admin/initialize", setup, 200).await;
    (pool, app)
}

#[tokio::test]
async fn invalid_publication_requests_leave_documents_and_revisions_intact() {
    let (pool, app) = setup().await;
    for kind in ["article", "page"] {
        let list = format!("/api/admin/{kind}s");
        let created = api(
            &app,
            "POST",
            &list,
            json!({"title":"草稿","slug":"hidden","content":"保密","status":"draft"}),
            200,
        )
        .await;
        let id = field(&created, "id");
        let uri = format!("{list}/{id}");
        let revision = format!("/api/admin/drafts/{kind}/{id}");
        api(
            &app,
            "PUT",
            &revision,
            json!({"editVersion":created["editVersion"],"content":"未公开"}),
            200,
        )
        .await;
        let before = api(&app, "GET", &uri, Value::Null, 200).await;
        let version = db::revision(&mut pool.acquire().await.unwrap())
            .await
            .unwrap();
        for mut patch in [
            json!({"status":"draff"}),
            json!({"status":null}),
            json!({"status":"scheduled"}),
            json!({"status":"scheduled","publishedAt":"2000-01-02T10:00:00Z"}),
            json!({"status":"published","draft":true}),
            json!({"status":"draft","draft":false}),
            json!({"status":"published","draft":"false"}),
            json!({"tags":null}),
        ] {
            patch["content"] = json!("不应公开");
            patch["title"] = json!("测试");
            patch["slug"] = json!("invalid");
            api(&app, "POST", &list, patch.clone(), 400).await;
            patch["editVersion"] = before["editVersion"].clone();
            api(&app, "PUT", &uri, patch, 400).await;
        }
        assert_eq!(before, api(&app, "GET", &uri, Value::Null, 200).await);
        assert_eq!(
            version,
            db::revision(&mut pool.acquire().await.unwrap())
                .await
                .unwrap()
        );
        let route = if kind == "page" {
            "/api/public/pages/hidden"
        } else {
            "/api/public/articles/resolve?prefix=posts&key=hidden"
        };
        call(&app, "GET", route, false, vec![], 404).await;
        let scheduled = put_current(
            &app,
            &uri,
            json!({"status":"scheduled","publishedAt":"2999-01-01T00:00:00Z"}),
            200,
        )
        .await;
        assert_eq!(scheduled["draft"], false);
        assert_eq!(scheduled["revision"]["changes"]["content"], "未公开");
        call(&app, "GET", route, false, vec![], 404).await;
    }
}

#[tokio::test]
async fn readiness_is_read_only_and_distinct_from_liveness() {
    let (pool, app) = setup().await;
    let entry = api(
        &app,
        "POST",
        "/api/admin/articles",
        json!({"slug":"not-public","title":"私有标题","content":"秘密"}),
        200,
    )
    .await;
    let probe = "/api/public/readyz";
    let before = db::revision(&mut pool.acquire().await.unwrap())
        .await
        .unwrap();
    let ready = call(&app, "GET", probe, false, vec![], 200).await;
    assert!(!String::from_utf8(ready).unwrap().contains("私有"));
    let mut tx = pool.begin().await.unwrap();
    assert_eq!(before, db::revision(&mut tx).await.unwrap());
    db::lock(&mut tx).await.unwrap();
    let mut settings = db::config(&mut tx, SETTINGS).await.unwrap();
    settings["seo"]["siteUrl"] = json!("");
    db::save(&mut tx, SETTINGS, &yaml(&settings).unwrap())
        .await
        .unwrap();
    db::remove_index(&mut tx, field(&entry, "id"))
        .await
        .unwrap();
    tx.commit().await.unwrap();
    call(&app, "GET", "/healthz", false, vec![], 200).await;
    let checks: Value =
        serde_json::from_slice(&call(&app, "GET", probe, false, vec![], 503).await).unwrap();
    assert_eq!(checks["address"], false);
    assert_eq!(checks["index"], false);
    assert_eq!(checks["manifest"], true);
    let mut tx = pool.begin().await.unwrap();
    db::lock(&mut tx).await.unwrap();
    db::save(&mut tx, DOC, b"articles: null").await.unwrap();
    tx.commit().await.unwrap();
    let checks: Value =
        serde_json::from_slice(&call(&app, "GET", probe, false, vec![], 503).await).unwrap();
    assert_eq!(checks["manifest"], false);
}

#[tokio::test]
async fn reopening_recovers_missing_search_and_archive_rows_without_losing_edits() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("projections.db");
    // Keep the Windows drive letter out of the URL authority.
    let name = crate::public::segment(path.to_str().unwrap());
    let url = format!("sqlite:{name}?mode=rwc");
    let mut pool = db::open(&url).await.unwrap();
    let media = MediaStore::temporary();
    package::import(&pool, &media, fixture(), false, true)
        .await
        .unwrap();
    let app = service_with_media(pool.clone(), media);
    put_current(
        &app,
        "/api/admin/articles/02",
        json!({"title":"Revised","content":"updated body"}),
        200,
    )
    .await;
    for query in [
        "DELETE FROM cms_search_text WHERE doc_key=?",
        "DELETE FROM cms_list_meta WHERE item_key=?",
    ] {
        sqlx::query(query)
            .bind(hash("02"))
            .execute(&pool)
            .await
            .unwrap();
        pool.close().await;
        pool = db::open(&url).await.unwrap();
        let mut conn = pool.acquire().await.unwrap();
        let index = db::search_index(&mut conn, 1).await.unwrap();
        assert_eq!(index["items"][0]["content"], "updated body");
        let archive = db::archive(&mut conn, chrono::Utc::now().timestamp_millis())
            .await
            .unwrap();
        assert_eq!(archive[0]["title"], "Revised");
    }
    pool.close().await;
}

#[tokio::test]
async fn single_article_edits_survive_rollback_export_reindex_and_structural_changes() {
    let (pool, app) = setup().await;
    for id in ["first", "second"] {
        api(
            &app,
            "POST",
            "/api/admin/articles",
            json!({"id":id,"slug":id,"title":id,"draft":false,"content":"正文"}),
            200,
        )
        .await;
    }
    let uri = "/api/admin/articles/second";
    let mut tx = pool.begin().await.unwrap();
    let mut doc = db::config(&mut tx, DOC).await.unwrap();
    doc["extension"] = json!({"kept":42});
    doc["articles"][1]["private"] = json!({"notes":"keep"});
    let original = yaml(&doc).unwrap();
    db::save(&mut tx, DOC, &original).await.unwrap();
    tx.commit().await.unwrap();
    package::reindex(&pool).await.unwrap();
    put_current(&app, uri, json!({"featured":true}), 200).await;
    put_current(&app, uri, json!({"title":"新标题","content":"改稿"}), 200).await;
    put_current(
        &app,
        uri,
        json!({"title":"不可写","discardRevision":"bad"}),
        400,
    )
    .await;
    put_current(&app, uri, json!({"slug":"first"}), 409).await;
    {
        let mut tx = pool.begin().await.unwrap();
        let raw: Vec<u8> = sqlx::query_scalar("SELECT payload FROM cms_files WHERE path_hash=?")
            .bind(hash(DOC))
            .fetch_one(&mut *tx)
            .await
            .unwrap();
        assert_eq!(raw, original);
        let files = db::all_files(&mut tx).await.unwrap();
        assert_eq!(files[DOC], db::file(&mut tx, DOC).await.unwrap().unwrap());
        let merged = document(&files, DOC).unwrap();
        assert_eq!(merged, db::config(&mut tx, DOC).await.unwrap());
        assert_eq!(merged["articles"][0], doc["articles"][0]);
        assert_eq!(merged["articles"][1]["title"], "新标题");
        assert_eq!(merged["articles"][1]["featured"], true);
        assert_eq!(
            merged["articles"][1]["private"],
            doc["articles"][1]["private"]
        );
        assert_eq!(merged["extension"], doc["extension"]);
        assert_eq!(files["content/doc/second.md"], "改稿".as_bytes());
    }
    package::reindex(&pool).await.unwrap();
    assert_eq!(
        api(&app, "GET", uri, Value::Null, 200).await["title"],
        "新标题"
    );
    put_current(&app, uri, json!({"title":"标题三"}), 200).await;
    put_current(&app, uri, json!({"slug":"renamed"}), 200).await;
    let saved = db::config(&mut pool.acquire().await.unwrap(), DOC)
        .await
        .unwrap();
    assert_eq!(saved["articles"][1]["title"], "标题三");
    assert_eq!(saved["articles"][1]["slug"], "renamed");
    let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM cms_manifest_edits")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(count, 0);
}

#[tokio::test]
async fn taxonomy_skips_omitted_tags_and_can_recover_a_legacy_manifest() {
    let (pool, app) = setup().await;
    let item=api(&app,"POST","/api/admin/articles",json!({"title":"带标签","slug":"tagged","content":"正文","tags":["  book  ","book"," book ","Book"],"draft":false}),200).await;
    assert_eq!(item["tags"], json!(["book", "Book"]));
    let other = api(
        &app,
        "POST",
        "/api/admin/articles",
        json!({"title":"草稿","slug":"other","content":"私有"}),
        200,
    )
    .await;
    let uri = format!("/api/admin/articles/{}", field(&other, "id"));
    let rev = format!("/api/admin/drafts/article/{}", field(&other, "id"));
    api(
        &app,
        "PUT",
        &rev,
        json!({"editVersion":other["editVersion"],"content":"修订"}),
        200,
    )
    .await;
    let totals = api(&app, "GET", "/api/admin/taxonomy", Value::Null, 200).await;
    assert_eq!(totals["tags"], json!({"book":1,"Book":1}));
    for (from, to) in [("book", "New"), ("New", "")] {
        let report = put_current(
            &app,
            "/api/admin/taxonomy",
            json!({"kind":"tag","from":from,"to":to}),
            200,
        )
        .await;
        assert_eq!(report["changed"], 1);
        let doc = db::config(&mut pool.acquire().await.unwrap(), DOC)
            .await
            .unwrap();
        assert!(doc["articles"][1].get("tags").is_none());
        assert_eq!(package::reindex(&pool).await.unwrap(), 2);
    }
    let mut doc = db::config(&mut pool.acquire().await.unwrap(), DOC)
        .await
        .unwrap();
    let clean = doc.clone();
    doc["articles"][1]["tags"] = Value::Null;
    let damaged = yaml(&doc).unwrap();
    db::save(&mut pool.acquire().await.unwrap(), DOC, &damaged)
        .await
        .unwrap();
    assert_eq!(package::reindex(&pool).await.unwrap(), 2);
    let backup: Vec<u8> =
        sqlx::query_scalar("SELECT payload FROM cms_options WHERE opt_key LIKE 'backup:tags:%'")
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(backup, damaged);
    assert_eq!(
        clean,
        db::config(&mut pool.acquire().await.unwrap(), DOC)
            .await
            .unwrap()
    );
    let detail = put_current(&app, &uri, json!({"title":"修改草稿"}), 200).await;
    assert_eq!(detail["content"], "私有");
    assert_eq!(detail["revision"]["changes"]["content"], "修订");
    api(
        &app,
        "POST",
        "/api/admin/articles",
        json!({"title":"新稿","slug":"new","content":""}),
        200,
    )
    .await;
    assert_eq!(package::reindex(&pool).await.unwrap(), 3);
}

#[tokio::test]
async fn modifying_metadata_keeps_revisions_and_respects_the_canonical_cover() {
    let (_, app) = setup().await;
    for kind in ["article", "page"] {
        let list = format!("/api/admin/{kind}s");
        let item=api(&app,"POST",&list,json!({"title":"发布","slug":"hello","draft":false,"content":"正文","coverImage":"/old.png"}),200).await;
        let uri = format!("{list}/{}", field(&item, "id"));
        let rev = format!("/api/admin/drafts/{kind}/{}", field(&item, "id"));
        api(
            &app,
            "PUT",
            &rev,
            json!({"editVersion":item["editVersion"],"content":"新文"}),
            200,
        )
        .await;
        let mut saved = put_current(&app, &uri, json!({"featured":true}), 200).await;
        assert_eq!(saved["revision"]["outdated"], true);
        assert_eq!(saved["revision"]["changes"]["content"], "新文");
        assert_eq!(saved["imageUrl"], "/old.png");
        saved["imageUrl"] = json!("");
        let updated = api(&app, "PUT", &uri, saved, 200).await;
        assert!(updated.get("imageUrl").is_none());
        assert_eq!(updated["revision"]["changes"]["content"], "新文");
        let published = put_current(
            &app,
            &uri,
            json!({"content":"新文","discardRevision":true}),
            200,
        )
        .await;
        assert!(published["revision"].is_null());
    }
}

#[tokio::test]
async fn article_translations_follow_committed_edits_only() {
    let (_, app) = setup().await;
    for id in ["cn", "en"] {
        api(
            &app,
            "POST",
            "/api/admin/articles",
            json!({"id":id,"slug":id,"title":id,"draft":false,"content":"正文"}),
            200,
        )
        .await;
    }
    let settings = "/api/admin/settings";
    let pair = json!({"zh":"cn","en":"en"});
    let before = put_current(
        &app,
        settings,
        json!({"i18n":{"enabled":true,"posts":[pair]}}),
        200,
    )
    .await;
    let uri = "/api/admin/articles/cn";
    put_current(&app, uri, json!({"slug":"en"}), 409).await;
    assert_eq!(
        api(&app, "GET", settings, Value::Null, 200).await["i18n"]["posts"][0],
        pair
    );
    let updated = put_current(&app, uri, json!({"slug":"new-cn"}), 200).await;
    let after = api(&app, "GET", settings, Value::Null, 200).await;
    assert_ne!(before["editVersion"], after["editVersion"]);
    assert_eq!(after["i18n"]["posts"][0]["zh"], "new-cn");
    api(&app, "PUT", settings, before, 412).await;
    let delete = format!("{uri}?editVersion={}", field(&updated, "editVersion"));
    api(&app, "DELETE", &delete, Value::Null, 200).await;
    assert_eq!(
        api(&app, "GET", settings, Value::Null, 200).await["i18n"]["posts"],
        json!([])
    );
    assert_eq!(
        api(&app, "GET", "/api/admin/articles/en", Value::Null, 200).await["content"],
        "正文"
    );
}

#[test]
fn umami_settings_are_public_validated_and_opt_in() {
    let example = json!({
        "siteTitle":"Test","siteDescription":"",
        "readerServices": {
            "umamiWebsiteId":"5bf0ee79-3015-47a9-bf83-13644f5c9bd6",
            "umamiEnabled":true,"umamiScriptUrl":"https://stats.example/umami/script.js",
            "umamiHostUrl":"/stats", "umamiDomains":"example.org, www.example.org",
            "umamiTag":"cms", "umamiEvents":true, "analyticsId":"G-DEMO42",
            "umamiToken":"private", "umamiApiKey":"private"
        }
    });
    validate_settings(&example).unwrap();
    let public = public_settings(example.clone());
    for key in [
        "umamiWebsiteId",
        "umamiEnabled",
        "umamiScriptUrl",
        "umamiHostUrl",
        "umamiDomains",
        "umamiTag",
        "umamiEvents",
        "analyticsId",
    ] {
        assert_eq!(
            public["readerServices"][key],
            example["readerServices"][key]
        );
    }
    assert!(!public.to_string().contains("private"));
    for (key, bad) in [
        ("umamiWebsiteId", json!("")),
        ("umamiWebsiteId", json!("not-a-uuid")),
        ("umamiEnabled", json!("false")),
        ("umamiEvents", json!(1)),
        ("umamiHostUrl", json!("https://test.invalid/?secret=value")),
        ("umamiHostUrl", json!("//test.invalid")),
        ("umamiDomains", json!("blog.example:999")),
        ("umamiDomains", json!("blog.example, ")),
        ("umamiScriptUrl", json!("http://stats.example/script.js")),
        ("umamiScriptUrl", json!("https://stats.example/")),
        ("umamiScriptUrl", json!("https://x@y.example/script.js")),
        ("umamiScriptUrl", json!("/js/%2E./script.js")),
        ("umamiScriptUrl", json!("/js/%2E.%2Fscript.js")),
        ("umamiScriptUrl", json!("/js%5C..%5cscript.js")),
        ("umamiHostUrl", json!("/%2Fexternal.example")),
        ("umamiScriptUrl", json!("/stats/\u{feff}js")),
        ("umamiScriptUrl", json!("/stats/\u{85}js")),
        ("umamiDomains", json!("\u{212a}.example.org")),
        ("umamiDomains", json!("\u{85}example.org")),
        ("umamiScriptUrl", json!("javascript:void(0)")),
        ("umamiTag", json!("bad tag")),
    ] {
        let mut wrong = example.clone();
        wrong["readerServices"][key] = bad;
        assert!(validate_settings(&wrong).is_err(), "{key}");
        assert_eq!(
            public_settings(wrong)["readerServices"],
            json!({"analyticsId":"G-DEMO42"}),
            "{key}"
        );
    }
    for script in [
        "/analytics/abc",
        "HTTPS://stats.example/Track.js",
        "/stats/a%20b.js",
        "http://127.0.0.1:3000/script.js",
        "http://[::1]:3300/script.js",
        "",
    ] {
        let mut valid = example.clone();
        valid["readerServices"]["umamiScriptUrl"] = json!(script);
        valid["readerServices"]["umamiDomains"] = json!("\u{feff}Example.org, [::1]");
        validate_settings(&valid).unwrap();
    }
}

#[test]
fn umami_invalid_legacy_fields_never_activate_defaults_or_reach_public_snapshots() {
    let mut raw = json!({"siteTitle":"Site","siteDescription":""});
    assert!(public_settings(raw.clone()).get("readerServices").is_none());
    let id = "5bf0ee79-3015-47a9-bf83-13644f5c9bd6";
    raw["readerServices"] = json!({"umamiWebsiteId":id,"comments":"off","activity":true});
    assert_eq!(editable_settings(raw.clone()), public_settings(raw.clone()));
    assert_eq!(
        public_settings(raw.clone())["readerServices"],
        raw["readerServices"]
    );
    for (key, value) in [
        ("umamiScriptUrl", json!({"secret":"do not expose"})),
        ("umamiEnabled", Value::Null),
        ("umamiDomains", json!(["example.org"])),
        ("umamiHostUrl", json!(false)),
        ("umamiEvents", json!(1)),
        ("umamiTag", json!(["do not expose"])),
        ("umamiWebsiteId", json!([id])),
    ] {
        let mut legacy = raw.clone();
        legacy["readerServices"][key] = value;
        let safe = json!({"comments":"off","activity":true});
        assert_eq!(
            crate::publication::settings(&legacy)["readerServices"],
            safe
        );
        assert_eq!(public_settings(legacy.clone())["readerServices"], safe);
        let editor = editable_settings(legacy);
        assert_eq!(editor["readerServices"]["umamiEnabled"], false);
        assert_eq!(editor["readerServices"]["umamiRepair"], "pending");
        assert!(!editor.to_string().contains("do not expose"));
    }
}

#[tokio::test]
async fn umami_legacy_repair_can_keep_tracking_paused_without_overwriting_private_fields() {
    let (pool, app) = setup().await;
    let endpoint = "/api/admin/settings";
    let mut raw = db::config(&mut pool.acquire().await.unwrap(), SETTINGS)
        .await
        .unwrap();
    let id = "5bf0ee79-3015-47a9-bf83-13644f5c9bd6";
    raw["readerServices"] = json!({
        "umamiWebsiteId":id,"umamiScriptUrl":{"hidden":"private"},"umamiDomains":"example.org",
        "umamiEvents":true,"umamiTag":"public","analyticsId":"G-DEMO42","ownerOnly":"private"
    });
    let bytes = yaml(&raw).unwrap();
    db::save(&mut pool.acquire().await.unwrap(), SETTINGS, &bytes)
        .await
        .unwrap();
    let reader = api(&app, "GET", "/api/public/settings", Value::Null, 200).await;
    assert_eq!(reader["readerServices"], json!({"analyticsId":"G-DEMO42"}));
    let editor = api(&app, "GET", endpoint, Value::Null, 200).await;
    assert_eq!(editor["readerServices"]["umamiWebsiteId"], id);
    assert_eq!(editor["readerServices"]["umamiScriptUrl"], "");
    assert_eq!(editor["readerServices"]["umamiRepair"], "pending");
    assert!(!editor.to_string().contains("private"));
    assert_eq!(
        db::file(&mut pool.acquire().await.unwrap(), SETTINGS)
            .await
            .unwrap()
            .unwrap(),
        bytes
    );
    // A client posting the full GET response must not persist the warning,
    // reactivate the website, or remove unprojected owner-only fields.
    let paused = api(&app, "PUT", endpoint, editor, 200).await;
    assert!(paused["readerServices"].get("umamiRepair").is_none());
    let mut expected = raw["readerServices"].clone();
    expected["umamiEnabled"] = json!(false);
    expected["umamiScriptUrl"] = json!("");
    let stored = db::config(&mut pool.acquire().await.unwrap(), SETTINGS)
        .await
        .unwrap();
    assert_eq!(stored["readerServices"], expected);
    let fixed = api(
        &app,
        "PUT",
        endpoint,
        json!({"editVersion":paused["editVersion"],"readerServices":{
            "umamiEnabled":false,"umamiScriptUrl":"/stats/script.js","umamiHostUrl":"/stats"
        }}),
        200,
    )
    .await;
    assert!(fixed["readerServices"].get("umamiRepair").is_none());
    expected["umamiScriptUrl"] = json!("/stats/script.js");
    expected["umamiHostUrl"] = json!("/stats");
    let saved = db::config(&mut pool.acquire().await.unwrap(), SETTINGS)
        .await
        .unwrap();
    assert_eq!(saved["readerServices"], expected);
    let enabled = api(
        &app,
        "PUT",
        endpoint,
        json!({"editVersion":fixed["editVersion"],"readerServices":{"umamiEnabled":true}}),
        200,
    )
    .await;
    assert_eq!(
        enabled["readerServices"]["umamiScriptUrl"],
        "/stats/script.js"
    );
    assert_eq!(enabled["readerServices"]["umamiWebsiteId"], id);
    assert!(!enabled.to_string().contains("private"));
}

#[test]
fn reader_services_validate_destinations_and_filter_private_options() {
    let mut settings = json!({"siteTitle":"demo","siteDescription":"demo","readerServices":{
        "repository":"org/project","comments":"giscus","category":"General","categoryId":"C_01","repoId":"R01",
        "communityUrl":"https://blog.example","secret":"private","monitor":"report","reportPath":"/events"}});
    validate_settings(&settings).unwrap();
    assert!(
        public_settings(settings.clone())["readerServices"]
            .get("secret")
            .is_none()
    );
    for (key, value) in [
        ("repository", "../site"),
        ("communityUrl", "https://user:pwd@blog.example"),
        ("reportPath", "//elsewhere"),
        ("repoId", ""),
    ] {
        let original = settings["readerServices"][key].take();
        settings["readerServices"][key] = json!(value);
        assert!(validate_settings(&settings).is_err());
        settings["readerServices"][key] = original;
    }
}

#[tokio::test]
async fn category_translations_follow_rename_merge_and_delete() {
    let (_, app) = setup().await;
    let cat = |id: &str| json!({"id":id,"name":id,"color":"#8844ff"});
    put_current(&app,"/api/admin/settings",json!({"categories":[cat("one"),cat("two")],"i18n":{"enabled":true,"en":{"categories":[{"id":"one","label":"First"},{"id":"two","label":"Second"}]}}}),200).await;
    for (from, to, cats, expected) in [
        (
            "one",
            "new",
            json!([cat("new"), cat("two")]),
            json!([{"id":"new","label":"First"},{"id":"two","label":"Second"}]),
        ),
        (
            "new",
            "two",
            json!([cat("two")]),
            json!([{"id":"two","label":"Second"}]),
        ),
        ("two", "", json!([]), json!([])),
    ] {
        let result = put_current(
            &app,
            "/api/admin/taxonomy",
            json!({"kind":"category","from":from,"to":to,"categories":cats}),
            200,
        )
        .await;
        assert_eq!(result["settings"]["i18n"]["en"]["categories"], expected);
    }
}
