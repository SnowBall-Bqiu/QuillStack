use super::*;
use axum::{
    body::Bytes,
    extract::State,
    http::{Method, StatusCode, Uri},
};
use std::{collections::HashMap, sync::Mutex, time::Duration};

const STORAGE: &str = "/api/admin/media/storage";
const PROBE: &str = "/api/admin/media/storage/test";
const MIGRATE: &str = "/api/admin/media/storage/migrate";
const LIBRARY: &str = "/api/admin/media/library";
const SECRET: &str = "fixture-only-credential";
const IMAGE: &[u8] = b"\x89PNG\r\n\x1a\noriginal";
const OTHER: &[u8] = b"\x89PNG\r\n\x1a\nother";
const UPLOAD: &str = "/api/admin/uploads?name=test.png";

#[derive(Default)]
struct Bucket {
    objects: HashMap<String, Bytes>,
    calls: Vec<Method>,
    deny: Option<Method>,
    deny_prefix: String,
}

// Exercise the HTTP transport and SigV4 request shape without an external bucket.
async fn object(
    State(bucket): State<Arc<Mutex<Bucket>>>,
    method: Method,
    uri: Uri,
    bytes: Bytes,
) -> (StatusCode, Bytes) {
    let query = uri.query().unwrap();
    let fields: HashMap<_, _> = url::form_urlencoded::parse(query.as_bytes()).collect();
    assert_eq!(fields["X-Amz-Algorithm"], "AWS4-HMAC-SHA256");
    assert!(fields["X-Amz-Credential"].starts_with("demo-key/"));
    assert!(fields["X-Amz-Credential"].ends_with("/us-east-1/s3/aws4_request"));
    assert_eq!(fields["X-Amz-Signature"].len(), 64);
    assert!(!query.contains(SECRET));
    let mut bucket = bucket.lock().unwrap();
    bucket.calls.push(method.clone());
    if bucket.deny.as_ref() == Some(&method) && uri.path().starts_with(&bucket.deny_prefix) {
        // A provider can echo a signed URL. The CMS must not forward this body.
        return (StatusCode::FORBIDDEN, Bytes::from(query.to_string()));
    }
    let path = uri.path();
    match method {
        Method::PUT => {
            bucket.objects.insert(path.to_string(), bytes);
            (StatusCode::OK, Bytes::new())
        }
        Method::GET => match bucket.objects.get(path) {
            Some(data) => (StatusCode::OK, data.clone()),
            None => (StatusCode::NOT_FOUND, Bytes::new()),
        },
        Method::DELETE => {
            bucket.objects.remove(path);
            (StatusCode::NO_CONTENT, Bytes::new())
        }
        _ => panic!("unexpected S3 method: {method}"),
    }
}

async fn server() -> (Arc<Mutex<Bucket>>, Value) {
    let bucket = Arc::new(Mutex::new(Bucket::default()));
    let app = Router::new().fallback(object).with_state(bucket.clone());
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    let profile = json!({
        "endpoint":format!("http://{addr}"), "bucket":"blog-assets", "prefix":"site/images/",
        "region":"us-east-1", "pathStyle":true, "accessKeyId":"demo-key", "secretAccessKey":SECRET
    });
    (bucket, profile)
}

async fn settings(app: &Router) -> Value {
    api(app, "GET", STORAGE, Value::Null, 200).await
}

async fn save_s3(app: &Router, current: &Value, profile: &Value, expected: u16) -> Value {
    let change = json!({"mode":"s3","s3":profile,"revision":current["revision"]});
    api(app, "PUT", STORAGE, change, expected).await
}

