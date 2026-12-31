use super::*;
use crate::public::segment;

const LIBRARY: &str = "/api/admin/media/library";
const JPEG: &[u8] = b"\xff\xd8\xff\xe0\x00\x10JFIF\x00";

fn change(path: &str, old: &str, name: &str) -> Value {
    json!({"path":path,"previousName":old,"name":name})
}

async fn rename(app: &Router, items: Vec<Value>, status: u16) {
    let result = api(app, "PUT", LIBRARY, json!({"items":items}), status).await;
    if status == 200 {
        assert_eq!(result["ok"], true);
        let expected: Vec<_> = items
            .iter()
            .map(|item| {
                let path = field(item, "path");
                let name = field(item, "name");
                let directory = path.rsplit_once('/').unwrap().0;
                json!({"path":path,"url":format!("{directory}/{name}"),"name":name})
            })
            .collect();
        assert_eq!(result["items"], json!(expected));
    }
}

#[tokio::test]
async fn pasting_an_alias_after_rename_protects_the_actual_file_until_unpublished() {
    let pool = db::open("sqlite::memory:").await.unwrap();
    let media = MediaStore::temporary();
    package::import(&pool, &media, fixture(), false, true)
        .await
        .unwrap();
    let app = service_with_media(pool.clone(), media.clone());
    let old = upload(&app, "first.JPEG").await;
    let new = format!("{}/next.JPEG", old.rsplit_once('/').unwrap().0);
    let one = api(
        &app,
        "POST",
        "/api/admin/articles",
        json!({"title":"One","slug":"one","content":format!("![]({old})"),"draft":false}),
        200,
    )
    .await;
    rename(&app, vec![change(&old, "first.JPEG", "next.JPEG")], 200).await;
    let two = api(
        &app,
        "POST",
        "/api/admin/articles",
        json!({"title":"Two","slug":"two","content":format!("![]({old}?k=1)"),"draft":false}),
        200,
    )
    .await;
    assert_eq!(two["content"], format!("![]({new}?k=1)"));
    put_current(
        &app,
        &format!("/api/admin/articles/{}", field(&one, "id")),
        json!({"draft":true,"content":"removed"}),
        200,
    )
    .await;
    package::reindex(&pool).await.unwrap();
    redirect(&app, &old, &new).await;
    assert_eq!(call(&app, "GET", &new, false, vec![], 200).await, JPEG);
    api(
        &app,
        "DELETE",
        &format!("{LIBRARY}?path={new}"),
        Value::Null,
        409,
    )
    .await;
    let exported =
        package::unpack(&call(&app, "GET", "/api/admin/export", true, vec![], 200).await).unwrap();
    assert_eq!(exported[&format!("public{new}")], JPEG);
    let uri = format!("/api/admin/articles/{}", field(&two, "id"));
    put_current(&app, &uri, json!({"draft":true}), 200).await;
    call(&app, "GET", &old, false, vec![], 404).await;
    call(&app, "GET", &new, false, vec![], 404).await;
    api(
        &app,
        "DELETE",
        &format!("{LIBRARY}?path={new}"),
        Value::Null,
        409,
    )
    .await;
}

async fn redirect(app: &Router, original: &str, target: &str) {
    let request = Request::get(original).body(Body::empty()).unwrap();
    let response = app.clone().oneshot(request).await.unwrap();
    assert_eq!(response.status(), 307);
    assert_eq!(response.headers()["location"], target);
}

async fn upload(app: &Router, file: &str) -> String {
    let url = format!("/api/admin/uploads?name={file}");
    let raw = call(app, "POST", &url, true, JPEG.to_vec(), 200).await;
    let response: Value = serde_json::from_slice(&raw).unwrap();
    field(&response, "url").to_owned()
}

