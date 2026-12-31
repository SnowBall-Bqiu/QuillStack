//! Update the source of truth and its derived indexes under the same lock as
//! the path switch. Never rewrite descriptions, article text or code examples.
use super::{
    media_links::{rewrite_markdown, rewrite_url},
    *,
};
use std::collections::HashMap;

type Links = HashMap<String, String>;

fn rewrite_field(value: &mut Value, key: &str, links: &Links) {
    if let Some(Value::String(url)) = value.get_mut(key) {
        *url = rewrite_url(url, links);
    }
}

pub(crate) fn rewrite_config(value: &mut Value, links: &Links) {
    match value {
        Value::Array(items) => {
            for item in items {
                rewrite_config(item, links);
            }
        }
        Value::Object(fields) => {
            for (key, item) in fields {
                if matches!(
                    key.as_str(),
                    "heroImageUrl"
                        | "avatarUrl"
                        | "logoUrl"
                        | "faviconUrl"
                        | "fallbackOgImage"
                        | "href"
                        | "logoIcon"
                        | "brandHref"
                        | "rssHref"
                        | "avatar"
                        | "url"
                ) && let Value::String(url) = item
                {
                    *url = rewrite_url(url, links);
                } else {
                    rewrite_config(item, links);
                }
            }
        }
        _ => {}
    }
}

/// Alias names are private. Resolve only known destinations while holding the
/// same read snapshot as the edit, import or export.
pub(crate) async fn aliases(
    conn: &mut AnyConnection,
    settings: &Value,
    runtime: Option<&str>,
) -> Result<Links> {
    let rows:Vec<(Vec<u8>,Vec<u8>)> = sqlx::query_as("SELECT a.alias_path,f.source_path FROM cms_media_aliases a JOIN cms_files f ON f.path_hash=a.target_hash")
        .fetch_all(&mut *conn).await?;
    let mut links = Links::new();
    let saved = field(&settings["seo"], "siteUrl").trim_end_matches('/');
    let deployed = runtime.unwrap_or("").trim_end_matches('/');
    for (old, current) in rows {
        let old = std::str::from_utf8(&old).map_err(|_| Error::bad("旧路径编码错误"))?;
        let current = std::str::from_utf8(&current).map_err(|_| Error::bad("媒体路径编码错误"))?;
        let Some(name) = old.strip_prefix("public") else {
            continue;
        };
        let Some(target) = current.strip_prefix("public/") else {
            continue;
        };
        let encoded = crate::public::media_url(target);
        links.insert(name.into(), encoded.clone());
        for origin in [saved, deployed] {
            if !origin.is_empty() {
                links.insert(format!("{origin}{name}"), encoded.clone());
            }
        }
    }
    Ok(links)
}

pub(crate) async fn canonicalize_patch(
    conn: &mut AnyConnection,
    data: &mut Value,
    runtime: Option<&str>,
) -> Result<()> {
    let settings = db::config(conn, SETTINGS).await?;
    let mut links = aliases(conn, &settings, runtime).await?;
    if let Some(root) = runtime.map(|s| s.trim_end_matches('/'))
        && root != field(&settings["seo"], "siteUrl").trim_end_matches('/')
        && !root.is_empty()
        && data.to_string().contains(root)
    {
        // Convert pasted preview URLs to portable paths without broadening
        // access to any other origin. Only inspect paths actually in the edit.
        let origin = url::Url::parse(root).ok();
        let mut paths = publication::article_images(data, field(data, "content"), origin.as_ref());
        for key in [SETTINGS, FRIENDS] {
            paths.extend(publication::site_images(key, data, origin.as_ref()));
        }
        for path in paths {
            if let Some(name) = path.strip_prefix("public/") {
                links
                    .entry(format!("{root}/{name}"))
                    .or_insert_with(|| crate::public::media_url(name));
            }
        }
    }
    if !links.is_empty() {
        rewrite_config(data, &links);
        for key in ["imageUrl", "coverImage"] {
            rewrite_field(data, key, &links);
        }
        if let Some(Value::String(text)) = data.get_mut("content") {
            *text = rewrite_markdown(text, &links);
        }
    }
    Ok(())
}