#[tokio::test]
async fn only_verified_storage_changes_take_effect_and_secrets_stay_private() {
    let app = service(db::open("sqlite::memory:").await.unwrap());
    let (bucket, mut profile) = server().await;
    for (method, path) in [
        ("GET", STORAGE),
        ("PUT", STORAGE),
        ("POST", PROBE),
        ("POST", MIGRATE),
    ] {
        call(&app, method, path, false, vec![], 401).await;
    }
    let initial = settings(&app).await;
    assert_eq!(initial["mode"], "local");
    assert_eq!(initial["profiles"], json!([]));
    let probe = api(&app, "POST", PROBE, json!({"s3": profile}), 200).await;
    assert_eq!(probe["ok"], true);
    assert_eq!(settings(&app).await, initial);
    assert_eq!(
        bucket.lock().unwrap().calls,
        [Method::PUT, Method::GET, Method::DELETE]
    );
    assert!(bucket.lock().unwrap().objects.is_empty());

    bucket.lock().unwrap().deny = Some(Method::GET);
    let failure = save_s3(&app, &initial, &profile, 502).await;
    assert!(!failure.to_string().contains("X-Amz-"));
    assert_eq!(settings(&app).await, initial);
    assert!(bucket.lock().unwrap().objects.is_empty());
    bucket.lock().unwrap().deny = None;

    let active = save_s3(&app, &initial, &profile, 200).await;
    assert_eq!(active["mode"], "s3");
    assert_eq!(active["profiles"][0]["hasSecret"], true);
    assert_eq!(active, settings(&app).await);
    assert!(!active.to_string().contains(SECRET));
    save_s3(&app, &initial, &profile, 409).await;
    profile.as_object_mut().unwrap().remove("secretAccessKey");
    api(&app, "POST", PROBE, json!({"s3": profile}), 200).await;
    let count = bucket.lock().unwrap().calls.len();
    for (key, value) in [
        ("bucket", json!("other-bucket")),
        ("prefix", json!("new")),
        ("endpoint", json!("http://127.0.0.1:1")),
        ("accessKeyId", json!("different-key")),
        ("pathStyle", json!(false)),
        ("cdnUrl", json!("//cdn.example.com")),
        ("cdnUrl", json!("ftp://cdn.example.com")),
        ("cdnUrl", json!("https://user:secret@cdn.example.com")),
        ("cdnUrl", json!("https://cdn.example.com/base?key=value")),
        ("cdnUrl", json!("https://cdn.example.com/base#fragment")),
    ] {
        let mut changed = profile.clone();
        changed[key] = value;
        api(&app, "POST", PROBE, json!({"s3":changed}), 400).await;
    }
    assert_eq!(bucket.lock().unwrap().calls.len(), count);
    assert_eq!(settings(&app).await, active);

    bucket.lock().unwrap().deny = Some(Method::PUT);
    call(&app, "POST", UPLOAD, true, IMAGE.to_vec(), 502).await;
    assert_eq!(api(&app, "GET", LIBRARY, Value::Null, 200).await, json!([]));
}

async fn upload(app: &Router, image: &[u8]) -> String {
    let raw = call(app, "POST", UPLOAD, true, image.to_vec(), 200).await;
    let response: Value = serde_json::from_slice(&raw).unwrap();
    field(&response, "url").to_owned()
}

#[tokio::test]
async fn legacy_s3_schema_does_not_break_private_local_previews() {
    let dir = tempfile::tempdir_in(".").unwrap();
    let url = format!(
        "sqlite://{}/legacy.db?mode=rwc",
        dir.path().file_name().unwrap().to_string_lossy()
    );
    let media = MediaStore::temporary();
    let pool = db::open(&url).await.unwrap();
    let app = service_with_media(pool.clone(), media.clone());
    let local = upload(&app, IMAGE).await;
    let (_, profile) = server().await;
    save_s3(&app, &settings(&app).await, &profile, 200).await;
    let remote = upload(&app, OTHER).await;
    // Reproduce the original table layout including an existing remote record.
    sqlx::query("ALTER TABLE cms_media_s3 DROP COLUMN content_hash")
        .execute(&pool)
        .await
        .unwrap();
    pool.close().await;
    for _ in 0..2 {
        let pool = db::open(&url).await.unwrap();
        let app = service_with_media(pool.clone(), media.clone());
        for (path, expected) in [(&local, IMAGE), (&remote, OTHER)] {
            let preview = format!("/api/admin/media?path={path}");
            assert_eq!(
                call(&app, "GET", &preview, true, vec![], 200).await,
                expected
            );
            call(&app, "GET", path, false, vec![], 404).await;
        }
        pool.close().await;
    }
}

