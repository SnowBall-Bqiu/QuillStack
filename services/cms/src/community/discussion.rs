use super::*;
use crate::{app::App, db, site::visible};
use axum::{
    Json,
    extract::{Path, Query, State},
    http::HeaderMap,
};
use chrono::Utc;
use serde::Deserialize;
use sqlx::Row;

#[derive(Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct Target {
    kind: String,
    id: String,
    visitor_id: String,
    guest_id: String,
    page: u32,
    page_size: u32,
}

impl Target {
    fn key(&self) -> Result<String> {
        object(&self.kind, &self.id)
    }
    fn from_form(form: &Value) -> Result<Self> {
        serde_json::from_value(form.clone()).map_err(|_| Error::bad("无效的内容标识"))
    }
    async fn ensure(&self, conn: &mut AnyConnection) -> Result<()> {
        let now = Utc::now().timestamp_millis();
        let found = match self.kind.as_str() {
            "article" => {
                let meta = db::find(conn, &self.id).await?;
                field(&meta, "id") == self.id && visible(&meta, now)
            }
            "page" => crate::pages::public_exists(conn, &self.id, now).await?,
            _ => false,
        };
        if !found {
            return Err(Error::missing());
        }
        Ok(())
    }
    fn actor(&self, user: &Option<Value>) -> Option<String> {
        if let Some(person) = user {
            return Some(hash(&format!("user:{}", field(person, "id"))));
        }
        let browser = if self.visitor_id.is_empty() {
            &self.guest_id
        } else {
            &self.visitor_id
        };
        if !(12..=128).contains(&browser.len())
            || !browser
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
        {
            return None;
        }
        Some(hash(&format!("guest:{browser}")))
    }
    async fn remember(&self, conn: &mut AnyConnection) -> Result<()> {
        let key = self.key()?;
        let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM qs_objects WHERE object_id=?")
            .bind(&key)
            .fetch_one(&mut *conn)
            .await?;
        if count == 0 {
            let data = json!({"kind":self.kind,"id":self.id});
            sqlx::query("INSERT INTO qs_objects(object_id,data) VALUES (?,?)")
                .bind(key)
                .bind(serde_json::to_vec(&data)?)
                .execute(conn)
                .await?;
        }
        Ok(())
    }
}

pub(super) struct Policy {
    member: bool,
    pub(super) likes: bool,
    pub(super) comments: bool,
    pub(super) stats: bool,
}
async fn resolve(conn: &mut AnyConnection, target: &Target, cfg: &Value) -> Result<Policy> {
    target.ensure(conn).await?;
    let local = get_rules(conn, &target.kind, &target.id).await?;
    Ok(policy(&local, cfg))
}
pub(super) fn policy(local: &Value, cfg: &Value) -> Policy {
    let toggle = |k: &str| match field(local, k) {
        "on" => true,
        "off" => false,
        _ => cfg[k] == true,
    };
    Policy {
        member: match field(local, "access") {
            "member" => true,
            "guest" => false,
            _ => cfg["access"] == "member",
        },
        likes: toggle("likes"),
        comments: toggle("comments"),
        stats: toggle("stats"),
    }
}
impl Policy {
    fn allow(&self, login: bool, scene: &str) -> Result<()> {
        if !login && self.member {
            return Err(accounts::unauthorized());
        }
        if !(if scene == "like" {
            self.likes
        } else {
            self.comments
        }) {
            return Err(forbidden("这项互动已关闭"));
        }
        Ok(())
    }
}

pub async fn get_override(State(s): State<App>, Query(t): Query<Target>) -> Result<Json<Value>> {
    let mut tx = s.pool.begin().await?;
    Ok(Json(override_response(&mut tx, &t).await?))
}

