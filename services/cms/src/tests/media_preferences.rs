use super::*;

const PREFERENCES: &str = "/api/admin/preferences/media";
const UPLOAD: &str = "/api/admin/uploads?name=photo.jpg";
const LIMIT: usize = 64_000_000;

#[tokio::test]
async fn preferences_are_owner_only_validated_and_versioned() {
    let pool = db::open("sqlite::memory:").await.unwrap();
    let app = service(pool.clone());
    let other = service(pool);
    for verb in ["GET", "PUT"] {
        call(&app, verb, PREFERENCES, false, vec![], 401).await;
    }
    let defaults = api(&app, "GET", PREFERENCES, Value::Null, 200).await;
    assert_eq!(defaults["maxBytes"], 12_000_000);
    assert_eq!(defaults["limitBytes"], LIMIT);
    assert_eq!(
        defaults["formats"],
        json!(["png", "jpeg", "webp", "gif", "avif"])
    );
    let presets = defaults["availableFormats"].as_array().unwrap();
    for (id, group) in [
        ("webp", "图片"),
        ("pdf", "文档"),
        ("7z", "压缩包"),
        ("wav", "音频"),
        ("mp4", "视频"),
    ] {
        assert!(presets.iter().any(|f| f["id"] == id && f["group"] == group));
    }
    assert!(
        defaults["blockedExtensions"]
            .as_array()
            .unwrap()
            .contains(&json!("docm"))
    );
    assert_eq!(
        defaults["availableFormats"][1],
        json!({
            "id":"jpeg","label":"JPEG","extensions":["jpg","jpeg"],"mime":"image/jpeg","group":"图片"
        })
    );
    let change = json!({"revision":defaults["revision"],"formats":["jpeg"],"maxBytes":LIMIT});
    for (key, invalid) in [
        ("formats", json!([])),
        ("formats", json!(["png", "html"])),
        ("formats", json!(["exe"])),
        ("formats", json!(["docm"])),
        ("formats", json!(["js"])),
        ("formats", json!(["PDF"])),
        ("formats", json!([".dat"])),
        ("formats", json!(["a/b"])),
        ("formats", json!(["12345678901234567"])),
        ("formats", json!(["jpeg", "jpeg"])),
        ("formats", json!(["jpg"])),
        ("maxBytes", json!(999)),
        ("maxBytes", json!(1234.5)),
        ("maxBytes", json!(LIMIT + 1)),
    ] {
        let mut request = change.clone();
        request[key] = invalid;
        api(&app, "PUT", PREFERENCES, request, 400).await;
    }
    let mut large = b"\xff\xd8\xff".to_vec();
    large.resize(12_000_001, 0);
    call(&app, "POST", UPLOAD, true, large.clone(), 413).await;
    let saved = api(&app, "PUT", PREFERENCES, change.clone(), 200).await;
    assert_ne!(saved["revision"], defaults["revision"]);
    assert_eq!(saved["maxBytes"], LIMIT);
    assert_eq!(saved["formats"], json!(["jpeg"]));
    api(&other, "PUT", PREFERENCES, change, 409).await;
    call(&app, "POST", UPLOAD, true, large, 200).await;
    assert_eq!(
        api(&other, "GET", PREFERENCES, Value::Null, 200).await,
        saved
    );
}

#[tokio::test]
async fn upload_limits_apply_to_the_stream_and_new_images_only() {
    let app = service(db::open("sqlite::memory:").await.unwrap());
    let mut png = b"\x89PNG\r\n\x1a\n".to_vec();
    png.resize(1025, 0);
    let path = "/api/admin/uploads?name=image.png";
    let raw = call(&app, "POST", path, true, png.clone(), 200).await;
    let image: Value = serde_json::from_slice(&raw).unwrap();
    let preview = format!("/api/admin/media?path={}", field(&image, "url"));
    let prefs = api(&app, "GET", PREFERENCES, Value::Null, 200).await;
    let change = json!({"revision":prefs["revision"],"formats":["jpeg"],"maxBytes":1000});
    api(&app, "PUT", PREFERENCES, change, 200).await;

    assert_eq!(call(&app, "GET", &preview, true, vec![], 200).await, png);
    let mut jpeg = vec![0xff; 1000];
    jpeg[1] = 0xd8;
    call(&app, "POST", UPLOAD, true, jpeg.clone(), 200).await;
    jpeg.push(0);
    let response = call(&app, "POST", UPLOAD, true, jpeg.clone(), 413).await;
    let error: Value = serde_json::from_slice(&response).unwrap();
    assert!(field(&error, "error").contains("1 KB"));
    let stream = Body::from_stream(Body::from(jpeg).into_data_stream());
    let request = Request::post(UPLOAD)
        .header("Authorization", "Bearer test-only")
        .body(stream)
        .unwrap();
    let streamed = app.clone().oneshot(request).await.unwrap();
    assert_eq!(streamed.status(), 413);
    assert_eq!(
        to_bytes(streamed.into_body(), 1024).await.unwrap(),
        response
    );

    for (name, data, expected) in [
        ("image.PNG", &png[..10], "未启用 PNG"),
        (
            "image.jpg",
            b"RIFF1234WEBP",
            "扩展名是 JPG，实际为 WebP，请更正扩展名",
        ),
        ("image.jpg", b"missing", "无法识别图片文件头"),
        ("image.bmp", b"BM", "未启用 BMP"),
        ("image.php", b"content", "不支持该扩展名"),
        ("image", b"", "缺少扩展名"),
    ] {
        let path = format!("/api/admin/uploads?name={name}");
        let raw = call(&app, "POST", &path, true, data.to_vec(), 400).await;
        let response: Value = serde_json::from_slice(&raw).unwrap();
        assert!(field(&response, "error").contains(expected), "{response}");
    }
}

