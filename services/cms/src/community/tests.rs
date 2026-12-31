use super::*;
use crate::{
    app::{Service, digest, router},
    cache::Cache,
    db, package,
    site::{DOC, FRIENDS, Files, SETTINGS},
};
use axum::{
    body::{Body, to_bytes},
    http::Request,
};
use std::sync::Arc;
use tower::ServiceExt;

const OPERATOR: &str = "test-setup";
const SET: &str = "/api/admin/community/settings";
const ME: &str = "/api/community/me";
const SIGNUP: &str = "/api/community/register";
const INSTALL: &str = "/api/community/install";
const LOGIN: &str = "/api/community/login";
const LIKE: &str = "/api/community/like";
const COMMENT: &str = "/api/community/comment";
const VIEW: &str = "/api/community/view";
const THREAD: &str = "/api/community/thread?kind=article&id=37&visitorId=visitor-00000001";
const STATS: &str = "/api/admin/community/stats";

struct Client<'a>(&'a Router, &'a str);
impl Client<'_> {
    async fn call(&self, method: &str, path: &str, data: Value, status: u16) -> Value {
        let mut request = Request::builder()
            .method(method)
            .uri(path)
            .header("content-type", "application/json");
        if !self.1.is_empty() {
            request = request.header("authorization", format!("Bearer {}", self.1));
        }
        let response = self
            .0
            .clone()
            .oneshot(request.body(Body::from(data.to_string())).unwrap())
            .await
            .unwrap();
        let code = response.status().as_u16();
        if code == 200 || path.starts_with("/api/community/") {
            assert_eq!(response.headers()["cache-control"], "no-store");
        }
        let bytes = to_bytes(response.into_body(), 1024 * 1024).await.unwrap();
        assert_eq!(
            code,
            status,
            "{method} {path} {}",
            String::from_utf8_lossy(&bytes)
        );
        serde_json::from_slice(&bytes).unwrap()
    }
    async fn get(&self, path: &str) -> Value {
        self.call("GET", path, Value::Null, 200).await
    }
    async fn post(&self, path: &str, data: Value, status: u16) -> Value {
        self.call("POST", path, data, status).await
    }
    async fn put(&self, path: &str, mut data: Value) -> Value {
        if (path == SET || path.starts_with("/api/admin/community/rules?"))
            && data.get("editVersion").is_none()
        {
            data["editVersion"] = self.get(path).await["editVersion"].clone();
        }
        self.call("PUT", path, data, 200).await
    }
    async fn moderate(&self, item: &Value, status: &str) {
        self.put(
            &format!("/api/admin/community/comments/{}", field(item, "id")),
            json!({"status":status,"expectedStatus":item["status"]}),
        )
        .await;
    }
}

async fn site(url: &str) -> (Router, AnyPool) {
    let pool = db::open(url).await.unwrap();
    init(&pool).await.unwrap(); // Repeated startup must be idempotent.
    let files = Files::from([
        (
            SETTINGS.into(),
            b"siteTitle: demo\nsiteDescription: test\nseo: {siteUrl: 'https://blog.example'}\n"
                .to_vec(),
        ),
        (DOC.into(), b"articles: []\n".to_vec()),
        (FRIENDS.into(), b"links: []\n".to_vec()),
    ]);
    let media = crate::media::MediaStore::temporary();
    package::import(&pool, &media, files, false, true)
        .await
        .unwrap();
    let app = router(Arc::new(Service {
        pool: pool.clone(),
        media,
        cache: Cache::new(false, None, 1024).unwrap(),
        token: Some(digest(OPERATOR)),
        origins: vec![],
        base_url: None,
    }));
    Client(&app,OPERATOR).post("/api/admin/articles",json!({"id":"37","title":"文章甲","draft":false,"content":"正文","interaction":{"likes":"on"}}),200).await;
    (app, pool)
}

fn account(username: &str) -> Value {
    json!({"username":username,"password":"fake-test-phrase","displayName":"读者 🧡"})
}
fn guest_comment() -> Value {
    json!({"kind":"article","id":"37","body":"测试留言","nickname":"一位访客"})
}
fn vote() -> Value {
    json!({"kind":"article","id":"37","visitorId":"visitor-00000001","liked":true})
}

#[tokio::test]
async fn legacy_community_settings_keep_overrides_and_inherit_missing_scenes() {
    let (app, pool) = site("sqlite::memory:").await;
    let owner = Client(&app, OPERATOR);
    let reader = Client(&app, "");
    let legacy = json!({
        "comments":false, "friendRequests":false,
        "captcha":{"provider":"cap", "checks":{"login":"off"},
            "cap":{"endpoint":"https://cap.example", "siteKey":"key", "secret":"private-key"}}
    });
    let original = serde_json::to_vec(&legacy).unwrap();
    sqlx::query("UPDATE qs_community SET config=? WHERE singleton=1")
        .bind(&original)
        .execute(&pool)
        .await
        .unwrap();
    let settings = owner.get(SET).await;
    assert_eq!(settings["registration"], "closed");
    assert_eq!(settings["comments"], false);
    assert_eq!(settings["captcha"]["cap"]["hasSecret"], true);
    assert_eq!(settings["captcha"]["geetest"]["hasSecret"], false);
    assert!(!settings.to_string().contains("private-key"));
    let me = reader.get(ME).await;
    assert_eq!(me["friendRequests"], false);
    assert_eq!(me["captcha"]["login"]["provider"], "off");
    assert_eq!(me["captcha"]["friendRequest"]["provider"], "cap");
    assert!(!me.to_string().contains("private-key"));
    let stored: Vec<u8> = sqlx::query_scalar("SELECT config FROM qs_community WHERE singleton=1")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(stored, original);
    let updated = owner.put(SET, json!({"registration":"invite"})).await;
    assert_eq!(updated["captcha"]["cap"]["hasSecret"], true);
    assert_eq!(updated["comments"], false);
    assert_eq!(updated["friendRequests"], false);
}

