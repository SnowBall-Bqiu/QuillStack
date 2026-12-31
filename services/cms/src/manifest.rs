//! A complete YAML snapshot plus the latest per-article edits. Both live in
//! the same database transaction as the body and indexes. A full snapshot
//! replaces all edits through the foreign key, including import and deletion.
//! Index rows may be rebuilt at any time and are never the only copy of an edit.
use super::*;

pub async fn position(conn: &mut AnyConnection, id: &str) -> Result<(usize, Value)> {
    let (position, bytes): (i64, Vec<u8>) =
        sqlx::query_as("SELECT pos,meta FROM cms_articles WHERE item_key=?")
            .bind(hash(id))
            .fetch_optional(conn)
            .await?
            .ok_or_else(Error::missing)?;
    let item = serde_json::from_slice(&bytes)?;
    if position < 0 || field(&item, "id") != id {
        return Err(Error::conflict("文章索引不一致，请先重建索引"));
    }
    Ok((position as usize, item))
}

pub async fn put(conn: &mut AnyConnection, pos: usize, item: &Value) -> Result<()> {
    sqlx::query("DELETE FROM cms_manifest_edits WHERE item_key=?")
        .bind(hash(field(item, "id")))
        .execute(&mut *conn)
        .await?;
    sqlx::query("INSERT INTO cms_manifest_edits(item_key,path_hash,pos,meta) VALUES (?,?,?,?)")
        .bind(hash(field(item, "id")))
        .bind(hash(DOC))
        .bind(pos as i64)
        .bind(serde_json::to_vec(item)?)
        .execute(conn)
        .await?;
    Ok(())
}

async fn edits(conn: &mut AnyConnection) -> Result<Vec<(i64, Vec<u8>)>> {
    Ok(sqlx::query_as("SELECT pos,meta FROM cms_manifest_edits")
        .fetch_all(conn)
        .await?)
}

fn merge(raw: &[u8], edits: Vec<(i64, Vec<u8>)>) -> Result<Value> {
    let mut doc: Value =
        serde_yaml_ng::from_slice(raw).map_err(|_| Error::bad("sitedoc.yaml 格式不正确"))?;
    if !edits.is_empty() {
        let entries = doc
            .get_mut("articles")
            .and_then(Value::as_array_mut)
            .ok_or_else(|| Error::bad("文章清单无效"))?;
        for (pos, bytes) in edits {
            let item: Value = serde_json::from_slice(&bytes)?;
            let previous = entries
                .get_mut(pos as usize)
                .filter(|m| {
                    ["id", "slug", "contentPath"]
                        .iter()
                        .all(|key| m[*key] == item[*key])
                })
                .ok_or_else(|| {
                    Error::conflict("文章清单与分项编辑不匹配，请恢复同一份完整数据库备份")
                })?;
            *previous = item;
        }
    }
    Ok(doc)
}

pub(super) async fn value(conn: &mut AnyConnection, raw: &[u8]) -> Result<Value> {
    merge(raw, edits(conn).await?)
}

pub(super) async fn materialize(conn: &mut AnyConnection, raw: &mut Vec<u8>) -> Result<()> {
    let changes = edits(conn).await?;
    if !changes.is_empty() {
        *raw = yaml(&merge(raw, changes)?)?;
    }
    Ok(())
}

// Explicit reindex also leaves a complete checkpoint suitable for downgrade.
pub async fn checkpoint(conn: &mut AnyConnection, raw: &[u8]) -> Result<()> {
    let pending: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM cms_manifest_edits")
        .fetch_one(&mut *conn)
        .await?;
    if pending > 0 {
        save(conn, DOC, raw).await?;
    }
    Ok(())
}