#[tokio::test]
async fn dev_media_previews_and_deletes_linked_old_files_without_publishing_them() {
    let pool = db::open("sqlite::memory:").await.unwrap();
    let old = MediaStore::temporary();
    let current = MediaStore::temporary();
    let before = service_with_media(pool.clone(), old.clone());
    let setup = json!({"siteTitle":"Blog","author":"Author","email":"hello@example.org","siteUrl":"https://blog.example"});
    api(&before, "POST", "/api/admin/initialize", setup, 200).await;
    let png = include_bytes!("../default-card.png").as_slice();
    let url = upload(&before, png).await;
    let path = format!("public{url}");
    let key = old
        .key(&mut pool.acquire().await.unwrap(), &path)
        .await
        .unwrap()
        .unwrap();
    let preview = format!("/api/admin/media?path={}", crate::public::segment(&url));
    let isolated = service_with_media(pool.clone(), current.clone());
    call(&isolated, "GET", &preview, true, vec![], 404).await;

    let store = current.with_legacy_directory(old.test_directory());
    let app = service_with_media(pool.clone(), store.clone());
    let list = api(&app, "GET", LIBRARY, Value::Null, 200).await;
    assert_eq!(list[0]["public"], false);
    call(&app, "GET", &preview, false, vec![], 401).await;
    let request = Request::get(&preview)
        .header("Authorization", "Bearer test-only")
        .body(Body::empty())
        .unwrap();
    let response = app.clone().oneshot(request).await.unwrap();
    assert_eq!(response.status(), 200);
    assert_eq!(response.headers()["content-type"], "image/png");
    assert_eq!(response.headers()["cache-control"], "no-store");
    assert_eq!(
        to_bytes(response.into_body(), png.len()).await.unwrap(),
        png
    );
    call(&app, "GET", &url, false, vec![], 404).await;
    assert!(!store.test_directory().join(&key).exists());

    let new_url = upload(&app, OTHER).await;
    let mut conn = pool.acquire().await.unwrap();
    let new_key = store
        .key(&mut conn, &format!("public{new_url}"))
        .await
        .unwrap()
        .unwrap();
    assert!(store.test_directory().join(&new_key).is_file());
    let duplicate = old.test_directory().join(&new_key);
    std::fs::write(&duplicate, vec![0; OTHER.len()]).unwrap();
    drop(conn);
    for url in [&url, &new_url] {
        call(
            &app,
            "DELETE",
            &format!("{LIBRARY}?path={url}"),
            true,
            vec![],
            200,
        )
        .await;
    }
    assert!(!old.test_directory().join(key).exists());
    assert!(!store.test_directory().join(new_key).exists());
    assert!(duplicate.is_file());
    call(&app, "GET", &preview, true, vec![], 404).await;
}

async fn assert_cdn(app: &Router, path: &str, expected: &str) {
    let request = Request::get(path).body(Body::empty()).unwrap();
    let response = app.clone().oneshot(request).await.unwrap();
    assert_eq!(response.status(), StatusCode::TEMPORARY_REDIRECT);
    assert_eq!(response.headers()["location"], expected);
    assert_eq!(response.headers()["cache-control"], "no-store");
}