#[tokio::test]
async fn home_activity_follows_moderation_visibility_and_overrides() {
    let (app, pool) = site("sqlite::memory:").await;
    let reader = Client(&app, "");
    let admin = Client(&app, OPERATOR);
    let feed = "/api/community/activity";
    assert_eq!(reader.get(feed).await["popular"], json!([]));
    reader.post(VIEW, vote(), 200).await;
    reader.post(LIKE, vote(), 200).await;
    let pending = reader.post(COMMENT, guest_comment(), 200).await;
    let summary = reader.get(feed).await;
    assert_eq!(summary["popular"][0]["likes"], 1);
    assert_eq!(summary["popular"][0]["views"], 1);
    assert_eq!(summary["recent"], json!([]));
    admin.moderate(&pending, "approved").await;
    let approved = reader.get(feed).await;
    assert_eq!(approved["recent"][0]["body"], "测试留言");
    assert_eq!(approved["popular"][0]["comments"], 1);
    assert!(!approved.to_string().contains("visitor"));
    sqlx::query("UPDATE cms_articles SET is_draft=1")
        .execute(&pool)
        .await
        .unwrap();
    assert_eq!(reader.get(feed).await, json!({"popular":[],"recent":[]}));
    sqlx::query("UPDATE cms_articles SET is_draft=0,pub_ms=9223372036854775807")
        .execute(&pool)
        .await
        .unwrap();
    assert_eq!(reader.get(feed).await, json!({"popular":[],"recent":[]}));
    sqlx::query("UPDATE cms_articles SET pub_ms=0")
        .execute(&pool)
        .await
        .unwrap();
    admin
        .put(
            "/api/admin/community/rules?kind=article&id=37",
            json!({"comments":"off","likes":"off","stats":"off"}),
        )
        .await;
    assert_eq!(reader.get(feed).await, json!({"popular":[],"recent":[]}));
}

#[tokio::test]
async fn friend_requests_are_private_until_reviewed_and_preserve_edits() {
    const APPLY: &str = "/api/community/friend-requests";
    const QUEUE: &str = "/api/admin/community/friend-requests";
    const FRIENDS_ADMIN: &str = "/api/admin/friends";
    let (app, _pool) = site("sqlite::memory:").await;
    let guest = Client(&app, "");
    let owner = Client(&app, OPERATOR);
    owner.post(INSTALL, account("owner"), 200).await;
    owner.put(SET, json!({"registration":"open"})).await;
    let auth = guest.post(SIGNUP, account("applicant"), 200).await;
    let member = Client(&app, field(&auth, "token"));
    let req = json!({"name":"博客","url":"https://blog.example.org/","description":"站点说明",
        "avatar":"https://blog.example.org/me.png","status":"approved","private":"not shared"});
    guest.post(APPLY, req.clone(), 401).await;
    member.call("GET", QUEUE, Value::Null, 401).await;
    let mut invalid = req.clone();
    invalid["avatar"] = json!("/files/private.pdf");
    member.post(APPLY, invalid, 400).await;
    owner.put(SET, json!({"friendRequests":false})).await;
    member.post(APPLY, req.clone(), 403).await;
    owner.put(SET,json!({"friendRequests":true,"captcha":{"cap":{"siteKey":"test","secret":"example","endpoint":"https://cap.example"},"checks":{"friendRequest":"cap"}}})).await;
    assert_eq!(
        member.get(ME).await["captcha"]["friendRequest"]["provider"],
        "cap"
    );
    member.post(APPLY, req.clone(), 403).await;
    owner
        .put(SET, json!({"captcha":{"checks":{"friendRequest":"off"}}}))
        .await;
    member.post(APPLY, req.clone(), 200).await;
    member.post(APPLY, req.clone(), 409).await;
    assert_eq!(member.get(APPLY).await["status"], "pending");
    assert_eq!(owner.get(FRIENDS_ADMIN).await["links"], json!([]));
    let first = owner.get(QUEUE).await;
    let decision = format!("{QUEUE}/{}", field(&first["items"][0], "id"));
    member
        .call("PUT", &decision, json!({"status":"approved"}), 401)
        .await;
    owner.put(&decision, json!({"status":"rejected"})).await;
    assert_eq!(member.get(APPLY).await["status"], "rejected");
    assert_eq!(owner.get(FRIENDS_ADMIN).await["links"], json!([]));
    member.post(APPLY, req.clone(), 200).await;
    let queue = owner.get(QUEUE).await;
    assert_eq!(queue["total"], 1);
    assert_eq!(queue["items"][0]["username"], "applicant");
    let decision = format!("{QUEUE}/{}", field(&queue["items"][0], "id"));
    let admin = owner.get(FRIENDS_ADMIN).await;
    let updated = owner
        .put(
            FRIENDS_ADMIN,
            json!({"description":"changed","editVersion":admin["editVersion"]}),
        )
        .await;
    let decision_data = json!({"status":"approved","links":[]});
    let result = owner.put(&decision, decision_data.clone()).await;
    assert_eq!(result["friends"]["description"], "changed");
    assert_eq!(result["friends"]["links"][0]["name"], "博客");
    assert!(result["friends"]["links"][0].get("private").is_none());
    assert_ne!(updated["editVersion"], result["friends"]["editVersion"]);
    owner
        .call(
            "PUT",
            FRIENDS_ADMIN,
            json!({"links":[],"editVersion":updated["editVersion"]}),
            412,
        )
        .await;
    owner.call("PUT", &decision, decision_data, 409).await;
    member.post(APPLY, req, 409).await;
    assert_eq!(member.get(APPLY).await["status"], "approved");
    assert_eq!(owner.get(QUEUE).await["total"], 0);
}