async fn override_response(conn: &mut AnyConnection, t: &Target) -> Result<Value> {
    let snapshot = crate::workspace::edit_version::load(conn, &t.kind, &t.id).await?;
    let mut rule = get_rules(conn, &t.kind, &t.id).await?;
    rule["editVersion"] = json!(snapshot.version);
    Ok(rule)
}
pub async fn set_override(
    State(s): State<App>,
    Query(t): Query<Target>,
    Json(change): Json<Value>,
) -> Result<Json<Value>> {
    let mut tx = s.pool.begin().await?;
    db::lock(&mut tx).await?;
    let prior = override_response(&mut tx, &t).await?;
    crate::workspace::edit_version::check_form(&change, field(&prior, "editVersion"))?;
    save_rules(&mut tx, &t.kind, &t.id, &change).await?;
    crate::workspace::edit_version::advance(&mut tx, &t.kind, &t.id).await?;
    let rule = override_response(&mut tx, &t).await?;
    tx.commit().await?;
    Ok(Json(rule))
}

async fn views(conn: &mut AnyConnection, key: &str) -> Result<i64> {
    Ok(sqlx::query_scalar(
        "SELECT CAST(COALESCE(SUM(hits),0) AS SIGNED) FROM qs_visits WHERE object_id=?",
    )
    .bind(key)
    .fetch_one(conn)
    .await?)
}
async fn likes(conn: &mut AnyConnection, key: &str) -> Result<i64> {
    Ok(
        sqlx::query_scalar("SELECT COUNT(*) FROM qs_likes WHERE object_id=?")
            .bind(key)
            .fetch_one(conn)
            .await?,
    )
}

pub async fn thread(
    State(s): State<App>,
    headers: HeaderMap,
    Query(t): Query<Target>,
) -> Result<Json<Value>> {
    let mut tx = s.pool.begin().await?;
    let cfg = config::read(&mut tx).await?;
    let user = accounts::identity(&mut tx, &headers).await?;
    let rules = resolve(&mut tx, &t, &cfg).await?;
    let key = t.key()?;
    let mut out = json!({"access":if rules.member{"member"}else{"guest"},"requireLogin":rules.member,
        "likesEnabled":rules.likes,"commentsEnabled":rules.comments,"statsEnabled":rules.stats,
        "likes":0,"liked":false,"comments":[],"commentCount":0,"views":0});
    if rules.likes {
        out["likes"] = json!(likes(&mut tx, &key).await?);
        if let Some(actor) = t.actor(&user) {
            let mine: i64 =
                sqlx::query_scalar("SELECT COUNT(*) FROM qs_likes WHERE object_id=? AND voter=?")
                    .bind(&key)
                    .bind(actor)
                    .fetch_one(&mut *tx)
                    .await?;
            out["liked"] = json!(mine > 0);
        }
    }
    if rules.stats {
        out["views"] = json!(views(&mut tx, &key).await?);
    }
    if rules.comments {
        let (limit, offset) = Filter {
            page: t.page,
            page_size: t.page_size,
            ..Default::default()
        }
        .bounds();
        let rows:Vec<Vec<u8>>=sqlx::query_scalar("SELECT payload FROM qs_comments WHERE object_id=? AND state='approved' ORDER BY stamp DESC,comment_id LIMIT ? OFFSET ?")
            .bind(&key).bind(limit).bind(offset).fetch_all(&mut *tx).await?;
        let mut comments = vec![];
        for row in rows {
            let mut item: Value = serde_json::from_slice(&row)?;
            item["status"] = json!("approved");
            comments.push(item);
        }
        let count: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM qs_comments WHERE object_id=? AND state='approved'",
        )
        .bind(&key)
        .fetch_one(&mut *tx)
        .await?;
        out["comments"] = Value::Array(comments);
        out["commentCount"] = json!(count);
    }
    Ok(Json(out))
}

// Authorize before contacting a provider. Recheck the session, visibility,
// settings and local overrides once the write lock has been acquired.
async fn authorize(
    s: &App,
    headers: &HeaderMap,
    t: &Target,
    form: &Value,
    like: bool,
) -> Result<(Value, Option<Value>, captcha::Checked)> {
    let mut tx = s.pool.begin().await?;
    let cfg = config::read(&mut tx).await?;
    let user = accounts::identity(&mut tx, headers).await?;
    let scene = if like {
        "like"
    } else if user.is_some() {
        "memberComment"
    } else {
        "guestComment"
    };
    resolve(&mut tx, t, &cfg)
        .await?
        .allow(user.is_some(), scene)?;
    tx.commit().await?;
    let check = captcha::verify(&cfg, scene, &form["captcha"]).await?;
    Ok((cfg, user, check))
}