/// Bare GFM links and <autolinks> need a scheme to remain clickable. Resolve
/// preview-only origins to the permanent site **on the export copy**. Limit the
/// rewrite to media present in this snapshot, after historical names resolve.
pub(crate) fn export_origins(files: &mut Files, runtime: Option<&str>) -> Result<()> {
    let Some(runtime) = runtime
        .map(|value| value.trim_end_matches('/'))
        .filter(|s| !s.is_empty())
    else {
        return Ok(());
    };
    let settings = document(files, SETTINGS)?;
    let permanent = field(&settings["seo"], "siteUrl").trim_end_matches('/');
    if runtime == permanent || validate_site_root(permanent).is_err() {
        return Ok(());
    }
    let links = files
        .keys()
        .filter_map(|key| {
            let path = key.strip_prefix("public/")?;
            let url = crate::public::media_url(path);
            Some((format!("{runtime}/{path}"), format!("{permanent}{url}")))
        })
        .collect();
    rewrite_files(files, &links)
}

/// Transform a working copy only. Untouched YAML and Markdown stay byte exact.
pub(crate) fn rewrite_files(files: &mut Files, links: &Links) -> Result<()> {
    if links.is_empty() {
        return Ok(());
    }
    for key in CONFIGS {
        if files.contains_key(key) {
            let mut data = document(files, key)?;
            let old = data.clone();
            if key == DOC {
                for group in ["articles", "pages"] {
                    for meta in data
                        .get_mut(group)
                        .and_then(Value::as_array_mut)
                        .into_iter()
                        .flatten()
                    {
                        rewrite_field(meta, "imageUrl", links);
                    }
                }
            } else {
                rewrite_config(&mut data, links);
            }
            if old != data {
                files.insert(key.into(), yaml(&data)?);
            }
        }
    }
    for (path, bytes) in files.iter_mut() {
        if path.starts_with("content/")
            && !CONFIGS.contains(&path.as_str())
            && let Ok(raw) = std::str::from_utf8(bytes)
        {
            let next = rewrite_markdown(raw, links);
            if raw != next {
                *bytes = next.into_bytes();
            }
        }
    }
    Ok(())
}

async fn update_revision(
    conn: &mut AnyConnection,
    kind: &str,
    draft: &mut Value,
    links: &Links,
    old: (&Value, &str),
    new: (&Value, &str),
) -> Result<bool> {
    let id = field(old.0, "id");
    let original = draft.clone();
    if let Some(changes) = draft.get_mut("changes") {
        rewrite_field(changes, "imageUrl", links);
        rewrite_field(changes, "coverImage", links);
        if let Some(Value::String(text)) = changes.get_mut("content") {
            *text = rewrite_markdown(text, links);
        }
    }
    // Keep an already outdated draft outdated. Rebase a matching revision
    // only when its underlying article was changed by this operation.
    if old != new {
        let rules = crate::community::get_rules(conn, kind, id).await?;
        if draft["base"] == edit_version::content_base(kind, old.0, old.1, &rules)? {
            draft["base"] = edit_version::content_base(kind, new.0, new.1, &rules)?.into();
        }
    }
    if original == *draft {
        return Ok(false);
    }
    sqlx::query("UPDATE cms_drafts SET payload=? WHERE item_key=?")
        .bind(serde_json::to_vec(draft)?)
        .bind(version_key(kind, id))
        .execute(conn)
        .await?;
    Ok(true)
}