#[tokio::test]
async fn friend_auto_review_requires_explicit_exact_domains_and_a_homepage() {
    const APPLY: &str = "/api/community/friend-requests";
    const QUEUE: &str = "/api/admin/community/friend-requests";
    let (app, _pool) = site("sqlite::memory:").await;
    let owner = Client(&app, OPERATOR);
    let guest = Client(&app, "");
    owner.post(INSTALL, account("owner"), 200).await;
    let settings = owner.get(SET).await;
    assert_eq!(settings["friendAutoApprove"], false);
    for invalid in [
        json!([]),
        json!(["*.example.org"]),
        json!(["https://trusted.example.org"]),
        json!(["127.0.0.1"]),
    ] {
        owner
            .call(
                "PUT",
                SET,
                json!({"editVersion":settings["editVersion"],
            "friendAutoApprove":true,"friendTrustedDomains":invalid}),
                400,
            )
            .await;
    }
    let config = owner
        .put(
            SET,
            json!({"registration":"open","friendAutoApprove":true,
        "friendTrustedDomains":["Trusted.Example.org", "img.example.org","trusted.example.org"]}),
        )
        .await;
    assert_eq!(
        config["friendTrustedDomains"],
        json!(["trusted.example.org", "img.example.org"])
    );
    assert!(guest.get(ME).await.get("friendTrustedDomains").is_none());
    let session = guest.post(SIGNUP, account("autotest"), 200).await;
    let reader = Client(&app, field(&session, "token"));
    let mut request = json!({"name":"Test","url":"https://trusted.example.org/",
        "avatar":"https://img.example.org/logo.png","description":"Friend site"});
    guest.post(APPLY, request.clone(), 401).await;
    for url in [
        "https://child.trusted.example.org/",
        "https://trusted.example.org.invalid/",
        "https://trusted.example.org/redirect",
        "https://trusted.example.org/?redirect=foo",
    ] {
        request["url"] = json!(url);
        assert_eq!(
            reader.post(APPLY, request.clone(), 200).await["status"],
            "pending"
        );
        let pending = owner.get(QUEUE).await;
        owner
            .put(
                &format!("{QUEUE}/{}", field(&pending["items"][0], "id")),
                json!({"status":"rejected"}),
            )
            .await;
    }
    request["url"] = json!("https://trusted.example.org/");
    request["avatar"] = json!("https://external.example.org/icon.png");
    assert_eq!(
        reader.post(APPLY, request.clone(), 200).await["status"],
        "pending"
    );
    let pending = owner.get(QUEUE).await;
    owner
        .put(
            &format!("{QUEUE}/{}", field(&pending["items"][0], "id")),
            json!({"status":"rejected"}),
        )
        .await;
    request["avatar"] = json!("https://img.example.org/icon.png");
    assert_eq!(
        reader.post(APPLY, request.clone(), 200).await["status"],
        "approved"
    );
    assert_eq!(reader.get(APPLY).await["status"], "approved");
    assert_eq!(owner.get(QUEUE).await["total"], 0);
    assert_eq!(
        owner.get("/api/admin/friends").await["links"][0]["name"],
        "Test"
    );
    reader.post(APPLY, request, 409).await;
}

