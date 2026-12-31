use super::*;
use crate::{
    app::{self, Service},
    cache::Cache,
    db,
};
use axum::{
    Router,
    body::{Body, to_bytes},
    http::Request,
};
use serde_json::{Value, json};
use std::{sync::Arc, time::Duration};
use tower::ServiceExt;

macro_rules! sample {
    ($path:literal) => {
        include_bytes!(concat!("../../../../docs/plugins/examples/", $path)).to_vec()
    };
}
fn document(body: Vec<u8>) -> Value {
    serde_json::from_slice(&body).unwrap()
}
fn bytes(v: &Value) -> Vec<u8> {
    serde_json::to_vec(v).unwrap()
}

async fn request(router: &Router, method: &str, uri: &str, data: Vec<u8>, status: u16) -> Vec<u8> {
    let req = Request::builder()
        .uri(uri)
        .method(method)
        .header("Content-Type", "application/json")
        .header("Authorization", "Bearer qs-plugin-test")
        .body(Body::from(data))
        .unwrap();
    let r = router.clone().oneshot(req).await.unwrap();
    let actual = r.status().as_u16();
    let data = to_bytes(r.into_body(), manifest::PACKAGE).await.unwrap();
    assert_eq!(
        status,
        actual,
        "{method} {uri} => {}",
        String::from_utf8_lossy(&data)
    );
    data.to_vec()
}
async fn get(r: &Router, path: &str) -> Value {
    document(request(r, "GET", path, vec![], 200).await)
}
async fn preview(r: &Router, data: Vec<u8>, code: u16) -> Value {
    document(request(r, "POST", "/api/admin/plugins/inspect", data, code).await)
}
async fn install(r: &Router, data: Vec<u8>) -> String {
    let report = preview(r, data.clone(), 200).await;
    let m = &report["manifest"];
    let id = m["id"].as_str().unwrap();
    let grants = m["permissions"]
        .as_array()
        .unwrap()
        .iter()
        .map(|p| p.as_str().unwrap())
        .collect::<Vec<_>>()
        .join(",");
    let path = format!(
        "/api/admin/plugins/install?sha256={}&grants={grants}",
        report["sha256"].as_str().unwrap()
    );
    request(r, "POST", &path, data, 200).await;
    id.to_string()
}
async fn control(r: &Router, id: &str, data: Value, code: u16) {
    request(
        r,
        "PUT",
        &format!("/api/admin/plugins/{id}"),
        bytes(&data),
        code,
    )
    .await;
}
async fn enable(r: &Router, id: &str) {
    control(r, id, json!({"action":"enable"}), 200).await;
}
async fn edit_version(r: &Router, id: &str) -> Value {
    get(r, "/api/admin/plugins").await["items"]
        .as_array()
        .unwrap()
        .iter()
        .find(|item| item["manifest"]["id"] == id)
        .unwrap()["editVersion"]
        .clone()
}
async fn setup(url: &str) -> (sqlx::AnyPool, Router) {
    let pool = db::open(url).await.unwrap();
    store::init(&pool).await.unwrap();
    let service = Arc::new(Service {
        pool: pool.clone(),
        media: crate::media::MediaStore::temporary(),
        token: Some(app::digest("qs-plugin-test")),
        origins: vec![],
        base_url: Some("https://example.org".into()),
        cache: Cache::new(true, None, 1024 * 1024).unwrap(),
    });
    (pool, app::router(service))
}