pub(super) async fn update(
    conn: &mut AnyConnection,
    files: &Files,
    mut links: Links,
    base_url: Option<&str>,
) -> Result<Option<Value>> {
    let mut settings = None;
    let mut site = None;
    if files.contains_key(SETTINGS) {
        let mut data = document(files, SETTINGS)?;
        site = publication::media_base(&data);
        let mut absolute = Links::new();
        // The clipboard normalizes the host and escapes the deployment path.
        // media_links looks up decoded URLs, including the base directory.
        let normalized = site.as_ref().and_then(|url| {
            percent_encoding::percent_decode_str(url.as_str())
                .decode_utf8()
                .ok()
        });
        for root in [
            base_url,
            Some(field(&data["seo"], "siteUrl")),
            normalized.as_deref(),
        ]
        .into_iter()
        .flatten()
        {
            let root = root.trim_end_matches('/');
            if root.starts_with("http://") || root.starts_with("https://") {
                for (path, target) in &links {
                    absolute.insert(format!("{root}{path}"), target.clone());
                }
            }
        }
        links.extend(absolute);
        let original = data.clone();
        rewrite_config(&mut data, &links);
        if original != data {
            edit_version::save_config(conn, SETTINGS, &data).await?;
            settings = Some(edit_version::config_response(conn, SETTINGS, data).await?);
        }
    }
    if files.contains_key(FRIENDS) {
        let mut data = document(files, FRIENDS)?;
        let original = data.clone();
        rewrite_config(&mut data, &links);
        if original != data {
            edit_version::save_config(conn, FRIENDS, &data).await?;
        }
    }
    let mut bodies = HashMap::new();
    for (path, bytes) in files {
        if !path.starts_with("content/") || CONFIGS.contains(&path.as_str()) {
            continue;
        }
        let Ok(raw) = std::str::from_utf8(bytes) else {
            continue;
        };
        let next = rewrite_markdown(raw, &links);
        if raw == next {
            continue;
        }
        db::save(conn, path, next.as_bytes()).await?;
        if path == ABOUT {
            sqlx::query("DELETE FROM cms_media WHERE owner_key='about'")
                .execute(&mut *conn)
                .await?;
            db::index_about(conn, &next, site.as_ref()).await?;
            edit_version::advance(conn, "form", ABOUT).await?;
        }
        bodies.insert(path, next);
    }
    if !files.contains_key(DOC) {
        return Ok(settings);
    }
    let mut drafts: HashMap<String, Vec<u8>> =
        sqlx::query_as("SELECT item_key,payload FROM cms_drafts")
            .fetch_all(&mut *conn)
            .await?
            .into_iter()
            .collect();
    let mut doc = document(files, DOC)?;
    let mut changed = false;
    for (kind, list) in [("article", "articles"), ("page", "pages")] {
        for (pos, meta) in doc
            .get_mut(list)
            .and_then(Value::as_array_mut)
            .into_iter()
            .flatten()
            .enumerate()
        {
            let path = article_path(field(meta, "contentPath"))?;
            let old = meta.clone();
            rewrite_field(meta, "imageUrl", &links);
            let id = field(meta, "id");
            let draft = drafts.remove(&version_key(kind, id));
            let text = bodies.get(&path);
            changed |= old != *meta;
            let updated = text.is_some() || old != *meta;
            if !updated && draft.is_none() {
                continue;
            }
            let before = files
                .get(&path)
                .and_then(|b| std::str::from_utf8(b).ok())
                .ok_or_else(|| Error::bad(format!("无法读取正文 {path}")))?;
            let after = text.map_or(before, String::as_str);
            let mut revision_changed = false;
            if let Some(payload) = draft {
                let mut data = serde_json::from_slice(&payload)?;
                revision_changed =
                    update_revision(conn, kind, &mut data, &links, (&old, before), (meta, after))
                        .await?;
            }
            if updated || revision_changed {
                edit_version::advance(conn, kind, id).await?;
            }
            if updated {
                if kind == "article" {
                    db::remove_index(conn, id).await?;
                    db::index(conn, meta, after, pos, site.as_ref()).await?;
                } else {
                    pages::clear(conn, id).await?;
                    pages::index(conn, meta, after, site.as_ref()).await?;
                }
            }
        }
    }
    if changed {
        db::save(conn, DOC, &yaml(&doc)?).await?;
    }
    Ok(settings)
}