async fn exercise(url: &str) {
    let (app, pool) = site(url).await;
    let guest = Client(&app, "");
    let setup = Client(&app, OPERATOR);
    assert_eq!(guest.get(ME).await["installed"], false);
    assert_eq!(setup.get(SET).await["registration"], "closed");
    guest.post(SIGNUP, account("anyone"), 403).await;
    guest.post(INSTALL, account("owner"), 401).await;
    let mut credentials = account("Owner");
    credentials["setupToken"] = json!(OPERATOR);
    for invalid in ["测".repeat(7), "a".repeat(129)] {
        credentials["password"] = json!(invalid);
        guest.post(INSTALL, credentials.clone(), 400).await;
    }
    let owner_password = "示例密码1234";
    credentials["password"] = json!(owner_password);
    let installed = guest.post(INSTALL, credentials, 200).await;
    assert_eq!(installed["user"]["role"], "owner");
    assert_eq!(guest.get(ME).await["installed"], true);
    setup.post(INSTALL, account("another"), 409).await;
    let first = Client(&app, field(&installed, "token"));
    first.post("/api/community/logout", json!({}), 200).await;
    first.call("GET", ME, Value::Null, 401).await;
    let mut login = account("owner");
    login["password"] = json!(owner_password);
    guest.post(LOGIN, login.clone(), 401).await;
    login["role"] = json!("owner");
    let owner_auth = guest.post(LOGIN, login, 200).await;
    let owner = Client(&app, field(&owner_auth, "token"));
    assert_eq!(owner.get("/api/admin/me").await["role"], "owner");
    owner.put(SET, json!({"registration":"approval"})).await;
    let request = guest.post(SIGNUP, account("reader"), 200).await;
    assert_eq!(request["pending"], true);
    assert!(request.get("token").is_none());
    owner.put(SET, json!({"registration":"open"})).await;
    guest.post(LOGIN, account("reader"), 403).await;
    let pending = owner.get("/api/admin/community/users?status=pending").await;
    assert_eq!(pending["total"], 1);
    let user_path = format!(
        "/api/admin/community/users/{}",
        field(&pending["items"][0], "id")
    );
    owner
        .put(
            &user_path,
            json!({"status":"active","expectedStatus":"pending"}),
        )
        .await;
    owner
        .call(
            "PUT",
            &user_path,
            json!({"status":"rejected","expectedStatus":"pending"}),
            412,
        )
        .await;
    let mut another = account("another");
    another["role"] = json!("owner");
    let public = guest.post(SIGNUP, another, 200).await;
    assert_eq!(public["user"]["role"], "reader");
    let second = Client(&app, field(&public, "token"));
    owner.put(SET, json!({"registration":"invite"})).await;
    let code = owner
        .post("/api/admin/community/invites", json!({}), 200)
        .await;
    guest.post(SIGNUP, account("uninvited"), 403).await;
    for (name, expected) in [("invited", 200), ("reused", 403)] {
        let mut person = account(name);
        person["inviteCode"] = code["code"].clone();
        guest.post(SIGNUP, person, expected).await;
    }
    owner.put(SET, json!({"registration":"closed"})).await;
    let auth = guest.post(LOGIN, account("Reader"), 200).await;
    let reader = Client(&app, field(&auth, "token"));
    assert_eq!(reader.get(ME).await["user"]["role"], "reader");
    for path in [SET, "/api/admin/articles", "/api/admin/community/comments"] {
        reader.call("GET", path, Value::Null, 401).await;
    }
    let article = owner.get("/api/admin/articles/37").await;
    assert_eq!(article["interaction"]["likes"], "on");
    let first = reader.post(COMMENT, guest_comment(), 200).await;
    let next = reader.post(COMMENT, guest_comment(), 200).await;
    assert_eq!(first["status"], "pending");
    assert_eq!(next["status"], "pending");
    assert_eq!(guest.get(THREAD).await["commentCount"], 0);
    let queue = owner
        .get("/api/admin/community/comments?status=pending&pageSize=1&page=2")
        .await;
    assert_eq!(queue["total"], 2);
    assert_eq!(queue["items"][0]["title"], "文章甲");
    assert_eq!(queue["items"][0]["author"], "读者 🧡");
    owner.moderate(&first, "rejected").await;
    assert_eq!(
        reader.post(COMMENT, guest_comment(), 200).await["status"],
        "pending"
    );
    owner.moderate(&next, "approved").await;
    owner
        .call(
            "PUT",
            &format!("/api/admin/community/comments/{}", field(&next, "id")),
            json!({"status":"rejected","expectedStatus":"pending"}),
            412,
        )
        .await;
    let mut reply = guest_comment();
    reply["parentId"] = first["id"].clone();
    reader.post(COMMENT, reply.clone(), 400).await;
    reply["parentId"] = next["id"].clone();
    let third = reader.post(COMMENT, reply, 200).await;
    assert_eq!(third["status"], "approved");
    assert_eq!(guest.get(THREAD).await["commentCount"], 2);
    owner.put(SET, json!({"review":"all"})).await;
    assert_eq!(
        reader.post(COMMENT, guest_comment(), 200).await["status"],
        "pending"
    );
    owner.put(SET, json!({"review":"none"})).await;
    assert_eq!(
        guest.post(COMMENT, guest_comment(), 200).await["status"],
        "pending"
    );
    let automatic = second.post(COMMENT, guest_comment(), 200).await;
    assert_eq!(automatic["status"], "approved");
    owner.put(SET, json!({"review":"first"})).await;
    assert_eq!(
        second.post(COMMENT, guest_comment(), 200).await["status"],
        "pending"
    );
    owner.moderate(&automatic, "deleted").await;

    assert_eq!(guest.post(LIKE, vote(), 200).await["likes"], 1);
    assert_eq!(guest.post(LIKE, vote(), 200).await["likes"], 1);
    assert_eq!(guest.get(THREAD).await["liked"], true);
    assert_eq!(reader.post(LIKE, vote(), 200).await["likes"], 2);
    let mut unvote = vote();
    unvote["liked"] = json!(false);
    assert_eq!(reader.post(LIKE, unvote, 200).await["likes"], 1);
    for expected in 1..=2 {
        assert_eq!(guest.post(VIEW, vote(), 200).await["views"], expected);
    }
    reader.post(VIEW, vote(), 200).await;
    let stats = owner.get(STATS).await;
    assert_eq!(stats["items"][0]["title"], "文章甲");
    assert_eq!(stats["views"], 3);
    assert_eq!(stats["visitors"], 2);
    assert_eq!(stats["comments"], 2);
    assert_eq!(stats["likes"], 1);

    let page=owner.post("/api/admin/pages",json!({"title":"独立页","content":"页面内容","draft":false,"interaction":{"access":"guest","stats":"off"}}),200).await;
    let page_id = field(&page, "id");
    let page_path = format!("/api/admin/pages/{page_id}");
    let page_thread = format!("/api/community/thread?kind=page&id={page_id}");
    assert_eq!(
        owner.get(&page_path).await["interaction"]["access"],
        "guest"
    );
    owner.put(SET, json!({"access":"member"})).await;
    guest.post(LIKE, vote(), 401).await;
    guest.post(COMMENT, guest_comment(), 401).await;
    assert_eq!(guest.get(THREAD).await["requireLogin"], true);
    assert_eq!(guest.get(&page_thread).await["requireLogin"], false);
    let mut page_vote = vote();
    page_vote["kind"] = json!("page");
    page_vote["id"] = json!(page_id);
    guest.post(VIEW, page_vote, 403).await;
    for (kind, id) in [("article", "37"), ("page", page_id)] {
        let path = format!("/api/admin/community/rules?kind={kind}&id={id}");
        let stale = owner.get(&path).await;
        let mut form = vote();
        form["kind"] = json!(kind);
        form["id"] = json!(id);
        form["nickname"] = json!("昵称");
        form["body"] = json!("权限检验");
        for (likes, comments) in [("on", "off"), ("off", "on"), ("off", "off"), ("on", "on")] {
            owner
                .put(
                    &path,
                    json!({"access":"guest","likes":likes,"comments":comments}),
                )
                .await;
            guest
                .post(LIKE, form.clone(), if likes == "on" { 200 } else { 403 })
                .await;
            guest
                .post(
                    COMMENT,
                    form.clone(),
                    if comments == "on" { 200 } else { 403 },
                )
                .await;
        }
        owner
            .call(
                "PUT",
                &path,
                json!({"access":"guest","editVersion":stale["editVersion"]}),
                412,
            )
            .await;
        owner
            .call("PUT", &path, json!({"access":"guest"}), 412)
            .await;
        owner.put(&path, json!({"access":"inherit"})).await;
        guest.post(LIKE, form.clone(), 401).await;
        guest.post(COMMENT, form.clone(), 401).await;
        reader.post(LIKE, form, 200).await;
    }
    owner
        .call(
            "PUT",
            "/api/admin/community/rules?kind=article&id=late",
            json!({"likes":"off"}),
            404,
        )
        .await;
    let page = owner.get(&page_path).await;
    let withdrawn = owner
        .put(
            &page_path,
            json!({"draft":true,"content":"页面内容","editVersion":page["editVersion"]}),
        )
        .await;
    guest.call("GET", &page_thread, Value::Null, 404).await;
    let article = owner.get("/api/admin/articles/37").await;
    let scheduled = owner
        .put(
            "/api/admin/articles/37",
            json!({"publishedAt":"2999-01-01T00:00:00Z","editVersion":article["editVersion"]}),
        )
        .await;
    guest.call("GET", THREAD, Value::Null, 404).await;
    reader.post(COMMENT, guest_comment(), 404).await;
    owner
        .put(
            &user_path,
            json!({"status":"disabled","expectedStatus":"active"}),
        )
        .await;
    reader.call("GET", ME, Value::Null, 401).await;
    owner
        .put(
            &user_path,
            json!({"status":"active","expectedStatus":"disabled"}),
        )
        .await;
    reader.call("GET", ME, Value::Null, 401).await;
    for (path, item) in [
        ("/api/admin/articles/37", scheduled),
        (&page_path[..], withdrawn),
    ] {
        let uri = format!("{path}?editVersion={}", field(&item, "editVersion"));
        owner.call("DELETE", &uri, Value::Null, 200).await;
    }
    assert_eq!(owner.get(STATS).await["items"], json!([]));
    sqlx::query("UPDATE qs_sessions SET expires=1")
        .execute(&pool)
        .await
        .unwrap();
    owner.call("GET", SET, Value::Null, 401).await;
    pool.close().await;
}

