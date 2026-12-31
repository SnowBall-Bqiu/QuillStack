//! A single optimistic version covers a document and its unpublished revision.
//! Nothing in this module is part of the public document or the static export.
use super::{original, version_key};
use crate::{
    app::{Error, Result},
    community, db,
    site::{article_path, field, hash},
};
use axum::http::StatusCode;
use serde_json::{Value, json};
use sqlx::AnyConnection;

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VersionQuery {
    #[serde(default)]
    pub edit_version: String,
}

pub(crate) struct Snapshot {
    base: String,
    pub version: String,
    interaction: Value,
    revision: Value,
}

impl Snapshot {
    pub fn draft_response(self) -> Value {
        let mut result = self.revision;
        if result.is_object() {
            result["editVersion"] = Value::String(self.version);
        }
        result
    }
}

// A per-document generation prevents A -> B -> A (including a revision
// followed by discard). Using the site-wide generation would also reject
// editors after unrelated changes such as uploading an image.
pub(crate) async fn advance(conn: &mut AnyConnection, kind: &str, id: &str) -> Result<()> {
    sqlx::query("REPLACE INTO cms_options(opt_key,payload) VALUES(?,?)")
        .bind(format!("edit:{}", version_key(kind, id)))
        .bind(db::new_version().into_bytes())
        .execute(conn)
        .await?;
    Ok(())
}

// Pair a form-specific generation with the underlying data. Imports and plugins
// can replace the data outside the form, while a save followed by undo must
// still invalidate an earlier editor. Unrelated uploads do not affect it.
pub(crate) async fn form(
    conn: &mut AnyConnection,
    name: &str,
    source: &impl serde::Serialize,
) -> Result<String> {
    let key = version_key("form", name);
    let generation: Option<Vec<u8>> =
        sqlx::query_scalar("SELECT payload FROM cms_options WHERE opt_key=?")
            .bind(format!("edit:{key}"))
            .fetch_optional(conn)
            .await?;
    Ok(hash(&serde_json::to_string(&(name, generation, source))?))
}

pub(crate) fn check_form(input: &Value, current: &str) -> Result<()> {
    if field(input, "editVersion") != current {
        return Err(Error(
            StatusCode::PRECONDITION_FAILED,
            "编辑版本已过期或缺失。本次更改未写入，请保留输入并刷新页面，核对最新内容后再保存。"
                .into(),
        ));
    }
    Ok(())
}

pub(crate) async fn config_response(
    conn: &mut AnyConnection,
    name: &str,
    raw: Value,
) -> Result<Value> {
    let version = form(conn, name, &raw).await?;
    let mut result = if name == crate::site::SETTINGS {
        crate::site::editable_settings(raw)
    } else {
        raw
    };
    result["editVersion"] = version.into();
    Ok(result)
}

pub(crate) async fn save_config(conn: &mut AnyConnection, name: &str, raw: &Value) -> Result<()> {
    db::save(conn, name, &crate::site::yaml(raw)?).await?;
    let base = if name == crate::site::SETTINGS {
        crate::publication::media_base(raw)
    } else {
        crate::publication::media_base(&db::config(conn, crate::site::SETTINGS).await?)
    };
    db::config_images(conn, name, raw, base.as_ref()).await?;
    advance(conn, "form", name).await
}

pub(super) fn content_base(
    kind: &str,
    meta: &Value,
    content: &str,
    interaction: &Value,
) -> Result<String> {
    Ok(hash(&serde_json::to_string(&(
        kind,
        meta,
        hash(content),
        interaction,
    ))?))
}

async fn read(
    conn: &mut AnyConnection,
    kind: &str,
    meta: &Value,
    content: &str,
) -> Result<Snapshot> {
    let id = field(meta, "id");
    let key = version_key(kind, id);
    let interaction = community::get_rules(conn, kind, id).await?;
    // Imports and taxonomy updates can change the underlying files without
    // changing updatedAt. Include the exact source, not the decorated card.
    let base = content_base(kind, meta, content, &interaction)?;
    let generation: Option<Vec<u8>> =
        sqlx::query_scalar("SELECT payload FROM cms_options WHERE opt_key=?")
            .bind(format!("edit:{key}"))
            .fetch_optional(&mut *conn)
            .await?;
    let raw: Option<Vec<u8>> =
        sqlx::query_scalar("SELECT payload FROM cms_drafts WHERE item_key=?")
            .bind(key)
            .fetch_optional(conn)
            .await?;
    let mut revision: Value = raw
        .as_deref()
        .map(serde_json::from_slice)
        .transpose()?
        .unwrap_or(Value::Null);
    let version = hash(&serde_json::to_string(&(&base, generation, &revision))?);
    if revision.is_object() {
        // Older drafts only tracked a timestamp. Ask for review when the
        // precise original cannot be verified, but keep all their changes.
        revision["outdated"] = json!(revision["base"] != base);
    }
    Ok(Snapshot {
        base,
        version,
        interaction,
        revision,
    })
}

pub async fn attach(
    conn: &mut AnyConnection,
    kind: &str,
    meta: &Value,
    item: &mut Value,
) -> Result<()> {
    let snapshot = read(conn, kind, meta, field(item, "content")).await?;
    item["editVersion"] = Value::String(snapshot.version);
    item["revision"] = snapshot.revision;
    item["interaction"] = snapshot.interaction;
    Ok(())
}

pub(crate) async fn load(conn: &mut AnyConnection, kind: &str, id: &str) -> Result<Snapshot> {
    let meta = original(conn, kind, id).await?;
    let path = article_path(field(&meta, "contentPath"))?;
    let raw = db::file(conn, &path).await?.ok_or_else(Error::missing)?;
    let content = std::str::from_utf8(&raw).map_err(|_| Error::bad("正文不是 UTF-8"))?;
    read(conn, kind, &meta, content).await
}

// Call only after db::lock, in the same transaction as all mutations.
pub async fn verify(
    conn: &mut AnyConnection,
    kind: &str,
    id: &str,
    expected: &str,
) -> Result<String> {
    if expected.is_empty() {
        return Err(Error(
            StatusCode::PRECONDITION_FAILED,
            "缺少编辑版本，请保留未保存的内容并重新打开编辑器。".into(),
        ));
    }
    let snapshot = load(conn, kind, id).await?;
    if expected != snapshot.version {
        return Err(Error(
            StatusCode::PRECONDITION_FAILED,
            "正文、设置或修订草稿已变化。请保留当前编辑内容，重新打开并核对最新版本。".into(),
        ));
    }
    Ok(snapshot.base)
}
