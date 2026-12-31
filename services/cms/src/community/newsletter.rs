//! Reader opt-in, outbound email and delivery state are private CMS data.
use super::{mail::Mail, *};
use axum::{Json, extract::State, http::HeaderMap};
use chrono::Utc;
use sqlx::Row;
use std::time::Duration;
use uuid::Uuid;

fn token() -> String {
    Uuid::new_v4().simple().to_string()
}
fn now() -> i64 {
    Utc::now().timestamp_millis()
}
pub(super) async fn settings(c: &mut AnyConnection) -> Result<Value> {
    let bytes: Option<Vec<u8>> =
        sqlx::query_scalar("SELECT payload FROM cms_options WHERE opt_key='newsletter'")
            .fetch_optional(c)
            .await?;
    match bytes {
        Some(b) => Ok(serde_json::from_slice(&b)?),
        None => Ok(json!({"enabled":false,"revision":"0","since":0})),
    }
}
pub async fn admin(State(s): State<App>) -> Result<Json<Value>> {
    let mut c = s.pool.acquire().await?;
    let mut data = settings(&mut c).await?;
    let count: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM qs_subscriptions WHERE confirmed_ms>0")
            .fetch_one(&mut *c)
            .await?;
    data["configured"] = json!(Mail::load(&mut c).await?.is_some());
    data["confirmed"] = json!(count);
    Ok(Json(data))
}
pub async fn toggle(State(s): State<App>, Json(input): Json<Value>) -> Result<Json<Value>> {
    let enabled = input["enabled"]
        .as_bool()
        .ok_or_else(|| Error::bad("请选择订阅开关"))?;
    let mut tx = s.pool.begin().await?;
    lock(&mut tx).await?;
    if enabled && Mail::load(&mut tx).await?.is_none() {
        return Err(Error::bad("请先在首选项中配置发件服务"));
    }
    let old = settings(&mut tx).await?;
    if old["revision"] != input["revision"] {
        return Err(Error::conflict("邮件设置已变更，请刷新后操作"));
    }
    if old["enabled"] == enabled {
        tx.rollback().await?;
        return admin(State(s)).await;
    }
    let payload = json!({"enabled":enabled,"revision":token(),"since":if enabled {now()} else {old["since"].as_i64().unwrap_or(0)}});
    sqlx::query("REPLACE INTO cms_options(opt_key,payload) VALUES('newsletter',?)")
        .bind(serde_json::to_vec(&payload)?)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    admin(State(s)).await
}

async fn reader(c: &mut AnyConnection, h: &HeaderMap) -> Result<String> {
    let m = accounts::identity(c, h)
        .await?
        .filter(|v| v["role"] == "reader")
        .ok_or_else(accounts::unauthorized)?;
    Ok(field(&m, "id").to_string())
}
const CONFIRM_MS: i64 = 86_400_000;