#[tokio::test]
async fn community_sqlite() {
    exercise("sqlite::memory:").await;
}

#[tokio::test]
#[ignore = "Requires a new, disposable CMS_TEST_MYSQL_URL database"]
async fn community_mysql() {
    let url = std::env::var("CMS_TEST_MYSQL_URL").unwrap();
    let parsed = url::Url::parse(&url).unwrap();
    assert_eq!(parsed.scheme(), "mysql");
    assert!(parsed.path().starts_with("/quillstack_test_"));
    exercise(&url).await;
}

#[tokio::test]
async fn policy_is_chosen_by_server_and_secrets_stay_private() {
    use axum::{Json, routing::post};
    let routes=Router::new().route("/test/siteverify",post(|Json(data):Json<Value>| async move {
        Json(json!({"success":data["secret"]=="only-at-server" && field(&data,"response").starts_with("good-")}))
    }));
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let endpoint = format!("http://{}", listener.local_addr().unwrap());
    let server = tokio::spawn(async move { axum::serve(listener, routes).await.unwrap() });

    let (app, _pool) = site("sqlite::memory:").await;
    let guest = Client(&app, "");
    let operator = Client(&app, OPERATOR);
    operator.post(INSTALL, account("owner"), 200).await;
    operator.put(SET, json!({"registration":"open"})).await;
    let auth = guest.post(SIGNUP, account("reader"), 200).await;
    let reader = Client(&app, field(&auth, "token"));
    let services = json!({
        "registration":"approval",
        "captcha":{
            "provider":"cap",
            "cap":{"siteKey":"test","secret":"only-at-server","endpoint":endpoint,"source":"cdn"},
            "turnstile":{"siteKey":"t","secret":"only-at-server","hostnames":["blog.example"]},
            "geetest":{"siteKey":"g","secret":"only-at-server"},
            "checks":{"owner":"cap","guestComment":"geetest","memberComment":"off"}
        }
    });
    let stale = operator.get(SET).await;
    let settings = operator.put(SET, services).await;
    operator.call("PUT", SET, stale, 412).await;
    operator
        .call("PUT", SET, json!({"comments":false}), 412)
        .await;
    assert_eq!(settings["captcha"]["cap"]["secretSet"], true);
    assert!(!settings.to_string().contains("only-at-server"));
    assert!(!guest.get(ME).await.to_string().contains("secret"));
    assert!(
        !operator
            .get(SET)
            .await
            .to_string()
            .contains("only-at-server")
    );
    operator
        .call(
            "PUT",
            SET,
            json!({"editVersion":settings["editVersion"],"captcha":{"cap":{"clearSecret":true}}}),
            400,
        )
        .await;
    operator
        .call(
            "PUT",
            SET,
            json!({"editVersion":settings["editVersion"],"captcha":{"cap":{"endpoint":"https://different.example"}}}),
            400,
        )
        .await;
    operator
        .put(
            SET,
            json!({"captcha":{"provider":"turnstile","cap":{"secret":""}}}),
        )
        .await;
    let current = guest.get(ME).await;
    for (scene, provider) in [
        ("owner", "cap"),
        ("login", "turnstile"),
        ("signup", "turnstile"),
        ("like", "turnstile"),
        ("guestComment", "geetest"),
        ("memberComment", "off"),
    ] {
        assert_eq!(current["captcha"][scene]["provider"], provider);
    }
    let mut login = account("owner");
    login["role"] = json!("owner");
    guest.post(LOGIN, login.clone(), 403).await;
    guest.post(LOGIN, account("reader"), 403).await;
    guest.post(SIGNUP, account("signup"), 403).await;
    guest.post(LIKE, vote(), 403).await;
    guest.post(COMMENT, guest_comment(), 403).await;
    reader.post(COMMENT, guest_comment(), 200).await;
    operator.put(SET,json!({"captcha":{"provider":"cap","checks":{"guestComment":"inherit","memberComment":"inherit"}}})).await;
    reader.post(COMMENT, guest_comment(), 403).await;
    let mut vote = vote();
    vote["captcha"] = json!("bad-proof");
    guest.post(LIKE, vote.clone(), 403).await;
    vote["captcha"] = json!("good-proof");
    assert_eq!(guest.post(LIKE, vote.clone(), 200).await["likes"], 1);
    guest.post(LIKE, vote.clone(), 403).await;
    login["captcha"] = json!("good-admin");
    assert_eq!(guest.post(LOGIN, login, 200).await["user"]["role"], "owner");
    let mut signup = account("signup");
    signup["captcha"] = json!("good-signup");
    assert_eq!(guest.post(SIGNUP, signup, 200).await["pending"], true);
    let mut comment = guest_comment();
    comment["captcha"] = json!("good-comment");
    assert_eq!(guest.post(COMMENT, comment, 200).await["status"], "pending");
    server.abort();
    let _ = server.await;
    vote["captcha"] = json!("good-unavailable");
    guest.post(LIKE, vote, 503).await;
    assert_eq!(guest.get(THREAD).await["likes"], 1);
    assert_eq!(guest.get(THREAD).await["commentCount"], 0);
}

