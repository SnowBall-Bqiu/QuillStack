use super::*;
use crate::publication::{article_images, site_images};
use std::collections::HashSet;

#[test]
fn renamed_media_redirects_keep_proxy_path_and_query_on_same_origin() {
    use crate::public::alias_location;
    let target = "uploads/新 图.png";
    let encoded = "/uploads/%E6%96%B0%20%E5%9B%BE.png";
    for root in [None, Some("/"), Some("https://api.example/")] {
        assert_eq!(alias_location(target, None, root), encoded);
    }
    for root in [
        "/gateway/",
        "https://api.example/gateway",
        "https://api.example/gateway/",
    ] {
        let url = alias_location(target, Some("v=a%20b&x=1"), Some(root));
        assert_eq!(url, format!("/gateway{encoded}?v=a%20b&x=1"));
    }
    assert_eq!(
        alias_location(target, None, Some("https://internal.example//v1/media/")),
        format!("/v1/media{encoded}")
    );
}

#[test]
fn markdown_references_follow_rendered_links_not_examples() {
    let source = r#"
[下载](
/uploads/2026/intro.pdf?download=1#page=4
)

[下载2][pdf]

[pdf]: </files/中文 资料.pdf>
[unused]: /files/unreferenced.pdf

![](/images/a(b).png)

<img data-src="/files/placeholder.png" SRC='/images/active.png'>
<a href=/files/resource.zip>下载</a>
<video poster="/images/start.png"><source src="/files/record.mp4"></video>

~~~md
[示例](/files/example.pdf)
<a href="/files/example.zip">example</a>
~~~

`[inline](/files/example.pdf)` `<img src='/files/inline.jpg'>`

    [indented](/files/indented.pdf)

<!-- <a href="/files/hidden.pdf">comment</a> -->
<script>const example = '<a href="/files/script.pdf">x</a>'</script>
<div data-href="/files/data.pdf">x</div>

[external](//outside.example/files/remote.pdf)
[external](https://outside.example/files/remote.pdf)
[invalid](/uploads/../files/no.pdf)
"#;
    assert_eq!(
        article_images(&json!({"imageUrl":"/media/hero.avif"}), source, None),
        HashSet::from([
            "public/media/hero.avif".to_owned(),
            "public/uploads/2026/intro.pdf".to_owned(),
            "public/files/中文 资料.pdf".to_owned(),
            "public/images/a(b).png".to_owned(),
            "public/images/active.png".to_owned(),
            "public/files/resource.zip".to_owned(),
            "public/images/start.png".to_owned(),
            "public/files/record.mp4".to_owned(),
        ])
    );
}

#[test]
fn config_references_only_follow_reader_links() {
    let config = json!({
        "extension":{"href":"/files/private.zip"},
        "navigation":[{"items":[{"items":[{"href":"/files/nav.pdf"}]}]}],
        "footer":{
            "brandHref":"/files/info.pdf",
            "rssHref":"/files/feed.txt",
            "legalLinks":[{"label":"法律声明","href":"/files/legal.pdf"}],
            "socialLinks":[{"label":"收藏","href":"/uploads/social.zip"},{"label":"","href":"/files/hidden.pdf"}],
            "linkSections":[{"links":[{"label":"CV","href":" /files/2026/notes.pdf?d=1 "}]}]
        }
    });
    assert_eq!(
        site_images(SETTINGS, &config, None),
        HashSet::from([
            "public/files/nav.pdf".to_owned(),
            "public/files/info.pdf".to_owned(),
            "public/files/feed.txt".to_owned(),
            "public/files/legal.pdf".to_owned(),
            "public/uploads/social.zip".to_owned(),
            "public/files/2026/notes.pdf".to_owned(),
        ])
    );
    let mut hidden = config;
    hidden["footer"]["enabled"] = json!(false);
    assert_eq!(
        site_images(SETTINGS, &hidden, None),
        HashSet::from(["public/files/nav.pdf".to_owned()])
    );
    for path in [
        "public/files/.private/info.pdf",
        "public/files/.env",
        "public/uploads/nested/app.js",
        "public/other/secret.pdf",
        "public/uploads/../password.txt",
    ] {
        assert_eq!(crate::media::media_type(path), None, "{path}");
    }
}

#[test]
fn export_rehomes_only_preview_references_to_actual_files() {
    let body = "http://localhost:9100/uploads/one.png?x=1\n\n<http://localhost:9100/uploads/one.png>\n\n![cover](http://localhost:9100/uploads/one.png)\n\n`http://localhost:9100/uploads/one.png`\nhttp://localhost:9100/uploads/unrelated.png";
    let mut files = Files::from([
        (
            SETTINGS.to_string(),
            yaml(&json!({"seo":{"siteUrl":"https://example.org/"}})).unwrap(),
        ),
        ("public/uploads/one.png".into(), b"bytes".to_vec()),
        (ABOUT.to_string(), body.as_bytes().to_vec()),
    ]);
    crate::workspace::media_references::export_origins(&mut files, Some("http://localhost:9100/"))
        .unwrap();
    let text = std::str::from_utf8(&files[ABOUT]).unwrap();
    assert_eq!(
        text,
        body.replacen(
            "http://localhost:9100/uploads/one.png",
            "https://example.org/uploads/one.png",
            3
        )
    );
}

#[test]
fn relative_srcset_and_visible_bare_links_ignore_examples() {
    let site = url::Url::parse("https://blog.example/").unwrap();
    let body = r#"![a](../uploads/photo.png)
<img srcset="/uploads/small.png 1x, /uploads/large.png 2x">
https://blog.example/files/link.pdf?x=1
[https://blog.example/files/label.pdf](https://outside.example)
<code>https://blog.example/files/code.pdf</code>

~~~txt
https://blog.example/files/example.pdf
<img srcset="/uploads/example.png 1x">
~~~
"#;
    assert_eq!(
        article_images(&Value::Null, body, Some(&site)),
        HashSet::from([
            "public/uploads/photo.png".into(),
            "public/uploads/small.png".into(),
            "public/uploads/large.png".into(),
            "public/files/link.pdf".into()
        ])
    );
}

#[tokio::test]
async fn unlisted_sources_are_private_but_block_deletion() {
    let pool = db::open("sqlite::memory:").await.unwrap();
    let store = MediaStore::temporary();
    let mut source = fixture();
    source.insert(
        "content/doc/unlisted.md".into(),
        b"![](/media/private.png)".to_vec(),
    );
    source.insert("public/media/private.png".into(), b"private".to_vec());
    package::import(&pool, &store, source, false, true)
        .await
        .unwrap();
    let app = service_with_media(pool, store);
    call(&app, "GET", "/media/private.png", false, vec![], 404).await;
    let response = api(
        &app,
        "DELETE",
        "/api/admin/media/library?path=/media/private.png",
        Value::Null,
        409,
    )
    .await;
    assert!(field(&response, "error").contains("unlisted.md"));
}

#[tokio::test]
async fn visibility_deletion_preflight_and_export_agree() {
    let pool = db::open("sqlite::memory:").await.unwrap();
    let store = MediaStore::temporary();
    let app = service_with_media(pool.clone(), store.clone());
    let mut files = fixture();
    let mut settings = document(&files, SETTINGS).unwrap();
    settings["navigation"] =
        json!([{"id":"n","label":"下载","items":[{"id":"s","label":"CV","href":"/files/cv.pdf"}]}]);
    settings["footer"] =
        json!({"legalLinks":[{"id":"doc","label":"文档","href":"/uploads/notes/a.pdf"}]});
    files.insert(SETTINGS.into(), yaml(&settings).unwrap());
    files.insert(
        "content/posts/latest.md".into(),
        b"[doc](\n/uploads/document.pdf\n)\n\n~~~\n[hidden](/files/example.pdf)\n~~~".to_vec(),
    );
    let public = [
        "/files/cv.pdf",
        "/uploads/notes/a.pdf",
        "/uploads/document.pdf",
    ];
    let hidden = "/files/example.pdf";
    for url in public.into_iter().chain([hidden]) {
        files.insert(format!("public{url}"), b"%PDF-1.4\n%%EOF".to_vec());
    }
    let mut missing = files.clone();
    missing.remove("public/files/cv.pdf");
    missing.remove("public/files/example.pdf");
    let preview = package::import(&pool, &store, missing, true, false)
        .await
        .unwrap();
    assert!(
        preview
            .warnings
            .iter()
            .any(|w| w.contains("public/files/cv.pdf"))
    );
    assert!(preview.warnings.iter().all(|w| !w.contains("example.pdf")));

    let payload = package::archive(files).unwrap();
    call(&app, "POST", "/api/admin/import", true, payload, 200).await;
    let exported =
        package::unpack(&call(&app, "GET", "/api/admin/export", true, vec![], 200).await).unwrap();
    for url in public {
        let bytes = call(&app, "GET", url, false, vec![], 200).await;
        assert_eq!(exported[&format!("public{url}")], bytes);
        call(
            &app,
            "DELETE",
            &format!("/api/admin/media/library?path={url}"),
            true,
            vec![],
            409,
        )
        .await;
    }
    call(&app, "GET", hidden, false, vec![], 404).await;
    assert!(!exported.contains_key(&format!("public{hidden}")));
    call(
        &app,
        "DELETE",
        &format!("/api/admin/media/library?path={hidden}"),
        true,
        vec![],
        200,
    )
    .await;
    put_current(
        &app,
        "/api/admin/settings",
        json!({"navigation":[],"footer":{"legalLinks":[]}}),
        200,
    )
    .await;
    for url in &public[..2] {
        call(&app, "GET", url, false, vec![], 404).await;
        call(
            &app,
            "DELETE",
            &format!("/api/admin/media/library?path={url}"),
            true,
            vec![],
            200,
        )
        .await;
    }
}

#[tokio::test]
async fn startup_replaces_legacy_visibility_records_once() {
    let dir = tempfile::tempdir_in(".").unwrap();
    let url = format!(
        "sqlite://{}/visibility.db?mode=rwc",
        dir.path().file_name().unwrap().to_string_lossy()
    );
    let store = MediaStore::temporary();
    let pool = db::open(&url).await.unwrap();
    let mut files = fixture();
    files.insert(
        "content/posts/latest.md".into(),
        b"[public](\n/files/cv.pdf\n)\n\n`[code](/files/test.pdf)`".to_vec(),
    );
    for key in ["public/files/cv.pdf", "public/files/test.pdf"] {
        files.insert(key.into(), b"%PDF-1.4\n%%EOF".to_vec());
    }
    package::import(&pool, &store, files, false, true)
        .await
        .unwrap();
    sqlx::query("DELETE FROM cms_options WHERE opt_key='index_schema'")
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query("UPDATE cms_media SET asset_key=? WHERE asset_key=?")
        .bind(hash("public/files/test.pdf"))
        .bind(hash("public/files/cv.pdf"))
        .execute(&pool)
        .await
        .unwrap();
    pool.close().await;

    let pool = db::open(&url).await.unwrap();
    let app = service_with_media(pool.clone(), store);
    call(&app, "GET", "/files/cv.pdf", false, vec![], 200).await;
    call(&app, "GET", "/files/test.pdf", false, vec![], 404).await;
    let revision = db::revision(&mut pool.acquire().await.unwrap())
        .await
        .unwrap();
    pool.close().await;
    let reopened = db::open(&url).await.unwrap();
    assert_eq!(
        db::revision(&mut reopened.acquire().await.unwrap())
            .await
            .unwrap(),
        revision
    );
    reopened.close().await;
}

#[tokio::test]
async fn split_imports_keep_file_bytes_and_follow_only_selected_public_references() {
    let pool = db::open("sqlite::memory:").await.unwrap();
    let store = MediaStore::temporary();
    let app = service_with_media(pool.clone(), store.clone());
    let mut package_files = fixture();
    let old = "public/files/reports/archive.pdf";
    let private = "public/files/hidden.pdf";
    let added = "public/uploads/2026/热度 #1%.pdf";
    let route = "/uploads/2026/%E7%83%AD%E5%BA%A6%20%231%25.pdf";
    package_files.insert(old.into(), b"original".to_vec());
    package_files.insert(private.into(), b"private".to_vec());
    package_files.insert(
        "content/posts/draft.md".into(),
        b"[secret](/files/hidden.pdf)".to_vec(),
    );
    package_files.insert(
        "content/posts/latest.md".into(),
        format!("[old](/files/reports/archive.pdf)\n\n[new]({route})").into_bytes(),
    );
    let apply = async |files: &Files, scope: &str, choices: Value| {
        let zip = package::archive(files.clone()).unwrap();
        let url = format!("/api/admin/import?dryRun=true&scopes={scope}");
        let scan: Value =
            serde_json::from_slice(&call(&app, "POST", &url, true, zip.clone(), 200).await)
                .unwrap();
        let review = json!({"snapshot":scan["snapshot"],"scopes":[scope],"choices":choices});
        let mut request = format!("{review}\n").into_bytes();
        request.extend(zip);
        let result: Value = serde_json::from_slice(
            &call(
                &app,
                "POST",
                "/api/admin/import?review=true",
                true,
                request,
                200,
            )
            .await,
        )
        .unwrap();
        assert_eq!(result["ok"], true);
        result["warnings"].to_string()
    };

    // A full ZIP may contain unselected YAML and bodies, even on an empty site.
    apply(&package_files, "settings", json!({})).await;
    let first = db::all_files(&mut pool.acquire().await.unwrap())
        .await
        .unwrap();
    assert_eq!(document(&first, DOC).unwrap(), json!({"articles":[]}));
    assert!(!first.contains_key(old) && !first.contains_key("content/posts/latest.md"));
    apply(&package_files, "media", json!({})).await;
    call(
        &app,
        "GET",
        "/files/reports/archive.pdf",
        false,
        vec![],
        404,
    )
    .await;
    call(&app, "GET", "/media/photo.png", false, vec![], 200).await;
    package_files.insert(old.into(), b"conflicting".to_vec());
    package_files.insert(added.into(), b"added".to_vec());
    let warnings = apply(&package_files, "articles", json!({})).await;
    assert!(warnings.contains(old) && warnings.contains("原本未公开"));
    assert!(warnings.contains(added) && warnings.contains("缺少被引用"));
    assert!(!warnings.contains(private));
    assert_eq!(
        call(
            &app,
            "GET",
            "/files/reports/archive.pdf",
            false,
            vec![],
            200
        )
        .await,
        b"original"
    );
    call(&app, "GET", route, false, vec![], 404).await;
    call(&app, "GET", "/files/hidden.pdf", false, vec![], 404).await;
    let warnings = apply(
        &package_files,
        "media",
        json!({"media:public/files/reports/archive.pdf":"keep"}),
    )
    .await;
    assert!(warnings.contains(added) && warnings.contains("已有公开内容"));
    assert_eq!(call(&app, "GET", route, false, vec![], 200).await, b"added");
    call(&app, "GET", "/files/hidden.pdf", false, vec![], 404).await;
    call(
        &app,
        "DELETE",
        "/api/admin/media/library?path=/files/hidden.pdf",
        true,
        vec![],
        409,
    )
    .await;
    let (bytes, report) = package::export(&pool, &store, false, true, None)
        .await
        .unwrap();
    let files = package::unpack(&bytes).unwrap();
    assert_eq!(files[old], b"original");
    assert_eq!(files[added], b"added");
    assert!(!files.contains_key(private));
    assert_eq!(report["missing"], json!([]));

    // Move an article without selecting unlisted manuscripts. Preserve the
    // old CMS bytes privately even when the archive contains another copy.
    let mut doc = document(&package_files, DOC).unwrap();
    doc["articles"][1]["contentPath"] = json!("moved.md");
    package_files.insert(DOC.into(), yaml(&doc).unwrap());
    let old_body = package_files
        .insert("content/posts/latest.md".into(), b"unselected".to_vec())
        .unwrap();
    package_files.insert("content/posts/moved.md".into(), b"moved".to_vec());
    apply(&package_files, "articles", json!({})).await;
    let saved = db::all_files(&mut pool.acquire().await.unwrap())
        .await
        .unwrap();
    assert_eq!(saved["content/posts/latest.md"], old_body);
    assert_eq!(saved["content/posts/moved.md"], b"moved");
    call(
        &app,
        "GET",
        "/files/reports/archive.pdf",
        false,
        vec![],
        404,
    )
    .await;
    call(&app, "GET", route, false, vec![], 404).await;
    let (bytes, _) = package::export(&pool, &store, false, true, None)
        .await
        .unwrap();
    let files = package::unpack(&bytes).unwrap();
    assert!(!files.contains_key(old) && !files.contains_key(added));
    assert!(!files.contains_key("content/posts/latest.md"));
}

#[tokio::test]
async fn configured_media_urls_follow_the_site_base_across_import_export_and_changes() {
    let pool = db::open("sqlite::memory:").await.unwrap();
    let store = MediaStore::temporary();
    let app = service_with_media(pool.clone(), store.clone());
    let root = "https://blog.example:8443/journal";
    let mut files = fixture();
    let mut settings = document(&files, SETTINGS).unwrap();
    settings["seo"]["siteUrl"] = json!(format!("{root}/"));
    settings["branding"] = json!({"logoUrl":format!("{root}/uploads/logo.png")});
    files.insert(SETTINGS.into(), yaml(&settings).unwrap());
    let mut doc = document(&files, DOC).unwrap();
    doc["articles"][1]["imageUrl"] = json!(format!("{root}/uploads/cover.png"));
    files.insert(DOC.into(), yaml(&doc).unwrap());
    let picture = crate::public::segment("图 #1%.png");
    files.insert(
        "content/posts/latest.md".into(),
        format!(
            "![photo]({root}/uploads/{picture}?v=1#hero)\n\n\
             <img src=\"{root}/uploads/inline.png\" alt=\"\">\n\n\
             <a href=\"{root}/files/guide.pdf\">PDF</a>"
        )
        .into_bytes(),
    );
    files.insert(
        ABOUT.into(),
        format!("[doc]({root}/files/about.pdf)").into_bytes(),
    );
    let public = [
        "/uploads/logo.png",
        "/uploads/cover.png",
        "/uploads/inline.png",
        "/files/guide.pdf",
        "/files/about.pdf",
        "/uploads/page.png",
        "/uploads/图 #1%.png",
    ];
    for path in public {
        files.insert(format!("public{path}"), path.as_bytes().to_vec());
    }
    let mut missing = files.clone();
    missing.remove("public/files/guide.pdf");
    let report = package::import(&pool, &store, missing, true, false)
        .await
        .unwrap();
    assert!(
        report
            .warnings
            .iter()
            .any(|w| w.contains("public/files/guide.pdf"))
    );
    package::import(&pool, &store, files, false, true)
        .await
        .unwrap();
    let page = json!({"title":"Photos","slug":"photos","draft":false,
        "content":format!("![]({root}/uploads/page.png)")});
    api(&app, "POST", "/api/admin/pages", page, 200).await;
    let export = async || {
        package::unpack(&call(&app, "GET", "/api/admin/export", true, vec![], 200).await).unwrap()
    };
    let published = export().await;
    for path in public {
        let route = crate::public::media_url(&path[1..]);
        assert_eq!(
            call(&app, "GET", &route, false, vec![], 200).await,
            path.as_bytes()
        );
        assert_eq!(published[&format!("public{path}")], path.as_bytes());
        let remove = format!("/api/admin/media/library?path={route}");
        api(&app, "DELETE", &remove, Value::Null, 409).await;
    }
    let set_base = async |base: &str| {
        put_current(
            &app,
            "/api/admin/settings",
            json!({"seo":{"siteUrl":base}}),
            200,
        )
        .await;
    };
    set_base("https://blog.example:8443/journal-other").await;
    let changed = export().await;
    for path in public {
        assert!(!changed.contains_key(&format!("public{path}")));
    }
    for path in [
        "/uploads/cover.png",
        "/uploads/logo.png",
        "/files/about.pdf",
        "/files/guide.pdf",
        "/uploads/page.png",
    ] {
        call(&app, "GET", path, false, vec![], 404).await;
    }
    // Root-relative images are independent of the configured domain.
    call(&app, "GET", "/media/photo.png", false, vec![], 200).await;
    set_base(root).await;
    call(&app, "GET", "/files/guide.pdf", false, vec![], 200).await;
}

#[tokio::test]
async fn absolute_urls_respect_draft_visibility_and_ignore_other_origins() {
    let pool = db::open("sqlite::memory:").await.unwrap();
    let store = MediaStore::temporary();
    let mut files = fixture();
    let mut settings = document(&files, SETTINGS).unwrap();
    let root = "https://blog.example:8443/journal";
    settings["seo"]["siteUrl"] = json!(root);
    files.insert(SETTINGS.into(), yaml(&settings).unwrap());
    files.insert(
        "content/posts/draft.md".into(),
        format!("![]({root}/media/hidden.png)").into_bytes(),
    );
    files.insert("public/uploads/revision.png".into(), b"revision".to_vec());
    files.insert("public/uploads/outside.png".into(), b"outside".to_vec());
    package::import(&pool, &store, files, false, true)
        .await
        .unwrap();
    let app = service_with_media(pool, store);
    let body = [
        "https://blog.example.evil.test:8443/journal",
        "http://blog.example:8443/journal",
        "https://blog.example:8444/journal",
        "https://blog.example:8443/journal-other",
        "https://blog.example:8443",
    ]
    .map(|base| format!("![]({base}/uploads/outside.png)"))
    .join("\n\n");
    let article = put_current(&app, "/api/admin/articles/02", json!({"content":body}), 200).await;
    let revision = json!({
        "editVersion":article["editVersion"],
        "content":format!("<img src=\"{root}/uploads/revision.png\" alt=\"\">")
    });
    api(&app, "PUT", "/api/admin/drafts/article/02", revision, 200).await;
    let exported =
        package::unpack(&call(&app, "GET", "/api/admin/export", true, vec![], 200).await).unwrap();
    for (url, status) in [
        ("/media/hidden.png", 409),
        ("/uploads/revision.png", 409),
        ("/uploads/outside.png", 200),
    ] {
        call(&app, "GET", url, false, vec![], 404).await;
        assert!(!exported.contains_key(&format!("public{url}")));
        let remove = format!("/api/admin/media/library?path={url}");
        api(&app, "DELETE", &remove, Value::Null, status).await;
    }
}