async fn lifecycle(url: &str) {
    let (pool, r) = setup(url).await;
    let original = sample!("settings.json");
    let mut m = document(original.clone());
    let id = install(&r, original).await;
    enable(&r, &id).await;
    let version = edit_version(&r, &id).await;
    control(
        &r,
        &id,
        json!({"action":"config","config":{"limit":11}}),
        412,
    )
    .await;
    control(
        &r,
        &id,
        json!({"action":"config","editVersion":version,"config":{"limit":90}}),
        400,
    )
    .await;
    control(
        &r,
        &id,
        json!({"action":"config","editVersion":version,"config":{"limit":11}}),
        200,
    )
    .await;
    control(
        &r,
        &id,
        json!({"action":"config","editVersion":version,"config":{"limit":12}}),
        412,
    )
    .await;
    control(
        &r,
        &id,
        json!({"action":"priority","editVersion":version,"priority":42}),
        412,
    )
    .await;
    m["version"] = json!("1.1.0");
    m["dataVersion"] = json!(2);
    preview(&r, bytes(&m), 400).await;
    m["migration"] = json!({"from":1,"renameSettings":{"limit":"size"},"renameStorage":{}});
    let schema = m["settingsSchema"].as_object_mut().unwrap();
    let old = schema.remove("limit").unwrap();
    schema.insert("size".into(), old);
    install(&r, bytes(&m)).await;
    let status = get(&r, "/api/admin/plugins").await;
    let item = &status["items"][0];
    assert_eq!(item["config"]["size"], 11);
    assert_eq!(item["rollbackVersion"], "1.0.0");
    assert_eq!(item["enabled"], true);
    assert_eq!(item["peakMemoryKiB"], 0);
    // Drop an uncommitted switch, just as a terminated deployment would.
    let mut tx = store::lock(&pool).await.unwrap();
    store::remove(&mut tx, &id).await.unwrap();
    tx.rollback().await.unwrap();
    control(&r, &id, json!({"action":"rollback"}), 200).await;
    let item = &get(&r, "/api/admin/plugins").await["items"][0];
    assert_eq!(item["config"]["limit"], 11);
    assert_eq!(item["manifest"]["version"], "1.0.0");
    assert_eq!(item["enabled"], false);
    control(&r, &id, json!({"action":"uninstall"}), 200).await;
    assert_eq!(
        get(&r, "/api/admin/plugins").await["items"][0]["installed"],
        false
    );
    control(&r, &id, json!({"action":"purge"}), 400).await;
    control(&r, &id, json!({"action":"purge","confirm":id}), 200).await;
    assert_eq!(get(&r, "/api/admin/plugins").await["items"], json!([]));
}
#[tokio::test]
async fn upgrade_and_restore_sqlite() {
    lifecycle("sqlite::memory:").await;
}
#[tokio::test]
#[ignore = "requires an empty dedicated CMS_PLUGIN_TEST_MYSQL_URL database"]
async fn upgrade_and_restore_mysql() {
    let url = std::env::var("CMS_PLUGIN_TEST_MYSQL_URL").unwrap();
    lifecycle(&url).await;
    check_routes(&url).await;
    check_events(&url).await;
}

#[tokio::test]
async fn routes_config_and_assets() {
    check_routes("sqlite::memory:").await;
}

#[tokio::test]
async fn frame_placement_and_boolean_bindings_keep_private_settings_out_of_public_data() {
    let (_, r) = setup("sqlite::memory:").await;
    let (_, files) = manifest::unpack(&sample!("frame.zip")).unwrap();
    let archive = |m: &Value| {
        let mut bundle = files.clone();
        bundle.insert("manifest.json".into(), bytes(m));
        crate::package::archive(bundle).unwrap()
    };
    let mut frame = document(sample!("frame.json"));
    let item = &mut frame["contributes"][0];
    item["placement"] = json!("edge-right");
    item["alternate"] = json!(true);
    assert!(manifest::unpack(&archive(&frame)).is_ok());
    for (key, value) in [
        ("placement", json!("bottom-right")),
        ("placement", Value::Null),
        ("alternate", json!("true")),
        ("alternate", Value::Null),
        ("unexpected", json!(true)),
    ] {
        let mut invalid = frame.clone();
        invalid["contributes"][0][key] = value;
        assert!(manifest::unpack(&archive(&invalid)).is_err());
    }
    frame["settingsSchema"] = json!({
        "switch":{"type":"boolean","title":"替代模式","default":false},
        "note":{"type":"string","title":"私有备注","maxLength":20,"default":"private"}
    });
    frame["contributes"][0]["bindings"] = json!({"alternate":"switch"});
    // A static boolean needs no permission. Reading a setting always does.
    assert!(manifest::unpack(&archive(&frame)).is_err());
    frame["permissions"] = json!(["ui.public", "ui.admin", "config.read", "config.write"]);
    for key in ["missing", "note"] {
        let mut invalid = frame.clone();
        invalid["contributes"][0]["bindings"]["alternate"] = json!(key);
        assert!(manifest::unpack(&archive(&invalid)).is_err());
    }
    let mut no_literal = frame.clone();
    no_literal["contributes"][0]
        .as_object_mut()
        .unwrap()
        .remove("alternate");
    assert!(manifest::unpack(&archive(&no_literal)).is_ok());
    let id = install(&r, archive(&frame)).await;
    enable(&r, &id).await;
    let result = get(&r, "/api/public/plugins").await;
    let widget = &result[0];
    assert_eq!(widget["placement"], "edge-right");
    assert_eq!(widget["alternate"], false);
    assert!(widget.get("bindings").is_none() && widget.get("config").is_none());
    assert!(!result.to_string().contains("private"));
    let html = request(&r, "GET", widget["frameUrl"].as_str().unwrap(), vec![], 200).await;
    assert!(
        String::from_utf8(html)
            .unwrap()
            .contains("connect-src 'none'")
    );
    let version = edit_version(&r, &id).await;
    for (value, status) in [(json!("true"), 400), (json!(true), 200)] {
        control(
            &r,
            &id,
            json!({"action":"config","editVersion":version,"config":{"switch":value}}),
            status,
        )
        .await;
    }
    assert_eq!(get(&r, "/api/public/plugins").await[0]["alternate"], true);
}