#[tokio::test]
async fn owner_recovery_sqlite() {
    // Open a second connection just like an operator running the command.
    let dir = tempfile::tempdir_in(".").unwrap();
    let url = format!(
        "sqlite://{}/owner.db?mode=rwc",
        dir.path().file_name().unwrap().to_string_lossy()
    );
    let password = "新的测试口令1234";
    let input = format!("{password}\r\n{password}\r\n");
    let reset = |disable| recovery::reset(&url, input.as_bytes(), disable);
    assert!(reset(false).await.is_err());
    assert!(!dir.path().join("owner.db").exists());
    let (app, pool) = site(&url).await;
    let guest = Client(&app, "");
    let operator = Client(&app, OPERATOR);
    assert!(reset(true).await.is_err());
    assert_eq!(guest.get(ME).await["installed"], false);

    let auth = operator.post(INSTALL, account("owner"), 200).await;
    let owner = Client(&app, field(&auth, "token"));
    let mut login = account("owner");
    login["role"] = json!("owner");
    let auth2 = guest.post(LOGIN, login.clone(), 200).await;
    let other = Client(&app, field(&auth2, "token"));
    owner.put(SET, json!({"registration":"open"})).await;
    let reader_auth = guest.post(SIGNUP, account("reader"), 200).await;
    let reader = Client(&app, field(&reader_auth, "token"));
    let before = owner.get("/api/admin/articles/37").await;
    for invalid in [
        "1234567\n1234567\n",
        "password\notherpass\n",
        "password\n",
        "password\npassword\nextra",
    ] {
        assert!(
            recovery::reset(&url, invalid.as_bytes(), true)
                .await
                .is_err()
        );
    }
    // Reject the final write and check that the previous password and sessions still work.
    sqlx::query(
        "CREATE TRIGGER reject_config BEFORE UPDATE OF config ON qs_community
         BEGIN SELECT RAISE(ABORT, 'test rollback'); END",
    )
    .execute(&pool)
    .await
    .unwrap();
    assert!(reset(true).await.is_err());
    sqlx::query("DROP TRIGGER reject_config")
        .execute(&pool)
        .await
        .unwrap();
    guest.post(LOGIN, login.clone(), 200).await;
    assert_eq!(other.get(ME).await["user"], auth["user"]);
    let cfg = owner.put(SET, json!({"captcha":{
        "provider":"cap", "checks":{"guestComment":"off"},
        "cap":{"endpoint":"https://unavailable.example","siteKey":"demo","secret":"test-only"}
    }})).await;
    reset(false).await.unwrap();
    owner.call("GET", SET, Value::Null, 401).await;
    other.call("GET", ME, Value::Null, 401).await;
    assert_eq!(operator.get(SET).await, cfg);
    assert_eq!(guest.get(ME).await["captcha"]["owner"]["provider"], "cap");
    reset(true).await.unwrap();
    let mut expected = cfg;
    expected["captcha"]["checks"]["owner"] = json!("off");
    let restored = operator.get(SET).await;
    assert_ne!(restored["editVersion"], expected["editVersion"]);
    expected["editVersion"] = restored["editVersion"].clone();
    assert_eq!(restored, expected);
    assert_eq!(reader.get(ME).await["user"], reader_auth["user"]);
    guest.post(LOGIN, login.clone(), 401).await;
    login["password"] = json!(password);
    let recovered = guest.post(LOGIN, login, 200).await;
    assert_eq!(recovered["user"], auth["user"]);
    let active = Client(&app, field(&recovered, "token"));
    assert_eq!(active.get("/api/admin/articles/37").await, before);
    pool.close().await;
}