#[tokio::test]
async fn attachments_keep_their_permissions_and_suffix_across_storage_and_export() {
    let app = service(db::open("sqlite::memory:").await.unwrap());
    let setup = json!({"siteTitle":"Blog","author":"Author","email":"hello@example.org","siteUrl":"https://blog.example"});
    api(&app, "POST", "/api/admin/initialize", setup, 200).await;
    let (_, mut profile) = server().await;
    profile["cdnUrl"] = json!("https://cdn.example.com");
    let active = save_s3(&app, &settings(&app).await, &profile, 200).await;
    let prefs = "/api/admin/preferences/media";
    let initial = api(&app, "GET", prefs, Value::Null, 200).await;
    let mut change =
        json!({"revision":initial["revision"],"formats":["presentation"],"maxBytes":10000});
    let saved = api(&app, "PUT", prefs, change.clone(), 200).await;
    let bytes = b"presentation data";
    let raw = call(
        &app,
        "POST",
        "/api/admin/uploads?name=blog.presentation",
        true,
        bytes.to_vec(),
        200,
    )
    .await;
    let file: Value = serde_json::from_slice(&raw).unwrap();
    let url = field(&file, "url");
    assert!(url.ends_with(".presentation"));
    call(&app, "GET", url, false, vec![], 404).await;
    let list = api(&app, "GET", LIBRARY, Value::Null, 200).await;
    assert_eq!(list[0]["image"], false);
    assert_eq!(list[0]["storage"], "s3");
    let preview = format!("/api/admin/media?path={url}");
    assert_eq!(call(&app, "GET", &preview, true, vec![], 200).await, bytes);
    change["revision"] = saved["revision"].clone();
    change["formats"] = json!(["png"]);
    api(&app, "PUT", prefs, change, 200).await;
    let page = json!({"title":"Report","slug":"report","content":format!("[Download]({url})"),"draft":false});
    api(&app, "POST", "/api/admin/pages", page, 200).await;
    let req = Request::get(url).body(Body::empty()).unwrap();
    let response = app.clone().oneshot(req).await.unwrap();
    assert_eq!(response.status(), 200);
    assert_eq!(response.headers()["content-disposition"], "attachment");
    assert_eq!(
        response.headers()["content-type"],
        "application/octet-stream"
    );
    assert_eq!(
        to_bytes(response.into_body(), 10000).await.unwrap(),
        &bytes[..]
    );
    let change = json!({"mode":"local","revision":active["revision"],"migrate":true});
    api(&app, "PUT", STORAGE, change, 200).await;
    assert_eq!(migration_result(&app).await["remoteCount"], 0);
    assert_eq!(call(&app, "GET", url, false, vec![], 200).await, bytes);
    let archive = call(&app, "GET", "/api/admin/export", true, vec![], 200).await;
    assert_eq!(
        package::unpack(&archive).unwrap()[&format!("public{url}")],
        bytes
    );
    api(
        &app,
        "DELETE",
        &format!("{LIBRARY}?path={url}"),
        Value::Null,
        409,
    )
    .await;
}

#[tokio::test]
async fn cdn_follows_the_public_objects_profile_until_migrated() {
    let app = service(db::open("sqlite::memory:").await.unwrap());
    let setup = json!({"siteTitle":"Blog","author":"Author","email":"hello@example.org","siteUrl":"https://blog.example"});
    api(&app, "POST", "/api/admin/initialize", setup, 200).await;
    let local = upload(&app, OTHER).await;
    let (bucket, mut profile) = server().await;
    profile["prefix"] = json!("博客/images 1/");
    let original = save_s3(&app, &settings(&app).await, &profile, 200).await;
    let remote = upload(&app, IMAGE).await;
    let key = bucket
        .lock()
        .unwrap()
        .objects
        .keys()
        .next()
        .unwrap()
        .clone();
    let filename = key.rsplit('/').next().unwrap();
    let cdn = format!("https://cdn.example.com/base/%E5%8D%9A%E5%AE%A2/images%201/{filename}");

    // Enabling a CDN on an existing profile must reuse its secret and original key.
    profile.as_object_mut().unwrap().remove("secretAccessKey");
    profile["cdnUrl"] = json!("https://cdn.example.com/base/");
    let enabled = save_s3(&app, &original, &profile, 200).await;
    assert_eq!(enabled["profileId"], original["profileId"]);
    assert_eq!(enabled["profiles"].as_array().unwrap().len(), 1);
    let stored = settings(&app).await;
    assert_eq!(
        field(&stored["profiles"][0], "cdnUrl").trim_end_matches('/'),
        "https://cdn.example.com/base"
    );
    call(&app, "GET", &remote, false, vec![], 404).await;
    let preview = format!("/api/admin/media?path={remote}");
    assert_eq!(call(&app, "GET", &preview, true, vec![], 200).await, IMAGE);

    let logos = json!({"branding":{"logoUrl":remote,"faviconUrl":local}});
    put_current(&app, "/api/admin/settings", logos, 200).await;
    let page = json!({"title":"Project","slug":"project","content":"Body","draft":false,"imageUrl":remote});
    let published = api(&app, "POST", "/api/admin/pages", page, 200).await;
    let cover = format!("/share/images/pages/{}", field(&published, "id"));
    bucket.lock().unwrap().calls.clear();
    assert_cdn(&app, &remote, &cdn).await;
    assert_cdn(&app, &cover, &cdn).await;
    assert!(bucket.lock().unwrap().calls.is_empty());
    assert_eq!(call(&app, "GET", &preview, true, vec![], 200).await, IMAGE);
    assert_eq!(call(&app, "GET", &local, false, vec![], 200).await, OTHER);
    let zip = call(&app, "GET", "/api/admin/export", true, vec![], 200).await;
    let files = package::unpack(&zip).unwrap();
    assert_eq!(files[&format!("public{remote}")], IMAGE);
    assert!(!String::from_utf8_lossy(&files[SETTINGS]).contains("cdn.example.com"));

    profile["cdnUrl"] = json!("");
    let disabled = save_s3(&app, &enabled, &profile, 200).await;
    assert_eq!(disabled["profileId"], original["profileId"]);
    assert_eq!(call(&app, "GET", &remote, false, vec![], 200).await, IMAGE);
    profile["cdnUrl"] = json!("https://cdn.example.com/base");
    let enabled = save_s3(&app, &disabled, &profile, 200).await;
    let change = json!({"mode":"local","revision":enabled["revision"]});
    let switched = api(&app, "PUT", STORAGE, change, 200).await;
    assert_cdn(&app, &remote, &cdn).await;
    let migrate = json!({"revision":switched["revision"]});
    api(&app, "POST", MIGRATE, migrate, 200).await;
    assert_eq!(migration_result(&app).await["remoteCount"], 0);
    assert_eq!(call(&app, "GET", &remote, false, vec![], 200).await, IMAGE);
    assert_eq!(call(&app, "GET", &cover, false, vec![], 200).await, IMAGE);
}

