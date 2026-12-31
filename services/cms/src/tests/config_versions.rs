use super::*;

const SITE: &str = "/api/admin/settings";
const LINKS: &str = "/api/admin/friends";
const TAX: &str = "/api/admin/taxonomy";
const BIO: &str = "/api/admin/about";

#[tokio::test]
async fn stale_admin_forms_do_not_overwrite_another_editor() {
    let pool = db::open("sqlite::memory:").await.unwrap();
    let app = service(pool.clone());
    let other = service(pool.clone());
    let response = api(&app, "POST", "/api/admin/initialize", json!({
        "siteTitle":"新站","author":"作者","email":"hello@example.org","siteUrl":"https://example.org"
    }), 200).await;
    let site = api(&other, "GET", SITE, Value::Null, 200).await;
    assert_eq!(response["editVersion"], site["editVersion"]);
    let links = api(&app, "GET", LINKS, Value::Null, 200).await;
    let about = api(&app, "GET", BIO, Value::Null, 200).await;
    let tax = api(&app, "GET", TAX, Value::Null, 200).await;
    for (uri, patch) in [
        (SITE, json!({"siteTitle":"no version"})),
        (LINKS, json!({"links":[]})),
        (BIO, json!({"content":"no version"})),
        (TAX, json!({"kind":"category","categories":[]})),
    ] {
        api(&app, "PUT", uri, patch, 412).await;
    }
    let first = api(
        &app,
        "PUT",
        SITE,
        json!({"siteTitle":"A","editVersion":site["editVersion"]}),
        200,
    )
    .await;
    let stale = json!({"siteTitle":"新站","siteDescription":"B","editVersion":site["editVersion"]});
    api(&other, "PUT", SITE, stale.clone(), 412).await;
    assert_eq!(
        api(&app, "GET", SITE, Value::Null, 200).await["siteTitle"],
        "A"
    );
    // Undo must not resurrect an earlier version.
    api(
        &app,
        "PUT",
        SITE,
        json!({"siteTitle":"新站","editVersion":first["editVersion"]}),
        200,
    )
    .await;
    api(&other, "PUT", SITE, stale, 412).await;
    // Unrelated changes should not invalidate other open forms.
    let friend = json!({"id":"one","name":"One","url":"https://example.org","avatar":"/one.png","description":"one"});
    api(
        &other,
        "PUT",
        LINKS,
        json!({"links":[friend],"editVersion":links["editVersion"]}),
        200,
    )
    .await;
    api(
        &app,
        "PUT",
        LINKS,
        json!({"links":[],"editVersion":links["editVersion"]}),
        412,
    )
    .await;
    assert_eq!(
        api(&app, "GET", LINKS, Value::Null, 200).await["links"][0]["name"],
        "One"
    );
    let version = &about["editVersion"];
    let edited = api(
        &app,
        "PUT",
        BIO,
        json!({"content":"私用测试","editVersion":version}),
        200,
    )
    .await;
    api(
        &other,
        "PUT",
        BIO,
        json!({"content":"", "editVersion":version}),
        412,
    )
    .await;
    api(
        &app,
        "PUT",
        BIO,
        json!({"content":"","editVersion":edited["editVersion"]}),
        200,
    )
    .await;
    api(
        &other,
        "PUT",
        BIO,
        json!({"content":"old", "editVersion":version}),
        412,
    )
    .await;
    let add = json!({"kind":"category","categories":[{"id":"tech","name":"技术","color":"red"}],"editVersion":tax["editVersion"]});
    let saved = api(&app, "PUT", TAX, add.clone(), 200).await;
    assert_eq!(saved["totals"]["definitions"][0]["id"], "tech");
    api(&other, "PUT", TAX, add, 412).await;
    assert_eq!(
        saved["settings"]["editVersion"],
        api(&app, "GET", SITE, Value::Null, 200).await["editVersion"]
    );
    for name in ["settings", "friends", "about", "taxonomy"] {
        let public = api(
            &app,
            "GET",
            &format!("/api/public/{name}"),
            Value::Null,
            200,
        )
        .await;
        assert!(public.get("editVersion").is_none());
    }
    for path in [SETTINGS, FRIENDS] {
        let source = db::config(&mut pool.acquire().await.unwrap(), path)
            .await
            .unwrap();
        assert!(source.get("editVersion").is_none());
    }
}

#[tokio::test]
async fn taxonomy_edits_refresh_links_and_detect_changed_membership() {
    let pool = db::open("sqlite::memory:").await.unwrap();
    let store = MediaStore::temporary();
    let app = service_with_media(pool.clone(), store.clone());
    package::import(&pool, &store, fixture(), false, true)
        .await
        .unwrap();
    let patch = json!({
        "navigation":[{"id":"parent","label":"分类","items":[{"id":"child","label":"技术","href":"/category/tech?ref=1"}]}],
        "footer":{"linkSections":[{"id":"tech","title":"技术","links":[
            {"id":"link","label":"技术","href":"/category/tech"},
            {"id":"tag","label":"语言","href":"/tags/Rust"}
        ]}]}
    });
    let prior = put_current(&app, SITE, patch, 200).await;
    let renamed = put_current(&app,TAX,json!({"kind":"category","from":"tech","to":"dev","categories":[{"id":"dev","name":"开发","color":"blue"}]}),200).await;
    assert_eq!(renamed["changed"], 1);
    let site = &renamed["settings"];
    assert_eq!(
        site["navigation"][0]["items"][0]["href"],
        "/category/dev?ref=1"
    );
    assert_eq!(
        site["footer"]["linkSections"][0]["links"][0]["href"],
        "/category/dev"
    );
    assert_eq!(
        api(&app, "GET", "/api/admin/articles/01", Value::Null, 200).await["categoryId"],
        "dev"
    );
    api(&app, "PUT", SITE, prior, 412).await;
    let stale = json!({"kind":"tag","from":"Rust","to":"Rustaceans","editVersion":renamed["totals"]["editVersion"]});
    api(
        &app,
        "POST",
        "/api/admin/articles",
        json!({"title":"new","content":"Hello","slug":"new","tags":["Rust"],"draft":false}),
        200,
    )
    .await;
    api(&app, "PUT", TAX, stale, 412).await;
    let edited = put_current(
        &app,
        TAX,
        json!({"kind":"tag","from":"Rust","to":"Rustaceans"}),
        200,
    )
    .await;
    assert_eq!(edited["changed"], 3);
    assert_eq!(
        edited["settings"]["footer"]["linkSections"][0]["links"][1]["href"],
        "/tags/Rustaceans"
    );
    assert_eq!(
        edited["totals"],
        api(&app, "GET", TAX, Value::Null, 200).await
    );
}