// Runs in the SQLite and MySQL workspace tests with an initialized site.
pub(super) async fn rename_in_workspace(app: &Router, pool: &sqlx::AnyPool, media: &MediaStore) {
    let first = upload(app, "first.JPEG").await;
    let second = upload(app, "second.JPEG").await;
    let path = format!("public{first}");
    let key = media
        .key(&mut pool.acquire().await.unwrap(), &path)
        .await
        .unwrap()
        .unwrap();
    let a = change(&first, "first.JPEG", "合影.JPEG");
    let b = change(&second, "second.JPEG", "second.JPEG");
    let body = serde_json::to_vec(&json!({"items":[a]})).unwrap();
    call(app, "PUT", LIBRARY, false, body, 401).await;
    rename(app, vec![], 400).await;
    rename(app, vec![a.clone(), a.clone()], 400).await;
    for name in [
        "cover.jpg",
        "cover.jpeg",
        "cover.png",
        "cover",
        "../file.JPEG",
        "folder\\file.JPEG",
        "NUL.JPEG",
        ".JPEG",
        "a\u{202e}b.JPEG",
        "bad\nname.JPEG",
    ] {
        rename(app, vec![change(&first, "first.JPEG", name)], 400).await;
    }
    // Stale names and duplicate destinations must both roll back the whole batch.
    rename(
        app,
        vec![a.clone(), change(&second, "old.JPEG", "new.JPEG")],
        409,
    )
    .await;
    rename(
        app,
        vec![a.clone(), change(&second, "second.JPEG", "合影.JPEG")],
        409,
    )
    .await;
    // The second file retains its original label, but still gets a new URL.
    rename(app, vec![a.clone(), b], 200).await;
    rename(app, vec![a], 409).await;
    let group = "/uploads/合影.JPEG";
    let group_url = format!("/uploads/{}", segment("合影.JPEG"));
    let other = "/uploads/second.JPEG";
    let list = api(app, "GET", LIBRARY, Value::Null, 200).await;
    let entries = list.as_array().unwrap();
    assert_eq!(entries.len(), 2);
    for url in [group, other] {
        assert!(
            entries
                .iter()
                .any(|v| v["url"] == url && v["public"] == false)
        );
    }
    for url in [&first, &group_url] {
        call(app, "GET", url, false, vec![], 404).await;
    }
    rename(app, vec![change(group, "合影.JPEG", "second.JPEG")], 409).await;
    let updated = change(group, "合影.JPEG", "封面 #1%.JPEG");
    let other_change = change(other, "second.JPEG", "third.JPEG");

    let article = json!({"title":"封面","slug":"cover","content":format!("![图片]({group_url}?v=1#preview)"),
        "imageUrl":group_url,"draft":false});
    let saved = api(app, "POST", "/api/admin/articles", article, 200).await;
    let id = format!("/api/admin/articles/{}", field(&saved, "id"));
    let before = api(app, "GET", &id, Value::Null, 200).await;
    redirect(app, &first, &group_url).await;
    assert_eq!(call(app, "GET", &group_url, false, vec![], 200).await, JPEG);
    rename(app, vec![updated], 200).await;
    // Old links remain reserved and point directly to the latest public URL.
    rename(app, vec![change(other, "second.JPEG", "合影.JPEG")], 409).await;
    let remove = format!("{LIBRARY}?path={other}&expectedName=");
    api(
        app,
        "DELETE",
        &format!("{remove}stale.JPEG"),
        Value::Null,
        409,
    )
    .await;
    api(
        app,
        "DELETE",
        &format!("{remove}second.JPEG"),
        Value::Null,
        200,
    )
    .await;
    let cover = "/uploads/封面 #1%.JPEG";
    let cover_url = format!("/uploads/{}", segment("封面 #1%.JPEG"));
    rename(
        app,
        vec![change(cover, "封面 #1%.JPEG", "next.JPEG"), other_change],
        409,
    )
    .await;
    let list = api(app, "GET", LIBRARY, Value::Null, 200).await;
    assert_eq!(list.as_array().unwrap().len(), 1);
    assert_eq!(list[0]["name"], "封面 #1%.JPEG");
    assert_eq!(list[0]["url"], cover);
    assert_eq!(list[0]["public"], true);
    let after = api(app, "GET", &id, Value::Null, 200).await;
    assert_eq!(
        after["content"],
        format!("![图片]({cover_url}?v=1#preview)")
    );
    assert_eq!(after["imageUrl"], cover_url);
    assert_ne!(after["editVersion"], before["editVersion"]);
    api(
        app,
        "PUT",
        &id,
        json!({"content":"stale","editVersion":before["editVersion"]}),
        412,
    )
    .await;
    assert_eq!(
        media
            .key(
                &mut pool.acquire().await.unwrap(),
                &format!("public{cover}")
            )
            .await
            .unwrap()
            .unwrap(),
        key
    );
    for original in [&first, &group_url] {
        redirect(app, original, &cover_url).await;
    }
    assert_eq!(call(app, "GET", &cover_url, false, vec![], 200).await, JPEG);
    let remove = format!(
        "{LIBRARY}?path={cover_url}&expectedName={}",
        segment("封面 #1%.JPEG")
    );
    api(app, "DELETE", &remove, Value::Null, 409).await;
    api(app, "DELETE", &versioned(&id, &after), Value::Null, 200).await;
    for url in [&first, &group_url, &cover_url] {
        call(app, "GET", url, false, vec![], 404).await;
    }
    api(app, "DELETE", &remove, Value::Null, 200).await;
    assert!(!media.test_directory().join(key).exists());
}