#[tokio::test]
async fn switching_targets_keeps_original_locations_visibility_and_export_bytes() {
    let pool = db::open("sqlite::memory:").await.unwrap();
    let media = MediaStore::temporary();
    let app = service_with_media(pool.clone(), media.clone());
    let (bucket, mut profile) = server().await;
    let local = upload(&app, OTHER).await;
    let first = save_s3(&app, &settings(&app).await, &profile, 200).await;
    let original = upload(&app, IMAGE).await;
    call(&app, "GET", &original, false, vec![], 404).await;
    let calls = bucket.lock().unwrap().calls.len();
    let change = json!({"items":[{"path":original,"previousName":"test.png","name":"new.png"}]});
    let updated = api(&app, "PUT", LIBRARY, change, 200).await;
    let remote = field(&updated["items"][0], "url").to_owned();
    assert_eq!(remote, "/uploads/new.png");
    let preview = format!("/api/admin/media?path={remote}");
    call(&app, "GET", &original, false, vec![], 404).await;
    call(&app, "GET", &remote, false, vec![], 404).await;
    assert_eq!(bucket.lock().unwrap().calls.len(), calls);
    let remote_key = {
        let mut store = bucket.lock().unwrap();
        assert_eq!(store.objects.len(), 1);
        // A same-size overwrite must be detected before caching or exporting it.
        *store.objects.values_mut().next().unwrap() = Bytes::from(vec![0; IMAGE.len()]);
        store.objects.keys().next().unwrap().clone()
    };
    assert!(remote_key.starts_with("/blog-assets/site/images/"));
    call(&app, "GET", &preview, true, vec![], 502).await;
    bucket
        .lock()
        .unwrap()
        .objects
        .insert(remote_key.clone(), Bytes::from_static(IMAGE));
    assert_eq!(call(&app, "GET", &preview, true, vec![], 200).await, IMAGE);
    assert_eq!(
        std::fs::read_dir(media.test_directory()).unwrap().count(),
        1
    );

    profile["bucket"] = json!("second-bucket");
    let second = save_s3(&app, &first, &profile, 200).await;
    assert_ne!(first["profileId"], second["profileId"]);
    let zip = package::archive(fixture()).unwrap();
    call(&app, "POST", "/api/admin/import", true, zip, 200).await;
    assert!(
        bucket
            .lock()
            .unwrap()
            .objects
            .iter()
            .any(|(key, data)| key.starts_with("/second-bucket/site/images/")
                && data == b"image".as_slice())
    );

    let change = json!({"mode":"local","revision":second["revision"]});
    api(&app, "PUT", STORAGE, change, 200).await;
    let app = service_with_media(pool, media);
    assert_eq!(settings(&app).await["mode"], "local");
    let logo = json!({"branding":{"logoUrl":remote,"faviconUrl":local}});
    put_current(&app, "/api/admin/settings", logo, 200).await;
    call(&app, "GET", &original, false, vec![], 307).await;
    let library = api(&app, "GET", LIBRARY, Value::Null, 200).await;
    for (path, storage, bytes) in [(&local, "local", OTHER), (&remote, "s3", IMAGE)] {
        assert!(
            library
                .as_array()
                .unwrap()
                .iter()
                .any(|item| item["url"] == *path && item["storage"] == storage)
        );
        assert_eq!(call(&app, "GET", path, false, vec![], 200).await, bytes);
    }
    let zip = call(&app, "GET", "/api/admin/export", true, vec![], 200).await;
    let files = package::unpack(&zip).unwrap();
    assert_eq!(files[&format!("public{local}")], OTHER);
    assert_eq!(files[&format!("public{remote}")], IMAGE);
    assert!(!files.contains_key(&format!("public{original}")));
    assert_eq!(files["public/media/photo.png"], b"image");
    assert!(!files.contains_key("public/media/hidden.png"));
    assert!(!String::from_utf8_lossy(&files[SETTINGS]).contains(SECRET));
    let public = api(&app, "GET", "/api/public/settings", Value::Null, 200).await;
    assert!(!public.to_string().contains(SECRET));

    let remove = format!("{LIBRARY}?path={remote}");
    api(&app, "DELETE", &remove, Value::Null, 409).await;
    put_current(&app, "/api/admin/settings", json!({"branding":null}), 200).await;
    call(&app, "GET", &original, false, vec![], 404).await;
    bucket.lock().unwrap().deny = Some(Method::DELETE);
    api(&app, "DELETE", &remove, Value::Null, 502).await;
    assert_eq!(call(&app, "GET", &preview, true, vec![], 200).await, IMAGE);
    bucket.lock().unwrap().deny = None;
    api(&app, "DELETE", &remove, Value::Null, 200).await;
    assert!(!bucket.lock().unwrap().objects.contains_key(&remote_key));
    call(&app, "GET", &preview, true, vec![], 404).await;
}