pub async fn like(
    State(s): State<App>,
    headers: HeaderMap,
    Json(form): Json<Value>,
) -> Result<Json<Value>> {
    let t = Target::from_form(&form)?;
    let key = t.key()?;
    let liked = form["liked"]
        .as_bool()
        .ok_or_else(|| Error::bad("需要指定点赞状态"))?;
    let (cfg, user, check) = authorize(&s, &headers, &t, &form, true).await?;
    let voter = t
        .actor(&user)
        .ok_or_else(|| Error::bad("访客点赞需要浏览器标识"))?;
    let mut tx = s.pool.begin().await?;
    lock(&mut tx).await?;
    check.consume(&mut tx).await?;
    let member = accounts::identity(&mut tx, &headers).await?.is_some();
    resolve(&mut tx, &t, &cfg).await?.allow(member, "like")?;
    t.remember(&mut tx).await?;
    sqlx::query("DELETE FROM qs_likes WHERE object_id=? AND voter=?")
        .bind(&key)
        .bind(&voter)
        .execute(&mut *tx)
        .await?;
    if liked {
        sqlx::query("INSERT INTO qs_likes(object_id,voter) VALUES (?,?)")
            .bind(&key)
            .bind(&voter)
            .execute(&mut *tx)
            .await?;
    }
    let total = likes(&mut tx, &key).await?;
    tx.commit().await?;
    Ok(Json(json!({"liked":liked,"likes":total})))
}

pub async fn comment(
    State(s): State<App>,
    headers: HeaderMap,
    Json(form): Json<Value>,
) -> Result<Json<Value>> {
    let t = Target::from_form(&form)?;
    let key = t.key()?;
    let body = field(&form, "body").trim();
    if !(1..=4000).contains(&body.chars().count()) {
        return Err(Error::bad("评论需要 1 到 4000 个字符"));
    }
    let (cfg, user, check) = authorize(&s, &headers, &t, &form, false).await?;
    let author = user
        .as_ref()
        .map(|m| field(m, "displayName"))
        .unwrap_or_else(|| field(&form, "nickname").trim());
    if !(1..=48).contains(&author.chars().count()) || author.chars().any(char::is_control) {
        return Err(Error::bad("请输入 1 到 48 个字符的昵称"));
    }
    let mut tx = s.pool.begin().await?;
    lock(&mut tx).await?;
    check.consume(&mut tx).await?;
    let member = accounts::identity(&mut tx, &headers).await?.is_some();
    resolve(&mut tx, &t, &cfg).await?.allow(member, "comment")?;
    let user_id = user.as_ref().map(|m| field(m, "id")).unwrap_or("");
    let approved = if user_id.is_empty() {
        false
    } else if user.as_ref().is_some_and(|m| m["role"] == "owner") {
        true
    } else {
        match field(&cfg, "review") {
            "none" => true,
            "first" => {
                sqlx::query_scalar::<_, i64>(
                    "SELECT manually_approved FROM qs_members WHERE member_id=?",
                )
                .bind(user_id)
                .fetch_one(&mut *tx)
                .await?
                    > 0
            }
            _ => false,
        }
    };
    let id = uuid::Uuid::new_v4().simple().to_string();
    let now = Utc::now().timestamp_millis();
    let status = if approved { "approved" } else { "pending" };
    let mut data = json!({"id":id,"author":author,"body":body,"createdAt":iso(now),"kind":t.kind,
        "targetId":t.id,"isGuest":!member});
    let parent = field(&form, "parentId");
    if !parent.is_empty() {
        let count:i64=sqlx::query_scalar("SELECT COUNT(*) FROM qs_comments WHERE comment_id=? AND object_id=? AND state='approved'")
            .bind(parent).bind(&key).fetch_one(&mut *tx).await?;
        if count == 0 {
            return Err(Error::bad("无法回复未公开的评论"));
        }
        data["parentId"] = json!(parent);
    }
    t.remember(&mut tx).await?;
    sqlx::query("INSERT INTO qs_comments(comment_id,object_id,member_id,state,stamp,payload) VALUES (?,?,?,?,?,?)")
        .bind(&id).bind(&key).bind(user_id).bind(status).bind(now).bind(serde_json::to_vec(&data)?).execute(&mut *tx).await?;
    tx.commit().await?;
    Ok(Json(json!({"ok":true,"id":id,"status":status})))
}