pub async fn status(State(s): State<App>, headers: HeaderMap) -> Result<Json<Value>> {
    let mut c = s.pool.acquire().await?;
    let id = reader(&mut c, &headers).await?;
    let stamp: Option<(i64, i64)> =
        sqlx::query_as("SELECT confirmed_ms,created_ms FROM qs_subscriptions WHERE member_id=?")
            .bind(id)
            .fetch_optional(&mut *c)
            .await?;
    let expired =
        stamp.is_some_and(|(confirmed, created)| confirmed == 0 && created <= now() - CONFIRM_MS);
    Ok(Json(
        json!({"enabled":settings(&mut c).await?["enabled"]==true && Mail::load(&mut c).await?.is_some(),
        "active":stamp.is_some_and(|(v,_)|v>0),"pending":!expired && matches!(stamp,Some((0,_))),"expired":expired}),
    ))
}
async fn remove(c: &mut AnyConnection, key: &str) -> Result<()> {
    sqlx::query("DELETE FROM qs_subscriptions WHERE cancellation=?")
        .bind(key)
        .execute(&mut *c)
        .await?;
    sqlx::query("DELETE FROM qs_deliveries WHERE subscription_id=?")
        .bind(key)
        .execute(c)
        .await?;
    Ok(())
}
// Keep a short-lived, non-reversible throttle independent of cancellations.
async fn reserve_confirmation(
    c: &mut AnyConnection,
    id: &str,
    email: &str,
    time: i64,
) -> Result<()> {
    let seconds = time / 1000;
    sqlx::query("DELETE FROM qs_used_checks WHERE expires<=?")
        .bind(seconds)
        .execute(&mut *c)
        .await?;
    sqlx::query("DELETE FROM qs_subscriptions WHERE confirmed_ms=0 AND created_ms<=?")
        .bind(time - CONFIRM_MS)
        .execute(&mut *c)
        .await?;
    for key in [
        format!("newsletter:member:{id}"),
        format!("newsletter:address:{email}"),
    ] {
        let fingerprint = hash(&key);
        let sent: i64 =
            sqlx::query_scalar("SELECT COUNT(*) FROM qs_used_checks WHERE fingerprint=?")
                .bind(&fingerprint)
                .fetch_one(&mut *c)
                .await?;
        if sent > 0 {
            return Err(Error::bad("刚刚发送过确认邮件，请在 5 分钟后重试"));
        }
        sqlx::query("INSERT INTO qs_used_checks(fingerprint,expires) VALUES(?,?)")
            .bind(fingerprint)
            .bind(seconds + 300)
            .execute(&mut *c)
            .await?;
    }
    Ok(())
}
pub async fn unsubscribe(State(s): State<App>, Json(input): Json<Value>) -> Result<Json<Value>> {
    let key = field(&input, "token");
    if key.len() != 32 || !key.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(Error::bad("退订链接无效"));
    }
    let mut tx = s.pool.begin().await?;
    remove(&mut tx, key).await?;
    tx.commit().await?;
    Ok(Json(json!({"ok":true})))
}
fn address(s: &Value) -> Result<&str> {
    let url = field(&s["seo"], "siteUrl").trim_end_matches('/');
    if url.is_empty() {
        return Err(Error::bad("请先设置站点公开地址"));
    }
    Ok(url)
}
pub async fn change(
    State(s): State<App>,
    headers: HeaderMap,
    Json(input): Json<Value>,
) -> Result<Json<Value>> {
    let mut tx = s.pool.begin().await?;
    lock(&mut tx).await?;
    let id = reader(&mut tx, &headers).await?;
    let time = now();
    let action = field(&input, "action");
    let sub: Option<String> =
        sqlx::query_scalar("SELECT cancellation FROM qs_subscriptions WHERE member_id=?")
            .bind(&id)
            .fetch_optional(&mut *tx)
            .await?;
    if action == "cancel" {
        if let Some(key) = sub {
            remove(&mut tx, &key).await?;
        }
    } else {
        let mail = Mail::load(&mut tx)
            .await?
            .ok_or_else(|| Error::bad("邮件服务暂未配置"))?;
        if settings(&mut tx).await?["enabled"] != true {
            return Err(Error::bad("站主已暂停邮件订阅"));
        }
        if action == "confirm" {
            let n=sqlx::query("UPDATE qs_subscriptions SET confirmed_ms=?, challenge='' WHERE member_id=? AND challenge=? AND confirmed_ms=0 AND created_ms>?")
                .bind(time).bind(&id).bind(hash(field(&input,"token"))).bind(time-CONFIRM_MS).execute(&mut *tx).await?.rows_affected();
            if n != 1 {
                return Err(Error::bad("确认链接无效或已过期，请重新申请"));
            }
        } else if action == "subscribe" {
            let email = field(&input, "email").trim().to_lowercase();
            if email.len() > 254 || !crate::site::valid_email(&email) {
                return Err(Error::bad("请填写有效邮箱"));
            }
            reserve_confirmation(&mut tx, &id, &email, time).await?;
            let recent:i64=sqlx::query_scalar("SELECT COUNT(*) FROM qs_subscriptions WHERE (member_id=? OR email=?) AND confirmed_ms>0")
                .bind(&id).bind(&email).fetch_one(&mut *tx).await?;
            if recent > 0 {
                return Err(Error::bad("已订阅或刚刚发送过确认邮件，请稍后再试"));
            }
            if let Some(key) = sub {
                remove(&mut tx, &key).await?;
            }
            sqlx::query("DELETE FROM qs_subscriptions WHERE email=? AND confirmed_ms=0")
                .bind(&email)
                .execute(&mut *tx)
                .await?;
            let site = s.settings(&mut tx).await?;
            let root = address(&site)?;
            let code = token();
            sqlx::query("INSERT INTO qs_subscriptions(member_id,email,challenge,created_ms,confirmed_ms,cancellation) VALUES(?,?,?,?,0,?)")
                .bind(&id).bind(&email).bind(hash(&code)).bind(time).bind(token()).execute(&mut *tx).await?;
            tx.commit().await?;
            let message = format!(
                "请使用申请时的读者账号打开此链接确认订阅，链接 24 小时内有效。\n{root}/account#confirm={code}\n如未申请，请忽略本邮件。"
            );
            if mail
                .send(&email, "确认文章更新订阅", &message, &code)
                .await
                .is_err()
            {
                sqlx::query("DELETE FROM qs_subscriptions WHERE member_id=? AND challenge=? AND confirmed_ms=0")
                    .bind(&id).bind(hash(&code)).execute(&s.pool).await?;
                return Err(Error::bad("确认邮件发送失败，请在 5 分钟后重试或联系站主"));
            }
            return status(State(s), headers).await;
        } else {
            return Err(Error::bad("请选择订阅操作"));
        }
    }
    tx.commit().await?;
    status(State(s), headers).await
}

