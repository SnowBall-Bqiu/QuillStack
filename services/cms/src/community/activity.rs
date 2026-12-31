//! The reader feed is a projection of public articles, never an owner report.
use super::*;
use axum::{Json, extract::State};
use chrono::Utc;
use sqlx::Row;
use std::collections::HashMap;

pub async fn feed(State(app): State<App>) -> Result<Json<Value>> {
    let mut tx = app.pool.begin().await?;
    let settings = app.settings(&mut tx).await?;
    let empty = || Json(json!({"popular":[],"recent":[]}));
    if settings["readerServices"]["activity"] == false {
        return Ok(empty());
    }
    let cfg = config::read(&mut tx).await?;
    let rows = sqlx::query(
        "SELECT o.object_id,o.data,r.options,COALESCE(v.views,0),COALESCE(l.likes,0),COALESCE(c.replies,0)
         FROM qs_objects o LEFT JOIN qs_rules r ON r.object_id=o.object_id
         LEFT JOIN (SELECT object_id,CAST(SUM(hits) AS SIGNED) AS views FROM qs_visits GROUP BY object_id) v ON v.object_id=o.object_id
         LEFT JOIN (SELECT object_id,COUNT(*) AS likes FROM qs_likes GROUP BY object_id) l ON l.object_id=o.object_id
         LEFT JOIN (SELECT object_id,COUNT(*) AS replies FROM qs_comments WHERE state='approved' GROUP BY object_id) c ON c.object_id=o.object_id
         WHERE v.views>0 OR l.likes>0 OR c.replies>0")
        .fetch_all(&mut *tx).await?;
    if rows.is_empty() {
        return Ok(empty());
    }
    // qs_objects keys include the content kind. cms_articles keys only contain
    // the immutable article id. Join via that id without trusting cached titles.
    let articles = sqlx::query(
        "SELECT a.item_key,m.archive FROM cms_articles a JOIN cms_list_meta m ON a.item_key=m.item_key
         WHERE a.is_draft=0 AND a.pub_ms<=?")
        .bind(Utc::now().timestamp_millis()).fetch_all(&mut *tx).await?;
    let mut visible = HashMap::new();
    for row in articles {
        visible.insert(row.try_get::<String, _>(0)?, row.try_get::<Vec<u8>, _>(1)?);
    }
    let mut comments = HashMap::new();
    let mut hot = Vec::new();
    for row in rows {
        let key: String = row.try_get(0)?;
        let target: Value = serde_json::from_slice(&row.try_get::<Vec<u8>, _>(1)?)?;
        if target["kind"] != "article" {
            continue;
        }
        let Some(bytes) = visible.get(&hash(field(&target, "id"))) else {
            continue;
        };
        let article: Value = serde_json::from_slice(bytes)?;
        let local: Value = row
            .try_get::<Option<Vec<u8>>, _>(2)?
            .as_deref()
            .map(serde_json::from_slice)
            .transpose()?
            .unwrap_or_default();
        let policy = discussion::policy(&local, &cfg);
        let views = if policy.stats {
            row.try_get::<i64, _>(3)?
        } else {
            0
        };
        let likes = if policy.likes {
            row.try_get::<i64, _>(4)?
        } else {
            0
        };
        let replies = if policy.comments {
            row.try_get::<i64, _>(5)?
        } else {
            0
        };
        let score = views + 3 * likes + 2 * replies;
        if score > 0 {
            hot.push((
                score,
                json!({"slug":article["slug"],"title":article["title"],
                "views":views,"likes":likes,"comments":replies}),
            ));
        }
        if replies > 0 {
            comments.insert(key, article);
        }
    }
    hot.sort_unstable_by(|a, b| {
        b.0.cmp(&a.0)
            .then_with(|| field(&a.1, "slug").cmp(field(&b.1, "slug")))
    });
    let popular: Vec<_> = hot.into_iter().take(5).map(|(_, card)| card).collect();
    let mut recent = vec![];
    let mut offset = 0_i64;
    while !comments.is_empty() && recent.len() < 5 {
        let batch = sqlx::query(
            "SELECT object_id,payload FROM qs_comments WHERE state='approved'
             ORDER BY stamp DESC,comment_id LIMIT 32 OFFSET ?",
        )
        .bind(offset)
        .fetch_all(&mut *tx)
        .await?;
        for row in &batch {
            let Some(article) = comments.get(&row.try_get::<String, _>(0)?) else {
                continue;
            };
            let entry: Value = serde_json::from_slice(&row.try_get::<Vec<u8>, _>(1)?)?;
            let body: String = field(&entry, "body").chars().take(96).collect();
            recent.push(
                json!({"slug":article["slug"],"title":article["title"],"id":entry["id"],
                "author":entry["author"],"body":body,"createdAt":entry["createdAt"]}),
            );
            if recent.len() == 5 {
                break;
            }
        }
        if batch.len() < 32 {
            break;
        }
        offset += 32;
    }
    Ok(Json(json!({"popular":popular,"recent":recent})))
}