#[tokio::test]
async fn imported_media_rename_rewrites_config_pages_and_export() {
    let pool = db::open("sqlite::memory:").await.unwrap();
    let media = MediaStore::temporary();
    let mut files = fixture();
    let url = "/media/photo.png";
    let mut settings = document(&files, SETTINGS).unwrap();
    settings["branding"] = json!({"logoUrl":url});
    settings["theme"] = json!({"seasons":{"spring":{"heroImageUrl":url}}});
    let mut friends = document(&files, FRIENDS).unwrap();
    friends["links"] = json!([{"id":"art","name":"Art","description":"art","avatar":url,"url":"https://art.example"}]);
    files.insert(SETTINGS.into(), yaml(&settings).unwrap());
    files.insert(FRIENDS.into(), yaml(&friends).unwrap());
    files.insert(ABOUT.into(), b"![avatar](/media/photo.png)".to_vec());
    package::import(&pool, &media, files, false, true)
        .await
        .unwrap();
    let app = service_with_media(pool, media);
    let page = json!({"title":"Art","slug":"art","content":"[pic](/media/photo.png)","imageUrl":url,"draft":false});
    api(&app, "POST", "/api/admin/pages", page, 200).await;
    let site = api(&app, "GET", "/api/admin/settings", Value::Null, 200).await;
    let new_url = "/media/spring.png";
    rename(&app, vec![change(url, "photo.png", "spring.png")], 200).await;
    redirect(&app, url, new_url).await;
    let reader = api(&app, "GET", "/api/public/pages/art", Value::Null, 200).await;
    assert_eq!(reader["imageUrl"], new_url);
    assert_eq!(reader["content"], "[pic](/media/spring.png)");
    let settings = api(&app, "GET", "/api/admin/settings", Value::Null, 200).await;
    assert_ne!(settings["editVersion"], site["editVersion"]);
    assert_eq!(settings["branding"]["logoUrl"], new_url);
    assert_eq!(
        settings["theme"]["seasons"]["spring"]["heroImageUrl"],
        new_url
    );
    api(&app, "PUT", "/api/admin/settings", site, 412).await;
    api(&app, "POST", "/api/admin/reindex", Value::Null, 200).await;
    assert_eq!(
        call(&app, "GET", new_url, false, vec![], 200).await,
        b"image"
    );
    let exported =
        package::unpack(&call(&app, "GET", "/api/admin/export", true, vec![], 200).await).unwrap();
    assert_eq!(exported["public/media/spring.png"], b"image");
    assert!(!exported.contains_key("public/media/photo.png"));
    assert_eq!(exported[ABOUT], b"![avatar](/media/spring.png)");
    assert_eq!(
        document(&exported, SETTINGS).unwrap()["header"]["heroImageUrl"],
        new_url
    );
    assert_eq!(
        document(&exported, FRIENDS).unwrap()["links"][0]["avatar"],
        new_url
    );
    assert_eq!(
        document(&exported, DOC).unwrap()["pages"][0]["imageUrl"],
        new_url
    );
}

#[tokio::test]
async fn rename_rebases_a_matching_draft_and_can_reclaim_its_own_url() {
    let pool = db::open("sqlite::memory:").await.unwrap();
    let store = MediaStore::temporary();
    let mut files = fixture();
    let mut settings = document(&files, SETTINGS).unwrap();
    settings["seo"]["siteUrl"] = json!("https://Blog.Example:443/专栏%20(1)/");
    files.insert(SETTINGS.into(), yaml(&settings).unwrap());
    files.insert(
        "content/posts/latest.md".into(),
        b"![photo](/media/photo.png) [site](https://blog.example/%E4%B8%93%E6%A0%8F%20%281%29/media/photo.png)".to_vec(),
    );
    package::import(&pool, &store, files.clone(), false, true)
        .await
        .unwrap();
    let app = service_with_media(pool.clone(), store.clone());
    let article = "/api/admin/articles/02";
    let revision = "/api/admin/drafts/article/02";
    let before = api(&app, "GET", article, Value::Null, 200).await;
    let draft =
        json!({"editVersion":before["editVersion"],"content":"![new](/media/photo.png?x=1#hero)"});
    api(&app, "PUT", revision, draft, 200).await;
    rename(
        &app,
        vec![change("/media/photo.png", "photo.png", "art.png")],
        200,
    )
    .await;
    let after = api(&app, "GET", article, Value::Null, 200).await;
    assert_eq!(after["revision"]["outdated"], false);
    assert_eq!(
        after["revision"]["changes"]["content"],
        "![new](/media/art.png?x=1#hero)"
    );
    assert_eq!(
        after["content"],
        "![photo](/media/art.png) [site](/media/art.png)"
    );
    redirect(&app, "/media/photo.png?q=1", "/media/art.png?q=1").await;
    // Import must not replace a redirect with an unrelated file.
    let result = package::import(&pool, &store, files, true, false).await;
    assert!(matches!(
        result,
        Err(Error(axum::http::StatusCode::CONFLICT, _))
    ));
    rename(
        &app,
        vec![change("/media/art.png", "art.png", "photo.png")],
        200,
    )
    .await;
    redirect(&app, "/media/art.png", "/media/photo.png").await;
    assert_eq!(
        call(&app, "GET", "/media/photo.png", false, vec![], 200).await,
        b"image"
    );
    let restored = api(&app, "GET", article, Value::Null, 200).await;
    assert_eq!(restored["revision"]["outdated"], false);
    assert_eq!(
        restored["revision"]["changes"]["content"],
        "![new](/media/photo.png?x=1#hero)"
    );
}