// Fetch current titles without duplicating editable metadata in the community tables.
async fn with_titles(conn: &mut AnyConnection, items: &mut [Value], id_field: &str) -> Result<()> {
    use std::collections::{HashMap, HashSet};
    for (kind, table) in [("article", "cms_articles"), ("page", "cms_pages")] {
        let ids: HashSet<String> = items
            .iter()
            .filter(|i| i["kind"] == kind)
            .map(|i| hash(field(i, id_field)))
            .collect();
        let keys = ids.into_iter().collect::<Vec<_>>();
        let mut titles = HashMap::new();
        for chunk in keys.chunks(300) {
            let mut q = sqlx::QueryBuilder::<sqlx::Any>::new(format!(
                "SELECT meta FROM {table} WHERE item_key IN ("
            ));
            let mut bind = q.separated(",");
            for key in chunk {
                bind.push_bind(key);
            }
            q.push(")");
            for row in q.build().fetch_all(&mut *conn).await? {
                let meta: Value = serde_json::from_slice(&row.try_get::<Vec<u8>, _>(0)?)?;
                titles.insert(field(&meta, "id").to_string(), meta["title"].clone());
            }
        }
        for item in items.iter_mut().filter(|i| i["kind"] == kind) {
            if let Some(title) = titles.get(field(item, id_field)) {
                item["title"] = title.clone();
            }
        }
    }
    Ok(())
}

pub async fn comments(State(s): State<App>, Query(p): Query<Filter>) -> Result<Json<Value>> {
    let (limit, offset) = p.bounds();
    let rows=sqlx::query("SELECT payload,state FROM qs_comments WHERE (?='all' OR state=?) ORDER BY stamp DESC,comment_id LIMIT ? OFFSET ?")
        .bind(p.state()).bind(p.state()).bind(limit).bind(offset).fetch_all(&s.pool).await?;
    let mut items = vec![];
    for row in rows {
        let mut item: Value = serde_json::from_slice(&row.try_get::<Vec<u8>, _>(0)?)?;
        item["status"] = json!(row.try_get::<String, _>(1)?);
        items.push(item);
    }
    let total: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM qs_comments WHERE (?='all' OR state=?)")
            .bind(p.state())
            .bind(p.state())
            .fetch_one(&s.pool)
            .await?;
    with_titles(&mut *s.pool.acquire().await?, &mut items, "targetId").await?;
    Ok(Json(json!({"items":items,"total":total})))
}

pub async fn moderate(
    State(s): State<App>,
    Path(id): Path<String>,
    Json(change): Json<Value>,
) -> Result<Json<Value>> {
    let state = field(&change, "status");
    if !matches!(state, "approved" | "rejected" | "deleted") {
        return Err(Error::bad("请选择批准、拒绝或删除"));
    }
    let mut tx = s.pool.begin().await?;
    lock(&mut tx).await?;
    let existing = sqlx::query("SELECT member_id,state FROM qs_comments WHERE comment_id=?")
        .bind(&id)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or_else(Error::missing)?;
    let uid: String = existing.try_get(0)?;
    let before: String = existing.try_get(1)?;
    verify_moderation(&change, &before)?;
    if state == "deleted" {
        sqlx::query("DELETE FROM qs_comments WHERE comment_id=?")
            .bind(&id)
            .execute(&mut *tx)
            .await?;
    } else {
        sqlx::query("UPDATE qs_comments SET state=? WHERE comment_id=?")
            .bind(state)
            .bind(&id)
            .execute(&mut *tx)
            .await?;
        if state == "approved" && before != "approved" && !uid.is_empty() {
            sqlx::query("UPDATE qs_members SET manually_approved=1 WHERE member_id=?")
                .bind(uid)
                .execute(&mut *tx)
                .await?;
        }
    }
    tx.commit().await?;
    Ok(Json(json!({"ok":true,"status":state})))
}

