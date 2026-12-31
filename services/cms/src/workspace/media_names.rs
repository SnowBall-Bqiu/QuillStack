use super::*;
use std::collections::{HashMap, HashSet};

pub(crate) fn valid_display_name(name: &str) -> bool {
    name == name.trim()
        && !name.starts_with('.')
        && !name.contains('/')
        && name.chars().count() <= 255
        && portable(name)
        && !name.contains(['\u{061c}', '\u{200e}', '\u{200f}'])
        && !name.contains(|c| matches!(c, '\u{2028}'..='\u{202e}' | '\u{2066}'..='\u{2069}'))
}

// The caller holds db::lock. Imports and old uploads may have no private label.
pub(super) async fn check_current(
    conn: &mut AnyConnection,
    path: &str,
    expected: &str,
) -> Result<()> {
    let row: Option<Option<Vec<u8>>> = sqlx::query_scalar(
        "SELECT n.display_name FROM cms_media_files f
         LEFT JOIN cms_media_names n ON n.path_hash=f.path_hash WHERE f.path_hash=?",
    )
    .bind(hash(path))
    .fetch_optional(conn)
    .await?;
    let label = row.ok_or_else(|| Error::conflict("文件已删除或路径已变化，请刷新媒体库"))?;
    let basename = path.rsplit('/').next().unwrap_or(path);
    if label.as_deref().unwrap_or(basename.as_bytes()) != expected.as_bytes() {
        return Err(Error::conflict("文件已被重命名，请刷新媒体库后再操作"));
    }
    Ok(())
}

pub(super) async fn rename(State(s): State<App>, Json(data): Json<Value>) -> Result<Json<Value>> {
    let items = data["items"]
        .as_array()
        .filter(|items| !items.is_empty())
        .ok_or_else(|| Error::bad("请选择需要重命名的文件"))?;
    let mut paths = HashSet::new();
    let mut tx = s.pool.begin().await?;
    db::lock(&mut tx).await?;
    let files = db::all_files(&mut tx).await?;
    // Case and Unicode normalization must also be unambiguous on export.
    let mut occupied: HashMap<_, _> = files
        .keys()
        .filter(|p| p.starts_with("public/"))
        .map(|p| (normal(p), hash(p)))
        .collect();
    let mut aliases: HashMap<String, Vec<String>> = HashMap::new();
    for row in sqlx::query("SELECT alias_path,target_hash FROM cms_media_aliases")
        .fetch_all(&mut *tx)
        .await?
    {
        let path = String::from_utf8(row.try_get(0)?).map_err(|_| Error::bad("旧路径编码错误"))?;
        let key: String = row.try_get(1)?;
        occupied.insert(normal(&path), key.clone());
        aliases.entry(key).or_default().push(path);
    }
    let mut result = Vec::with_capacity(items.len());
    let mut links = HashMap::new();
    for item in items {
        let url = field(item, "path");
        let path = format!("public{url}");
        if !url.starts_with('/') || !portable(&path) || crate::media::media_type(&path).is_none() {
            return Err(Error::bad("无效媒体路径"));
        }
        if !paths.insert(url) {
            return Err(Error::bad("同一文件不能重复重命名"));
        }
        if !files.contains_key(&path) {
            return Err(Error::conflict("文件已删除或路径已变化，请刷新媒体库"));
        }
        let name = field(item, "name");
        let previous = field(item, "previousName");
        if previous.is_empty() {
            return Err(Error::bad("请提供当前文件名"));
        }
        if !valid_display_name(name) || name.len() > 255 {
            return Err(Error::bad(
                "文件名无效，请勿使用路径、保留名或超过 255 字节的名称",
            ));
        }
        check_current(&mut tx, &path, previous).await?;
        if name.rsplit_once('.').map(|(_, ext)| ext)
            != previous.rsplit_once('.').map(|(_, ext)| ext)
        {
            return Err(Error::bad("请保留文件原有扩展名及大小写"));
        }
        let folder = url.rsplit_once('/').unwrap().0;
        let next_url = if crate::media::reserved_route(&path) {
            format!("/images{folder}/{name}")
        } else {
            format!("{folder}/{name}")
        };
        let next = format!("public{next_url}");
        if !portable(&next) || crate::media::media_type(&next) != crate::media::media_type(&path) {
            return Err(Error::bad("新媒体路径过长或类型不匹配"));
        }
        if next != path {
            let key = hash(&path);
            if occupied
                .insert(normal(&next), key.clone())
                .is_some_and(|owner| owner != key)
            {
                return Err(Error::conflict(format!(
                    "路径 {next_url} 已被文件或旧链接占用，请换一个名称"
                )));
            }
            // Do not accidentally publish a private file by filling a broken
            // link from an unrelated page.
            let referenced: i64 =
                sqlx::query_scalar("SELECT COUNT(*) FROM cms_media WHERE asset_key=?")
                    .bind(hash(&next))
                    .fetch_one(&mut *tx)
                    .await?;
            if referenced > 0 && !aliases.get(&key).is_some_and(|a| a.contains(&next)) {
                return Err(Error::conflict(format!(
                    "已有内容引用 {next_url}，请换一个名称"
                )));
            }
            crate::media::rename_path(&mut tx, &path, &next).await?;
            let encoded = crate::public::media_url(&next_url[1..]);
            links.insert(url.to_owned(), encoded.clone());
            for old in aliases.remove(&key).unwrap_or_default() {
                if old != next
                    && let Some(alias) = old.strip_prefix("public/")
                {
                    links.insert(format!("/{alias}"), encoded.clone());
                }
            }
        }
        if next != path || name != previous {
            sqlx::query("REPLACE INTO cms_media_names (path_hash,display_name) VALUES (?,?)")
                .bind(hash(&next))
                .bind(name.as_bytes())
                .execute(&mut *tx)
                .await?;
        }
        result.push(json!({"path":url,"name":name,"url":next_url}));
    }
    let mut response = json!({"ok":true, "items":result});
    if !links.is_empty()
        && let Some(settings) =
            media_references::update(&mut tx, &files, links, s.base_url.as_deref()).await?
    {
        response["settings"] = settings;
    }
    // If a renderer understands syntax that the source rewriter could not
    // safely edit, roll back instead of leaving a broken reference in exports.
    let pending: Vec<Vec<u8>> = sqlx::query_scalar(
        "SELECT a.alias_path FROM cms_media_aliases a
         WHERE EXISTS (SELECT 1 FROM cms_media m WHERE m.asset_key=a.alias_hash)",
    )
    .fetch_all(&mut *tx)
    .await?;
    for bytes in pending {
        let old = String::from_utf8_lossy(&bytes);
        if let Some(url) = old.strip_prefix("public")
            && paths.contains(url)
        {
            return Err(Error::conflict(format!(
                "无法安全更新 {url} 的全部引用，本次重命名已取消"
            )));
        }
    }
    tx.commit().await?;
    Ok(Json(response))
}