#[tokio::test]
async fn legacy_revision_cover_is_private_and_follows_rename_until_discarded() {
    let pool = db::open("sqlite::memory:").await.unwrap();
    let media = MediaStore::temporary();
    package::import(&pool, &media, fixture(), false, true)
        .await
        .unwrap();
    let app = service_with_media(pool, media);
    let old = upload(&app, "cover.jpg").await;
    let article = api(&app, "GET", "/api/admin/articles/01", Value::Null, 200).await;
    let url = "/api/admin/drafts/article/01";
    let patch = json!({
        "editVersion": article["editVersion"],
        "coverImage": format!("{old}?v=2"),
        "content": "private revision"
    });
    let saved = api(&app, "PUT", url, patch, 200).await;
    api(
        &app,
        "DELETE",
        &format!("{LIBRARY}?path={old}"),
        Value::Null,
        409,
    )
    .await;
    rename(&app, vec![change(&old, "cover.jpg", "next.jpg")], 200).await;
    let revised = api(&app, "GET", url, Value::Null, 200).await;
    assert_ne!(saved["editVersion"], revised["editVersion"]);
    assert_eq!(revised["changes"]["coverImage"], "/uploads/next.jpg?v=2");
    assert_eq!(revised["outdated"], false);
    call(&app, "GET", "/uploads/next.jpg", false, vec![], 404).await;
    let remove = format!("{LIBRARY}?path=/uploads/next.jpg");
    api(&app, "DELETE", &remove, Value::Null, 409).await;
    api(&app, "DELETE", &versioned(url, &revised), Value::Null, 200).await;
    api(&app, "DELETE", &remove, Value::Null, 200).await;
}

#[tokio::test]
async fn batch_rename_follows_drafts_and_scheduled_posts_without_publishing_them() {
    let pool = db::open("sqlite::memory:").await.unwrap();
    let media = MediaStore::temporary();
    package::import(&pool, &media, fixture(), false, true)
        .await
        .unwrap();
    let app = service_with_media(pool, media);
    let live = api(&app, "GET", "/api/admin/articles/01", Value::Null, 200).await;
    let pending = upload(&app, "pending.jpg").await;
    let patch = json!({"editVersion":live["editVersion"],"imageUrl":pending,"content":format!("![pending]({pending})")});
    let rev = "/api/admin/drafts/article/01";
    let before = api(&app, "PUT", rev, patch, 200).await;
    rename(
        &app,
        vec![
            change("/media/hidden.png", "hidden.png", "draft.png"),
            change("/media/later.png", "later.png", "future.png"),
            change(&pending, "pending.jpg", "revision.jpg"),
        ],
        200,
    )
    .await;
    let after = api(&app, "GET", rev, Value::Null, 200).await;
    assert_ne!(after["editVersion"], before["editVersion"]);
    assert_eq!(after["changes"]["imageUrl"], "/uploads/revision.jpg");
    assert_eq!(
        after["changes"]["content"],
        "![pending](/uploads/revision.jpg)"
    );
    assert_eq!(after["outdated"], false);
    assert_eq!(
        api(&app, "GET", "/api/admin/articles/03", Value::Null, 200).await["content"],
        "secret ![](/media/draft.png)"
    );
    assert_eq!(
        api(&app, "GET", "/api/admin/articles/04", Value::Null, 200).await["content"],
        "future <img src='/media/future.png'>"
    );
    let exported =
        package::unpack(&call(&app, "GET", "/api/admin/export", true, vec![], 200).await).unwrap();
    for private in [
        "/media/hidden.png",
        "/media/later.png",
        &pending,
        "/media/draft.png",
        "/media/future.png",
        "/uploads/revision.jpg",
    ] {
        call(&app, "GET", private, false, vec![], 404).await;
        assert!(!exported.contains_key(&format!("public{private}")));
    }
    for protected in [
        "/media/draft.png",
        "/media/future.png",
        "/uploads/revision.jpg",
    ] {
        api(
            &app,
            "DELETE",
            &format!("{LIBRARY}?path={protected}"),
            Value::Null,
            409,
        )
        .await;
    }
}