pub async fn view(
    State(s): State<App>,
    headers: HeaderMap,
    Json(form): Json<Value>,
) -> Result<Json<Value>> {
    let t = Target::from_form(&form)?;
    let key = t.key()?;
    let mut tx = s.pool.begin().await?;
    lock(&mut tx).await?;
    let cfg = config::read(&mut tx).await?;
    if !resolve(&mut tx, &t, &cfg).await?.stats {
        return Err(forbidden("此内容未开启访问统计"));
    }
    let user = accounts::identity(&mut tx, &headers).await?;
    let actor = t
        .actor(&user)
        .ok_or_else(|| Error::bad("统计需要浏览器标识"))?;
    let day = Utc::now().timestamp().div_euclid(86400);
    t.remember(&mut tx).await?;
    let updated = sqlx::query(
        "UPDATE qs_visits SET hits=hits+1 WHERE object_id=? AND visitor=? AND visit_day=?",
    )
    .bind(&key)
    .bind(&actor)
    .bind(day)
    .execute(&mut *tx)
    .await?;
    if updated.rows_affected() == 0 {
        sqlx::query("INSERT INTO qs_visits(object_id,visitor,visit_day,hits) VALUES(?,?,?,1)")
            .bind(&key)
            .bind(&actor)
            .bind(day)
            .execute(&mut *tx)
            .await?;
    }
    let count = views(&mut tx, &key).await?;
    tx.commit().await?;
    Ok(Json(json!({"views":count})))
}

pub async fn stats(State(s): State<App>) -> Result<Json<Value>> {
    let mut tx = s.pool.begin().await?;
    let rows=sqlx::query(
        "SELECT o.data,COALESCE(v.views,0),COALESCE(v.visitors,0),COALESCE(l.likes,0),COALESCE(c.comments,0)
         FROM qs_objects o
         LEFT JOIN (SELECT object_id,CAST(SUM(hits) AS SIGNED) AS views, COUNT(DISTINCT visitor) AS visitors FROM qs_visits GROUP BY object_id) v ON v.object_id=o.object_id
         LEFT JOIN (SELECT object_id,COUNT(*) AS likes FROM qs_likes GROUP BY object_id) l ON l.object_id=o.object_id
         LEFT JOIN (SELECT object_id,COUNT(*) AS comments FROM qs_comments WHERE state='approved' GROUP BY object_id) c ON c.object_id=o.object_id
         ORDER BY COALESCE(v.views,0) DESC,o.object_id")
        .fetch_all(&mut *tx).await?;
    let mut items = vec![];
    let mut totals = [0_i64; 4];
    for row in rows {
        let mut item: Value = serde_json::from_slice(&row.try_get::<Vec<u8>, _>(0)?)?;
        for (i, name) in ["views", "visitors", "likes", "comments"]
            .iter()
            .enumerate()
        {
            let val: i64 = row.try_get(i + 1)?;
            totals[i] += val;
            item[*name] = json!(val);
        }
        items.push(item);
    }
    with_titles(&mut tx, &mut items, "id").await?;
    let visitors: i64 = sqlx::query_scalar("SELECT COUNT(DISTINCT visitor) FROM qs_visits")
        .fetch_one(&mut *tx)
        .await?;
    Ok(Json(
        json!({"items":items,"views":totals[0],"visitors":visitors,"likes":totals[2],"comments":totals[3]}),
    ))
}