// Lease one recipient/article pair. A crash or transient transport failure
// releases the pair after five minutes. Never hold the SQL lock over the network.
async fn deliver(s: &App) -> Result<bool> {
    if settings(&mut *s.pool.acquire().await?).await?["enabled"] != true {
        return Ok(false);
    }
    let mut tx = s.pool.begin().await?;
    lock(&mut tx).await?;
    let prefs = settings(&mut tx).await?;
    if prefs["enabled"] != true {
        return Ok(false);
    }
    let time = now();
    let row = sqlx::query(
        "SELECT s.email,s.cancellation,COALESCE(l.delivery_key,a.item_key),a.card FROM qs_subscriptions s
      JOIN qs_members m ON s.member_id=m.member_id AND m.state='active'
      JOIN cms_articles a ON a.is_draft=0 AND a.pub_ms>s.confirmed_ms AND a.pub_ms>? AND a.pub_ms<=?
      LEFT JOIN qs_article_lifetimes l ON l.item_key=a.item_key
      LEFT JOIN qs_deliveries d ON d.subscription_id=s.cancellation AND d.item_key=COALESCE(l.delivery_key,a.item_key)
      WHERE s.confirmed_ms>0 AND (d.next_ms IS NULL OR d.next_ms<=?)
      ORDER BY COALESCE(d.next_ms,0),a.pub_ms,s.member_id LIMIT 1",
    )
    .bind(prefs["since"].as_i64().unwrap_or(time))
    .bind(time)
    .bind(time)
    .fetch_optional(&mut *tx)
    .await?;
    let Some(row) = row else {
        tx.rollback().await?;
        return Ok(false);
    };
    // Read the active sender per lease. Configuration changes don't restart
    // the worker, reset the subscription cutoff or invalidate pending jobs.
    let Some(mail) = Mail::load(&mut tx).await? else {
        return Ok(false);
    };
    let recipient: String = row.try_get(0)?;
    let subscription: String = row.try_get(1)?;
    let key: String = row.try_get(2)?;
    let article: Value = serde_json::from_slice(&row.try_get::<Vec<u8>, _>(3)?)?;
    let config = s.settings(&mut tx).await?;
    let root = address(&config)?;
    sqlx::query("REPLACE INTO qs_deliveries(subscription_id,item_key,next_ms) VALUES(?,?,?)")
        .bind(&subscription)
        .bind(&key)
        .bind(time + 300000)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    let slug = crate::public::segment(field(&article, "slug"));
    let title = field(&article, "title").replace(['\n', '\r'], " ");
    let text = format!(
        "{title}\n{root}/posts/{slug}\n\n取消订阅\n{root}/account#unsubscribe={subscription}"
    );
    if mail
        .send(
            &recipient,
            &format!("新文章 · {title}"),
            &text,
            &format!("{subscription}-{key}"),
        )
        .await
        .is_err()
    {
        // Keep this lease for retry. Other recipients can still be served now.
        eprintln!("本次通知未能送达，稍后重试");
        return Ok(true);
    }
    sqlx::query(
        "UPDATE qs_deliveries SET next_ms=? WHERE subscription_id=? AND item_key=? AND next_ms=?",
    )
    .bind(i64::MAX)
    .bind(subscription)
    .bind(key)
    .bind(time + 300000)
    .execute(&s.pool)
    .await?;
    Ok(true)
}
pub fn start(s: App) {
    tokio::spawn(async move {
        let mut timer = tokio::time::interval(Duration::from_secs(60));
        timer.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        loop {
            timer.tick().await;
            for _ in 0..60 {
                match deliver(&s).await {
                    Ok(true) => {}
                    Ok(false) => break,
                    Err(_) => {
                        eprintln!("文章订阅投递失败，将自动重试");
                        break;
                    }
                }
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{app::Service, cache::Cache, db, media::MediaStore};
    use axum::{Router, routing::post};
    use std::sync::Arc;

    #[tokio::test]
    async fn only_new_published_articles_are_mailed_once() {
        let pool = db::open("sqlite::memory:").await.unwrap();
        let app = Arc::new(Service {
            pool: pool.clone(),
            media: MediaStore::temporary(),
            cache: Cache::new(false, None, 1024).unwrap(),
            token: None,
            origins: vec![],
            base_url: None,
        });
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let _ = mail::save(
            State(app.clone()),
            Json(json!({
                "provider":"baota", "revision":"0",
                "endpoint":format!("http://{}", listener.local_addr().unwrap()),
                "from":"sender@example.org","password":"local"
            })),
        )
        .await
        .unwrap();
        let (sent, mut inbox) = tokio::sync::mpsc::channel(2);
        let receiver =
            Router::new().route(
                "/mail_sys/send_mail_http.json",
                post(
                    move |axum::Form(data): axum::Form<
                        std::collections::HashMap<String, String>,
                    >| async move {
                        if data["mail_to"] == "bad@example.org" {
                            return Json(json!({"status":false}));
                        }
                        sent.send(data).await.unwrap();
                        Json(json!({"status":true}))
                    },
                ),
            );
        let task = tokio::spawn(async move { axum::serve(listener, receiver).await.unwrap() });
        assert!(!deliver(&app).await.unwrap());
        let mut c = pool.acquire().await.unwrap();
        let time = now();
        let email = "reader@example.org";
        reserve_confirmation(&mut c, "r", email, time)
            .await
            .unwrap();
        assert!(
            reserve_confirmation(&mut c, "r", "other@example.org", time + 1)
                .await
                .is_err()
        );
        assert!(
            reserve_confirmation(&mut c, "other", email, time + 1)
                .await
                .is_err()
        );
        reserve_confirmation(&mut c, "r", email, time + 301000)
            .await
            .unwrap();
        sqlx::query("INSERT INTO cms_options(opt_key,payload) VALUES('newsletter',?)")
            .bind(serde_json::to_vec(&json!({"since":1,"enabled":true})).unwrap())
            .execute(&mut *c)
            .await
            .unwrap();
        sqlx::query("INSERT INTO qs_members VALUES('r','test','reader','active','',0,0,?)")
            .bind(Vec::<u8>::new())
            .execute(&mut *c)
            .await
            .unwrap();
        sqlx::query("INSERT INTO qs_subscriptions VALUES('r',?,'',1,50,'cancel')")
            .bind(email)
            .execute(&mut *c)
            .await
            .unwrap();
        sqlx::query("INSERT INTO qs_members VALUES('a','a','reader','active','',0,0,?)")
            .bind(Vec::<u8>::new())
            .execute(&mut *c)
            .await
            .unwrap();
        sqlx::query("INSERT INTO qs_subscriptions VALUES('a','bad@example.org','',1,50,'bad')")
            .execute(&mut *c)
            .await
            .unwrap();
        crate::db::save(
            &mut c,
            crate::site::SETTINGS,
            b"seo: {siteUrl: 'https://blog.example'}",
        )
        .await
        .unwrap();
        for (key, stamp, draft) in [
            ("old", 10, 0),
            ("draft", 70, 1),
            ("scheduled", time + 999999, 0),
            ("published", 90, 0),
        ] {
            sqlx::query("INSERT INTO cms_articles(item_key,meta,card,pub_ms,pos,is_draft,is_pinned,is_featured,category_key,tag_keys,search_doc) VALUES(?,?,?,?,0,?,0,0,'',?,?)")
                .bind(hash(key)).bind(Vec::<u8>::new()).bind(serde_json::to_vec(&json!({"title":key,"slug":key})).unwrap()).bind(stamp).bind(draft as i64).bind(Vec::<u8>::new()).bind(Vec::<u8>::new()).execute(&mut *c).await.unwrap();
        }
        drop(c);
        // The first recipient rejects the message. Continue to the next address.
        assert!(deliver(&app).await.unwrap());
        assert!(deliver(&app).await.unwrap());
        let data = inbox.try_recv().unwrap();
        assert_eq!(data["mail_to"], email);
        assert!(data["content"].contains("/posts/published"));
        assert!(data["content"].contains("#unsubscribe=cancel"));
        assert!(!deliver(&app).await.unwrap());
        // Rebuilding content and ordinary withdrawal preserve identity. Only
        // an actual deletion rotates the delivery identity on reuse.
        let mut tx = pool.begin().await.unwrap();
        super::super::forget(&mut tx, "article", "published")
            .await
            .unwrap();
        sqlx::query("UPDATE cms_articles SET card=? WHERE item_key=?")
            .bind(serde_json::to_vec(&json!({"title":"Replacement","slug":"replacement"})).unwrap())
            .bind(hash("published"))
            .execute(&mut *tx)
            .await
            .unwrap();
        tx.commit().await.unwrap();
        assert!(deliver(&app).await.unwrap());
        assert!(deliver(&app).await.unwrap());
        assert!(inbox.try_recv().unwrap()["content"].contains("/posts/replacement"));
        assert!(!deliver(&app).await.unwrap());
        remove(&mut pool.acquire().await.unwrap(), "cancel")
            .await
            .unwrap();
        assert!(!deliver(&app).await.unwrap());
        task.abort();
    }
}