#[tokio::test]
async fn owner_mail_settings_and_baota_subscription() {
    mail_subscription("sqlite::memory:").await;
}

#[tokio::test]
#[ignore = "Requires a new, disposable CMS_TEST_MYSQL_URL database"]
async fn mysql_mail_subscription() {
    let url = std::env::var("CMS_TEST_MYSQL_URL").unwrap();
    let parsed = url::Url::parse(&url).unwrap();
    assert_eq!(parsed.scheme(), "mysql");
    assert!(parsed.path().starts_with("/quillstack_test_"));
    mail_subscription(&url).await;
}

async fn mail_subscription(url: &str) {
    use axum::{Form, Json};
    use std::collections::HashMap;

    const MAIL: &str = "/api/admin/community/mail";
    const TEST: &str = "/api/admin/community/mail/test";
    const NEWS: &str = "/api/admin/community/newsletter";
    const SECRET: &str = "local+password&only=1";
    const PATH: &str = "/mail_sys/send_mail_http.json";
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let endpoint = format!("http://{}{PATH}", listener.local_addr().unwrap());
    let (sent, mut inbox) = tokio::sync::mpsc::unbounded_channel();
    let routes = Router::new().route(
        PATH,
        post(
            move |Form(form): Form<HashMap<String, String>>| async move {
                let ok = form["mail_to"] != "reject@example.org";
                sent.send(form).unwrap();
                Json(json!({"status":ok, "msg":SECRET}))
            },
        ),
    );
    let server = tokio::spawn(async move { axum::serve(listener, routes).await.unwrap() });
    let (app, pool) = site(url).await;
    let guest = Client(&app, "");
    let owner = Client(&app, OPERATOR);
    owner.post(INSTALL, account("owner"), 200).await;
    owner.put(SET, json!({"registration":"open"})).await;
    let auth = guest.post(SIGNUP, account("reader"), 200).await;
    let reader = Client(&app, field(&auth, "token"));
    let initial = owner.get(MAIL).await;
    let mut form = json!({
        "revision":initial["revision"], "provider":"baota", "from":"sender@example.org",
        "endpoint":endpoint, "password":SECRET
    });
    let mut trial = form.clone();
    trial["to"] = json!("test+mail@example.org");
    guest.call("GET", MAIL, Value::Null, 401).await;
    reader.call("PUT", MAIL, form.clone(), 401).await;
    reader.post(TEST, trial.clone(), 401).await;

    assert_eq!(owner.post(TEST, trial, 200).await, json!({"ok":true}));
    let test = inbox.try_recv().unwrap();
    assert_eq!(test["mail_to"], "test+mail@example.org");
    assert_eq!(test["mail_from"], "sender@example.org");
    assert_eq!(test["password"], SECRET);
    assert_eq!(test["subtype"], "plain");
    assert_eq!(owner.get(MAIL).await, initial);

    let saved = owner.put(MAIL, form.clone()).await;
    assert_eq!(saved["hasPassword"], true);
    assert_eq!(saved["configured"], true);
    assert!(!saved.to_string().contains(SECRET));
    assert_eq!(owner.get(MAIL).await, saved);
    owner.call("PUT", MAIL, form.clone(), 409).await;
    form["password"] = json!("");
    form["revision"] = saved["revision"].clone();
    let mut redirected = form.clone();
    redirected["endpoint"] = json!(endpoint.replace("127.0.0.1", "localhost"));
    owner.call("PUT", MAIL, redirected, 400).await;
    let mut trial = form.clone();
    trial["to"] = json!("reject@example.org");
    let failure = owner.post(TEST, trial, 400).await;
    assert!(!failure.to_string().contains(SECRET));
    assert_eq!(inbox.try_recv().unwrap()["password"], SECRET);
    owner.put(MAIL, form).await;

    let prefs = owner.get(NEWS).await;
    assert_eq!(prefs["configured"], true);
    let enabled = owner
        .put(NEWS, json!({"revision":prefs["revision"],"enabled":true}))
        .await;
    let again = owner
        .put(NEWS, json!({"revision":enabled["revision"],"enabled":true}))
        .await;
    assert_eq!(again["since"], enabled["since"]);
    assert_eq!(again["revision"], enabled["revision"]);
    let pending = reader
        .post(
            "/api/community/newsletter",
            json!({"action":"subscribe","email":"reader@example.org"}),
            200,
        )
        .await;
    assert_eq!(pending["pending"], true);
    let confirmation = inbox.try_recv().unwrap();
    assert_eq!(confirmation["mail_to"], "reader@example.org");
    assert_eq!(confirmation["password"], SECRET);
    assert_eq!(confirmation["subject"], "确认文章更新订阅");
    assert!(confirmation["content"].contains("https://blog.example/account#confirm="));
    assert!(inbox.try_recv().is_err());
    sqlx::query("UPDATE qs_subscriptions SET created_ms=1 WHERE confirmed_ms=0")
        .execute(&pool)
        .await
        .unwrap();
    let expired = reader.get("/api/community/newsletter").await;
    assert_eq!(expired["pending"], false);
    assert_eq!(expired["expired"], true);
    let code = confirmation["content"]
        .split("#confirm=")
        .nth(1)
        .unwrap()
        .split_whitespace()
        .next()
        .unwrap();
    reader
        .post(
            "/api/community/newsletter",
            json!({"action":"confirm","token":code}),
            400,
        )
        .await;
    server.abort();
}

#[tokio::test]
async fn smtp_password_is_bound_to_sender_server_and_encryption() {
    const MAIL: &str = "/api/admin/community/mail";
    let (app, _pool) = site("sqlite::memory:").await;
    let owner = Client(&app, OPERATOR);
    let mut sender = json!({
        "revision":"0","provider":"smtp","from":"blog@example.org","host":"smtp.example.org",
        "port":465,"security":"tls","username":"blog","password":"smtp-test-only"
    });
    let saved = owner.put(MAIL, sender.clone()).await;
    assert_eq!(saved["hasPassword"], true);
    assert!(saved.get("password").is_none());
    sender["revision"] = saved["revision"].clone();
    sender["password"] = json!("");
    for (key, value) in [
        ("host", json!("other.example.org")),
        ("from", json!("another@example.org")),
        ("port", json!(587)),
        ("security", json!("starttls")),
        ("username", json!("different")),
    ] {
        let mut changed = sender.clone();
        changed[key] = value;
        owner.call("PUT", MAIL, changed, 400).await;
    }
    assert_eq!(owner.get(MAIL).await, saved);
    assert_eq!(owner.put(MAIL, sender).await["hasPassword"], true);
}