async fn check_routes(url: &str) {
    let (_, r) = setup(url).await;
    let page = sample!("page.json");
    let denied = format!(
        "/api/admin/plugins/install?sha256={}&grants=",
        manifest::checksum(&page)
    );
    request(&r, "POST", &denied, page.clone(), 400).await;
    let id = install(&r, page.clone()).await;
    assert_eq!(get(&r, "/api/public/plugins").await, json!([]));
    let mut other = document(page.clone());
    other["id"] = json!("sample.second");
    preview(&r, bytes(&other), 409).await;
    other["contributes"][0]["path"] = json!("/admin");
    preview(&r, bytes(&other), 400).await;
    other["contributes"][0]["path"] = json!("/second");
    other["requires"] = json!({"example.reading":"1.0.0"});
    preview(&r, bytes(&other), 409).await;
    enable(&r, &id).await;
    let dependent = install(&r, bytes(&other)).await;
    enable(&r, &dependent).await;
    control(&r, &id, json!({"action":"disable"}), 400).await;
    let mut cyclic = document(page);
    cyclic["version"] = json!("1.0.1");
    cyclic["requires"] = json!({"sample.second":"1.0.0"});
    preview(&r, bytes(&cyclic), 400).await;
    let result = get(&r, "/api/public/plugins/page?path=/reading-guide").await;
    assert_eq!(result["id"], "reading");
    assert_eq!(result["shareUrl"], "/share/plugins/example.reading/reading");
    let cat = install(&r, sample!("cat.zip")).await;
    enable(&r, &cat).await;
    control(
        &r,
        &cat,
        json!({"action":"config","editVersion":edit_version(&r,&cat).await,"config":{"corner":"top-right"}}),
        200,
    )
    .await;
    let list = get(&r, "/api/public/plugins").await;
    let widget = list
        .as_array()
        .unwrap()
        .iter()
        .find(|c| c["id"] == "cat")
        .unwrap();
    assert_eq!(widget["placement"], "top-right");
    assert!(widget.get("config").is_none());
    let asset = widget["assetUrl"].as_str().unwrap();
    assert!(
        request(&r, "GET", asset, vec![], 200)
            .await
            .starts_with(b"\x89PNG")
    );
    control(&r, &cat, json!({"action":"disable"}), 200).await;
    request(&r, "GET", asset, vec![], 404).await;
    let frame = install(&r, sample!("frame.zip")).await;
    enable(&r, &frame).await;
    let doc = request(
        &r,
        "GET",
        "/api/admin/plugins/example.timer/frame",
        vec![],
        200,
    )
    .await;
    assert!(
        String::from_utf8(doc)
            .unwrap()
            .contains("connect-src 'none'")
    );
    control(&r, &frame, json!({"action":"disable"}), 200).await;
    request(
        &r,
        "GET",
        "/api/public/plugins/example.timer/frame",
        vec![],
        404,
    )
    .await;
}
fn code(body: &str) -> Vec<u8> {
    wat::parse_str(format!(r#"(module (memory (export "memory") 2) (func (export "handle") (param i32 i32) (result i64) {body}))"#)).unwrap()
}

#[tokio::test]
async fn subprocess_limits_and_valid_output() {
    let (m, files) = manifest::unpack(&sample!("events.zip")).unwrap();
    let wasm = &files["worker.wasm"];
    let from_wat = wat::parse_bytes(&sample!("worker.wat")).unwrap().to_vec();
    for module in [wasm, &from_wat] {
        let reply = sandbox::invoke(module, &m.limits, Some(json!({"event":"post.published"})))
            .await
            .unwrap();
        assert_eq!(reply.output["increment"], "deliveries");
        assert_eq!(reply.memory_kib, 128);
    }
    for body in [
        "unreachable",
        "loop br 0 end i64.const 0",
        "i32.const 600 memory.grow drop i64.const 0",
        "i64.const 99999999",
    ] {
        assert!(
            sandbox::invoke(&code(body), &m.limits, Some(json!({})))
                .await
                .is_err()
        );
    }
    let mut tiny = m.limits.clone();
    tiny.timeout_ms = 50;
    let timeout = sandbox::invoke(wasm, &tiny, Some(json!({"_testFailure":"hang"})))
        .await
        .unwrap_err();
    assert_eq!(timeout.1, "插件执行超时，已终止进程");
    let crashed = sandbox::invoke(wasm, &m.limits, Some(json!({"_testFailure":"exit"})))
        .await
        .unwrap_err();
    assert!(crashed.1.contains("插件进程异常"));
    assert!(
        sandbox::invoke(wasm, &m.limits, Some(json!({})))
            .await
            .is_ok()
    );
    let bad = wat::parse_str(r#"(module (import "host" "opaque" (func)))"#).unwrap();
    assert!(sandbox::invoke(&bad, &m.limits, None).await.is_err());
}
async fn until(
    pool: &sqlx::AnyPool,
    id: &str,
    cond: impl Fn(&store::Plugin) -> bool,
) -> store::Plugin {
    for _ in 0..120 {
        let p = store::get(&mut pool.acquire().await.unwrap(), id)
            .await
            .unwrap();
        if cond(&p) {
            return p;
        }
        tokio::time::sleep(Duration::from_millis(30)).await;
    }
    panic!("插件任务未完成：{id}");
}

#[tokio::test]
async fn publish_withdraw_retry_and_fault_isolation() {
    check_events("sqlite::memory:").await;
}
async fn check_events(url: &str) {
    let (pool, r) = setup(url).await;
    let id = install(&r, sample!("events.zip")).await;
    enable(&r, &id).await;
    let m = json!({"id":"demo","slug":"demo","title":"作品","publishedAt":"2020-01-01T00:00:00Z","tags":[]});
    db::index(&mut pool.acquire().await.unwrap(), &m, "content", 0, None)
        .await
        .unwrap();
    runtime::tick(&pool).await.unwrap();
    let p = until(&pool, &id, |p| p.storage["deliveries"] == 1).await;
    assert_eq!(p.history[0]["event"], "post.published");
    runtime::tick(&pool).await.unwrap();
    db::remove_index(&mut pool.acquire().await.unwrap(), "demo")
        .await
        .unwrap();
    tokio::time::sleep(Duration::from_millis(1020)).await;
    runtime::tick(&pool).await.unwrap();
    let p = until(&pool, &id, |p| p.storage["deliveries"] == 2).await;
    assert_eq!(p.history[0]["event"], "post.withdrawn");
    assert_eq!(p.history.len(), 2);
    let mut manifest = document(sample!("tools.json"));
    manifest["id"] = json!("example.fault");
    manifest["failurePolicy"]["pauseAfter"] = json!(1);
    let broken = code("unreachable");
    manifest["integrity"]["worker.wasm"] = json!(manifest::checksum(&broken));
    let zip = crate::package::archive(std::collections::BTreeMap::from([
        ("manifest.json".into(), bytes(&manifest)),
        ("worker.wasm".into(), broken),
    ]))
    .unwrap();
    let fault = install(&r, zip).await;
    enable(&r, &fault).await;
    let action = bytes(&json!({"page":"tool","input":"ok"}));
    request(
        &r,
        "POST",
        "/api/admin/plugins/example.fault/action",
        action.clone(),
        400,
    )
    .await;
    assert!(
        store::get(&mut pool.acquire().await.unwrap(), &fault)
            .await
            .unwrap()
            .paused
    );
    let tool = install(&r, sample!("tools.zip")).await;
    enable(&r, &tool).await;
    let out = document(
        request(
            &r,
            "POST",
            "/api/admin/plugins/example.tools/action",
            action,
            200,
        )
        .await,
    );
    assert_eq!(out["message"], "已完成一次调用");
    assert!(
        get(&r, "/api/admin/plugins").await["items"]
            .as_array()
            .unwrap()
            .len()
            >= 3
    );
}

#[tokio::test]
async fn site_proposals_apply_only_to_the_reviewed_settings_version() {
    let (pool, r) = setup("sqlite::memory:").await;
    request(&r,"POST","/api/admin/initialize",bytes(&json!({"siteTitle":"Example","author":"Owner","email":"owner@example.org","description":"Initial"})),200).await;
    let mut manifest = document(sample!("tools.json"));
    manifest["id"] = json!("example.description");
    manifest["permissions"] = json!(["ui.admin", "site.manage"]);
    let reply = r#"{"message":"Review","proposal":{"kind":"description","description":"Updated"}}"#;
    let module = wat::parse_str(format!(
        r#"(module (memory (export "memory") 2)
        (data (i32.const 65536) "{}")
        (func (export "handle") (param i32 i32) (result i64) i64.const {}))"#,
        reply.replace('"', r"\22"),
        (65536u64 << 32) + reply.len() as u64
    ))
    .unwrap();
    manifest["integrity"]["worker.wasm"] = json!(manifest::checksum(&module));
    let zip = crate::package::archive(std::collections::BTreeMap::from([
        ("manifest.json".into(), bytes(&manifest)),
        ("worker.wasm".into(), module),
    ]))
    .unwrap();
    let id = install(&r, zip).await;
    enable(&r, &id).await;
    let run = async |approval: Value| {
        // Model the end of the cooldown without weakening the runtime limit.
        let mut tx = store::lock(&pool).await.unwrap();
        let mut p = store::get(&mut tx, &id).await.unwrap();
        p.runtime.next = 0;
        store::save(&mut tx, &p).await.unwrap();
        tx.commit().await.unwrap();
        document(
            request(
                &r,
                "POST",
                "/api/admin/plugins/example.description/action",
                bytes(&json!({"page":"tool","input":"","approval":approval})),
                200,
            )
            .await,
        )
    };
    let first = run(Value::Null).await;
    assert_eq!(first["currentDescription"], "Initial");
    let settings = get(&r, "/api/admin/settings").await;
    request(
        &r,
        "PUT",
        "/api/admin/settings",
        bytes(&json!({"siteDescription":"Concurrent","editVersion":settings["editVersion"]})),
        200,
    )
    .await;
    let second = run(first["approval"].clone()).await;
    assert_ne!(first["approval"], second["approval"]);
    assert_eq!(second["currentDescription"], "Concurrent");
    assert_eq!(
        get(&r, "/api/admin/settings").await["siteDescription"],
        "Concurrent"
    );
    let applied = run(second["approval"].clone()).await;
    assert!(applied.get("proposal").is_none());
    assert_eq!(
        get(&r, "/api/admin/settings").await["siteDescription"],
        "Updated"
    );
    let p = store::get(&mut pool.acquire().await.unwrap(), &id)
        .await
        .unwrap();
    assert_eq!(p.history[0]["event"], "admin.apply");
    assert_eq!(p.history[0]["ok"], true);
}