#[tokio::test]
async fn binary_unit_limits_are_preserved_until_explicitly_changed() {
    let pool = db::open("sqlite::memory:").await.unwrap();
    let old = 64 * 1024 * 1024;
    let stored = json!({"revision":"old","formats":["png"],"maxBytes":old});
    sqlx::query("INSERT INTO cms_options(opt_key,payload) VALUES ('media_preferences',?)")
        .bind(serde_json::to_vec(&stored).unwrap())
        .execute(&pool)
        .await
        .unwrap();
    let app = service(pool);
    let mut prefs = api(&app, "GET", PREFERENCES, Value::Null, 200).await;
    assert_eq!(prefs["maxBytes"], old);
    assert_eq!(prefs["limitBytes"], LIMIT);
    prefs["formats"] = json!(["txt"]);
    let mut saved = api(&app, "PUT", PREFERENCES, prefs, 200).await;
    saved["maxBytes"] = json!(old - 1);
    api(&app, "PUT", PREFERENCES, saved.clone(), 400).await;
    saved["maxBytes"] = json!(LIMIT);
    let latest = api(&app, "PUT", PREFERENCES, saved, 200).await;
    assert_eq!(latest["limitBytes"], LIMIT);
}

#[tokio::test]
async fn extra_formats_require_opt_in_and_validate_their_content() {
    use crate::media::formats::{image_mime, mime};
    assert_eq!(mime("BIN"), Some("application/octet-stream"));
    assert_eq!(mime("Js"), None);
    assert_eq!(image_mime("Pdf"), None);
    assert_eq!(image_mime("SvG"), Some("image/svg+xml"));
    let app = service(db::open("sqlite::memory:").await.unwrap());
    let path = "/api/admin/uploads?name=test.MyData";
    call(&app, "POST", path, true, b"demo".to_vec(), 400).await;
    let prefs = api(&app, "GET", PREFERENCES, Value::Null, 200).await;
    let formats = json!([
        "txt",
        "pdf",
        "zip",
        "docx",
        "bmp",
        "wav",
        "mp4",
        "mydata",
        "svg",
        "file123456789012"
    ]);
    let change = json!({"revision":prefs["revision"],"formats":formats,"maxBytes":10000});
    let saved = api(&app, "PUT", PREFERENCES, change, 200).await;
    assert_eq!(saved["formats"], formats);
    let doc = package::archive(Files::from([
        ("[Content_Types].xml".into(), b"types".to_vec()),
        ("word/document.xml".into(), b"document".to_vec()),
    ]))
    .unwrap();
    for (ext, body) in [
        ("txt", "你好".as_bytes()),
        ("PDF", b"%PDF-1.4\n"),
        ("zip", doc.as_slice()),
        ("docx", &doc),
        ("bmp", b"BM0000"),
        ("wav", b"RIFF0000WAVE"),
        ("mp4", b"0000ftypisom"),
        ("MyData", b"demo"),
        ("file123456789012", b"long extension"),
        ("svg", br#"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><path d="M0 0"/></svg>"#),
    ] {
        let path = format!("/api/admin/uploads?name=demo.{ext}");
        let raw = call(&app, "POST", &path, true, body.to_vec(), 200).await;
        let item: Value = serde_json::from_slice(&raw).unwrap();
        let url = field(&item, "url");
        assert!(url.ends_with(&format!(".{}", ext.to_ascii_lowercase())));
        let preview = format!("/api/admin/media?path={url}");
        assert_eq!(call(&app, "GET", &preview, true, vec![], 200).await, body);
    }
    for (ext, body) in [
        ("docx", b"PK\x03\x04".as_slice()),
        ("pdf", b"invalid"),
        ("mydata", b"MZ\x90\x00"),
        ("txt", b"\0\xff"),
        ("svg", br#"<svg xmlns="https://invalid.example" />"#),
        ("svg", br#"<svg><script/></svg>"#),
        ("svg", br#"<svg><g onload="x" /></svg>"#),
        ("svg", br#"<svg><path style="color:red" /></svg>"#),
        ("svg", br#"<svg><path fill="url(other)" /></svg>"#),
        ("svg", br#"<svg><path fill="&#117;rl(other)" /></svg>"#),
        ("svg", br#"<!DOCTYPE svg><svg/>"#),
        ("svg", br#"<svg/><svg/>"#),
    ] {
        let path = format!("/api/admin/uploads?name=demo.{ext}");
        call(&app, "POST", &path, true, body.to_vec(), 400).await;
    }
}

#[tokio::test]
async fn upload_preferences_do_not_constrain_package_images() {
    let pool = db::open("sqlite::memory:").await.unwrap();
    let media = MediaStore::temporary();
    let app = service_with_media(pool.clone(), media.clone());
    let prefs = api(&app, "GET", PREFERENCES, Value::Null, 200).await;
    let change = json!({"revision":prefs["revision"],"formats":["jpeg"],"maxBytes":1024});
    let saved = api(&app, "PUT", PREFERENCES, change, 200).await;
    let mut files = fixture();
    let png = vec![1; 1025];
    files.insert("public/media/photo.png".into(), png.clone());
    package::import(&pool, &media, files, false, false)
        .await
        .unwrap();
    assert_eq!(api(&app, "GET", PREFERENCES, Value::Null, 200).await, saved);
    let zip = call(&app, "GET", "/api/admin/export", true, vec![], 200).await;
    assert_eq!(
        package::unpack(&zip).unwrap()["public/media/photo.png"],
        png
    );
}