async fn migration_result(app: &Router) -> Value {
    tokio::time::timeout(Duration::from_secs(10), async {
        loop {
            let state = settings(app).await;
            if state["migration"]["running"] == false {
                return state;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .expect("migration did not finish")
}

#[tokio::test]
async fn migration_retries_only_failed_objects_and_preserves_remote_copies() {
    let pool = db::open("sqlite::memory:").await.unwrap();
    let media = MediaStore::temporary();
    let app = service_with_media(pool.clone(), media.clone());
    let (bucket, mut profile) = server().await;
    let first = save_s3(&app, &settings(&app).await, &profile, 200).await;
    let a = upload(&app, IMAGE).await;
    profile["bucket"] = json!("another-bucket");
    save_s3(&app, &first, &profile, 200).await;
    let b = upload(&app, OTHER).await;
    let status = settings(&app).await;
    assert_eq!(status["remoteCount"], 2);
    assert_eq!(status["remoteBytes"], IMAGE.len() + OTHER.len());
    let originals = {
        let mut store = bucket.lock().unwrap();
        store.deny = Some(Method::GET);
        store.deny_prefix = "/another-bucket/".into();
        store.objects.clone()
    };
    let local = json!({"mode":"local","revision":status["revision"],"migrate":true});
    api(&app, "PUT", STORAGE, local, 200).await;
    let partial = migration_result(&app).await;
    assert_eq!(partial["mode"], "local");
    assert_eq!(partial["remoteCount"], 1);
    assert_eq!(partial["remoteBytes"], OTHER.len());
    assert_eq!(partial["migration"]["total"], 2);
    assert_eq!(partial["migration"]["completed"], 1);
    assert_eq!(partial["migration"]["failed"], 1);
    assert!(partial["migration"]["error"].is_string());
    assert!(!partial.to_string().contains("X-Amz-"));

    {
        let mut store = bucket.lock().unwrap();
        store.deny = None;
        store.calls.clear();
    }
    let retry = json!({"revision":partial["revision"]});
    api(&app, "POST", MIGRATE, retry, 200).await;
    let done = migration_result(&app).await;
    assert_eq!(done["remoteCount"], 0);
    assert_eq!(done["remoteBytes"], 0);
    assert_eq!(done["migration"]["completed"], 1);
    assert_eq!(done["migration"]["failed"], 0);
    assert!(done["migration"]["error"].is_null());
    let repeat = json!({"revision":done["revision"]});
    api(&app, "POST", MIGRATE, repeat, 200).await;
    migration_result(&app).await;
    {
        let mut store = bucket.lock().unwrap();
        assert_eq!(store.calls, [Method::GET]);
        assert_eq!(store.objects, originals);
        store.deny = Some(Method::GET);
        store.deny_prefix.clear();
    }
    // Fresh in-memory cache and a failing S3 endpoint force reads from disk.
    let app = service_with_media(pool, media);
    for (path, expected) in [(a, IMAGE), (b, OTHER)] {
        let preview = format!("/api/admin/media?path={path}");
        assert_eq!(
            call(&app, "GET", &preview, true, vec![], 200).await,
            expected
        );
    }
    assert_eq!(bucket.lock().unwrap().calls, [Method::GET]);
}

#[tokio::test]
async fn local_integrity_is_verified_on_read_and_export() {
    let pool = db::open("sqlite::memory:").await.unwrap();
    let media = MediaStore::temporary();
    package::import(&pool, &media, fixture(), false, true)
        .await
        .unwrap();
    let key = media
        .key(&mut pool.acquire().await.unwrap(), "public/media/photo.png")
        .await
        .unwrap()
        .unwrap();
    let file = media.test_directory().join(key);
    for damaged in [b"imag".as_slice(), b"imAge".as_slice()] {
        tokio::fs::write(&file, damaged).await.unwrap();
        let app = service_with_media(pool.clone(), media.clone());
        call(&app, "GET", "/media/photo.png", false, vec![], 502).await;
        for preview in [false, true] {
            let error = package::export(&pool, &media, false, preview, None)
                .await
                .unwrap_err();
            assert!(error.1.contains("public/media/photo.png"));
        }
    }
    tokio::fs::write(&file, b"image").await.unwrap();
    package::export(&pool, &media, false, true, None)
        .await
        .unwrap();
}

#[tokio::test]
async fn cleanup_requires_commit_and_cannot_delete_a_reused_url() {
    use crate::media::cleanup;
    let pool = db::open("sqlite::memory:").await.unwrap();
    let media = MediaStore::temporary();
    let state = Arc::new(Service {
        pool: pool.clone(),
        media: media.clone(),
        token: None,
        origins: vec![],
        base_url: None,
        cache: Cache::new(false, None, 1024).unwrap(),
    });
    let path = "public/images/disposable.png";
    let mut tx = pool.begin().await.unwrap();
    let staged = media.save(&mut tx, path, b"original").await.unwrap();
    staged.keep();
    tx.commit().await.unwrap();
    let mut tx = pool.begin().await.unwrap();
    let file = media.lookup(&mut tx, path).await.unwrap().unwrap();
    let key = cleanup::schedule(&mut tx, path, &file).await.unwrap();
    tx.rollback().await.unwrap();
    cleanup::finish(&state, &key, false).await.unwrap();
    let mut tx = pool.begin().await.unwrap();
    assert_eq!(
        media.read(&mut tx, path).await.unwrap().unwrap(),
        b"original"
    );
    cleanup::schedule(&mut tx, path, &file).await.unwrap();
    tx.commit().await.unwrap();
    // Simulate a process stopping just after the commit and before cleanup.
    let mut tx = pool.begin().await.unwrap();
    assert!(media.lookup(&mut tx, path).await.unwrap().is_none());
    let staged = media.save(&mut tx, path, b"replacement").await.unwrap();
    staged.keep();
    tx.commit().await.unwrap();
    assert!(media.test_directory().join(&key).exists());
    for _ in 0..2 {
        cleanup::finish(&state, &key, false).await.unwrap();
    }
    assert!(!media.test_directory().join(&key).exists());
    assert_eq!(
        media
            .read(&mut pool.acquire().await.unwrap(), path)
            .await
            .unwrap()
            .unwrap(),
        b"replacement"
    );
}
