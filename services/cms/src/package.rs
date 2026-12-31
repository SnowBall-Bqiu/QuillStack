use crate::{
    app::{Error, Result},
    db,
    media::MediaStore,
    site::*,
};
use serde::Serialize;
use serde_json::{Value, json};
use sqlx::{AnyConnection, AnyPool};
use std::{
    collections::{HashMap, HashSet},
    io::{Cursor, Read, Write},
    path::Path,
};
use zip::{ZipArchive, ZipWriter, write::SimpleFileOptions};

pub const LIMIT: usize = 128 * 1024 * 1024;
const FILE_LIMIT: usize = 64 * 1024 * 1024;
const COUNT_LIMIT: usize = 5000;

fn allowed(path: &str) -> bool {
    CONFIGS.contains(&path)
        || path == ABOUT
        || (path.starts_with("content/") && article_path(path).is_ok())
        || (path.starts_with("public/")
            && !path.starts_with("public/og/")
            && !path.starts_with("public/_qs-images/")
            && crate::media::media_type(path).is_some())
}

#[cfg(test)]
pub fn unpack(bytes: &[u8]) -> Result<Files> {
    Ok(unpack_selected(bytes, &Decisions::default())?.0)
}

fn unpack_selected(bytes: &[u8], choices: &Decisions) -> Result<(Files, Vec<String>)> {
    let mut skipped = Vec::new();
    let mut zip =
        ZipArchive::new(Cursor::new(bytes)).map_err(|_| Error::bad("需要 ZIP 格式站点包"))?;
    if zip.len() > COUNT_LIMIT {
        return Err(Error::bad("文件数量超出限制"));
    }
    // zip 4 indexes the central directory by name. An identical second name
    // would otherwise replace the first before by_index can check it.
    let mut offset = zip.central_directory_start() as usize;
    let mut count = 0;
    while let Some(header) = bytes.get(offset..).and_then(|s| s.get(..46))
        && header.starts_with(b"PK\x01\x02")
    {
        count += 1;
        if count > zip.len() {
            return Err(Error::bad("ZIP 中存在重复路径，请先移除重名文件"));
        }
        offset += 46
            + header[28..34]
                .chunks_exact(2)
                .map(|s| u16::from_le_bytes([s[0], s[1]]) as usize)
                .sum::<usize>();
    }
    if count != zip.len() || offset > bytes.len() {
        return Err(Error::bad("ZIP 目录不完整，请重新打包"));
    }
    let full_project = zip.by_name("package.json").is_ok();
    let mut files = Files::new();
    let mut paths = HashSet::new();
    let mut entries = Vec::new();
    for i in 0..zip.len() {
        let entry = zip
            .by_index(i)
            .map_err(|_| Error::bad("无法读取压缩包文件"))?;
        let raw = entry.name().replace('\\', "/");
        let name = raw.strip_suffix('/').unwrap_or(&raw).to_owned();
        if !portable(&name) || entry.is_symlink() || !paths.insert(normal(&name)) {
            return Err(Error::bad(format!("文件路径无效或重复：{name}")));
        }
        if entry.is_dir() {
            continue;
        }
        let in_scope = match name.as_str() {
            SETTINGS => choices.includes("settings"),
            FRIENDS => choices.includes("friends"),
            ABOUT => choices.includes("about"),
            _ if name.starts_with("public/") => choices.includes("media"),
            _ if name.starts_with("content/") => ["articles", "pages", "unlisted"]
                .iter()
                .any(|s| choices.includes(s)),
            _ => choices.scopes.is_none(),
        };
        if !in_scope || (full_project && !name.starts_with("content/") && !allowed(&name)) {
            skipped.push(name);
            continue;
        }
        if !allowed(&name) {
            return Err(Error::bad(format!(
                "不支持站点包中的 {name}，请上传 content/ 和本地媒体文件"
            )));
        }
        entries.push((i, name));
    }
    // Check paths across the entire archive, but only inflate and charge
    // selected entries. The manifest need not be the first ZIP member.
    entries.sort_by_key(|(_, name)| name != DOC);
    let mut listed = HashMap::<String, bool>::new();
    let mut total = 0;
    for (i, name) in entries {
        if choices.scopes.is_some()
            && name.starts_with("content/")
            && !CONFIGS.contains(&name.as_str())
            && name != ABOUT
            && !listed
                .get(&name)
                .copied()
                .unwrap_or_else(|| choices.includes("unlisted"))
        {
            skipped.push(name);
            continue;
        }
        let mut entry = zip
            .by_index(i)
            .map_err(|_| Error::bad("无法读取压缩包文件"))?;
        if entry.size() > FILE_LIMIT as u64 || total + entry.size() as usize > LIMIT {
            return Err(Error::bad("解压后的文件超过容量限制"));
        }
        let mut data = Vec::new();
        (&mut entry)
            .take((FILE_LIMIT + 1) as u64)
            .read_to_end(&mut data)
            .map_err(|_| Error::bad("压缩包无法解压，请检查文件是否完整"))?;
        total += data.len();
        if data.len() > FILE_LIMIT || total > LIMIT {
            return Err(Error::bad("解压后的文件超过容量限制"));
        }
        if name == DOC && choices.scopes.is_some() {
            files.insert(name, data);
            let doc = document(&files, DOC)?;
            for scope in ["articles", "pages"] {
                let selected = choices.includes(scope);
                if !selected && !choices.includes("unlisted") {
                    continue;
                }
                for item in doc[scope].as_array().into_iter().flatten() {
                    let path = article_path(field(item, "contentPath"))?;
                    *listed.entry(path).or_default() |= selected;
                }
            }
        } else {
            files.insert(name, data);
        }
    }
    Ok((files, skipped))
}

// A database can hold both a file and a child of that file, but such a ZIP
// cannot be extracted. Sorting with a trailing slash keeps descendants next
// to their parent even when a nearby filename has a punctuation suffix.
fn check_tree(files: &Files) -> Result<()> {
    let mut paths = files
        .keys()
        .map(|path| normal(path) + "/")
        .collect::<Vec<_>>();
    paths.sort_unstable();
    for pair in paths.windows(2) {
        let path = pair[0].trim_end_matches('/');
        if pair[0] == pair[1] {
            return Err(Error::conflict(format!(
                "文件路径仅有大小写或 Unicode 差异：{path}"
            )));
        }
        if pair[1].starts_with(&pair[0]) {
            return Err(Error::conflict(format!("文件与目录路径冲突：{path}")));
        }
    }
    Ok(())
}

pub fn read_directory(dir: &Path) -> Result<Files> {
    let mut files = Files::new();
    let mut dirs = vec![("content".to_string(), dir.to_owned())];
    let public = dir
        .parent()
        .unwrap_or_else(|| Path::new("."))
        .join("public");
    if public.is_dir() {
        dirs.push(("public".to_string(), public));
    }
    let mut total = 0;
    while let Some((prefix, base)) = dirs.pop() {
        let read = std::fs::read_dir(base).map_err(|e| Error::bad(e.to_string()))?;
        for file in read {
            let file = file.map_err(|e| Error::bad(e.to_string()))?;
            let name = format!("{prefix}/{}", file.file_name().to_string_lossy());
            let kind = file.file_type().map_err(|e| Error::bad(e.to_string()))?;
            if kind.is_dir() && name != "public/og" {
                dirs.push((name, file.path()));
            } else if kind.is_file() && allowed(&name) {
                let size = file
                    .metadata()
                    .map_err(|e| Error::bad(e.to_string()))?
                    .len() as usize;
                total += size;
                if size > FILE_LIMIT || total > LIMIT || files.len() >= COUNT_LIMIT {
                    return Err(Error::bad("初次导入的文件超过容量限制"));
                }
                files.insert(
                    name,
                    std::fs::read(file.path()).map_err(|e| Error::bad(e.to_string()))?,
                );
            }
        }
    }
    Ok(files)
}

pub fn archive(files: Files) -> Result<Vec<u8>> {
    let mut zip = ZipWriter::new(Cursor::new(vec![]));
    for (name, body) in files {
        zip.start_file(name, SimpleFileOptions::default())
            .map_err(|_| Error::bad("无法创建压缩文件"))?;
        zip.write_all(&body)
            .map_err(|_| Error::bad("无法写入压缩文件"))?;
    }
    Ok(zip
        .finish()
        .map_err(|_| Error::bad("无法打包"))?
        .into_inner())
}

// The administrator supplies the source template at deployment, never inside
// an uploaded content package. Always replace its example posts with this site.
pub fn project<R: Read + std::io::Seek>(template: R, files: Files) -> Result<Vec<u8>> {
    let mut input = ZipArchive::new(template).map_err(|_| Error::bad("模板不是有效的 ZIP"))?;
    if input.by_name("package.json").is_err() {
        return Err(Error::bad("模板 ZIP 根目录必须包含 package.json"));
    }
    let mut zip = ZipWriter::new(Cursor::new(vec![]));
    for i in 0..input.len() {
        let entry = input
            .by_index(i)
            .map_err(|_| Error::bad("无法读取模板文件"))?;
        let name = entry.name();
        if entry.is_dir()
            || name.starts_with("content/")
            || name.starts_with("public/")
            || files.contains_key(name)
        {
            continue;
        }
        if !portable(name)
            || entry.is_symlink()
            || name.split('/').any(|part| {
                part.starts_with(".env") || matches!(part, ".git" | ".next" | "node_modules")
            })
        {
            return Err(Error::bad("静态模板含非法路径或本机配置"));
        }
        zip.raw_copy_file(entry)
            .map_err(|_| Error::bad("模板文件合并失败"))?;
    }
    for (name, data) in files {
        zip.start_file(name, SimpleFileOptions::default())
            .map_err(|_| Error::bad("无法合并站点包"))?;
        zip.write_all(&data)
            .map_err(|_| Error::bad("无法写入站点包"))?;
    }
    Ok(zip
        .finish()
        .map_err(|_| Error::bad("无法生成项目包"))?
        .into_inner())
}

#[derive(Default, Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Report {
    pub ok: bool,
    pub added: usize,
    pub updated: usize,
    pub skipped: usize,
    pub conflicts: usize,
    pub articles: usize,
    pub pages: usize,
    pub friends: usize,
    pub warnings: Vec<String>,
    pub snapshot: String,
    pub changes: Vec<Value>,
    pub unlisted: Vec<String>,
    pub existing_unlisted: Vec<String>,
    pub ignored_files: Vec<String>,
    pub unknown_categories: std::collections::BTreeSet<String>,
    pub categories: Vec<Value>,
}

fn body<'a>(files: &'a Files, article: &Value) -> Result<&'a str> {
    let path = article_path(field(article, "contentPath"))?;
    let data = files
        .get(&path)
        .ok_or_else(|| Error::bad(format!("缺少正文文件：{path}")))?;
    std::str::from_utf8(data).map_err(|_| Error::bad(format!("正文不是 UTF-8：{path}")))
}

mod merge;
mod report;
pub use merge::{Decisions, split};
pub use report::export;
#[cfg(test)]
mod tests;

pub(crate) async fn rebuild(conn: &mut AnyConnection, files: &Files, doc: &Value) -> Result<()> {
    crate::pages::validate(doc)?;
    sqlx::query("DELETE FROM cms_pages")
        .execute(&mut *conn)
        .await?;
    sqlx::query("DELETE FROM cms_media")
        .execute(&mut *conn)
        .await?;
    let settings = document(files, SETTINGS)?;
    let site = crate::publication::media_base(&settings);
    let base = site.as_ref();
    db::config_images(conn, SETTINGS, &settings, base).await?;
    db::config_images(conn, FRIENDS, &document(files, FRIENDS)?, base).await?;
    if let Some(about) = files.get(ABOUT) {
        let text = std::str::from_utf8(about)
            .map_err(|_| Error::bad("content/about.md 需要使用 UTF-8 编码"))?;
        db::index_about(conn, text, base).await?;
    }
    sqlx::query("DELETE FROM cms_ranking")
        .execute(&mut *conn)
        .await?;
    sqlx::query("DELETE FROM cms_tags")
        .execute(&mut *conn)
        .await?;
    sqlx::query("DELETE FROM cms_routes")
        .execute(&mut *conn)
        .await?;
    // Recover even if an older database lost its parent table before the
    // foreign keys could cascade. These three indexes are derived below.
    for statement in [
        "DELETE FROM cms_list_meta",
        "DELETE FROM cms_search_text",
        "DELETE FROM cms_series",
    ] {
        sqlx::query(statement).execute(&mut *conn).await?;
    }
    sqlx::query("DELETE FROM cms_articles")
        .execute(&mut *conn)
        .await?;
    for (pos, m) in articles(doc)?.iter().enumerate() {
        db::index(conn, m, body(files, m)?, pos, base).await?;
    }
    for m in crate::pages::items(doc)? {
        crate::pages::index(conn, m, body(files, m)?, base).await?;
    }
    Ok(())
}

pub async fn import(
    pool: &AnyPool,
    store: &MediaStore,
    incoming: Files,
    dry_run: bool,
    first_start: bool,
) -> Result<Report> {
    reviewed_import(
        pool,
        store,
        incoming,
        dry_run,
        first_start,
        Decisions::default(),
    )
    .await
}

// The DB only holds path markers for media. Never treat a marker as the
// contents of a real file, either in a conflict comparison or in a ZIP.
async fn load_images(
    conn: &mut AnyConnection,
    store: &MediaStore,
    files: &mut Files,
    select: impl Fn(&str) -> bool,
) -> Result<()> {
    for (path, bytes) in files {
        if path.starts_with("public/") && select(path) {
            *bytes = store
                .read(conn, path)
                .await
                .map_err(|e| Error(e.0, format!("{path}：{}", e.1)))?
                .ok_or_else(|| Error::bad(format!("找不到媒体原件，请检查媒体目录：{path}")))?;
        }
    }
    Ok(())
}

async fn import_sources(
    conn: &mut AnyConnection,
    store: &MediaStore,
    incoming: &Files,
    move_reserved: bool,
) -> Result<Files> {
    let images = incoming
        .keys()
        .filter(|p| p.starts_with("public/"))
        .map(|path| normal(path))
        .collect::<HashSet<_>>();
    // The preview and confirmation share one snapshot. Read possible
    // destinations in both passes so re-importing unchanged bytes is safe.
    let relocated = incoming
        .keys()
        .filter(|path| path.starts_with("public/") && crate::media::reserved_route(path))
        .map(|path| normal(&format!("public/images/{}", &path["public/".len()..])))
        .collect::<HashSet<_>>();
    let mut current = db::all_files(conn).await?;
    // An import must not hijack a URL already handed out for another file.
    if !images.is_empty() {
        let aliases: Vec<Vec<u8>> = sqlx::query_scalar("SELECT alias_path FROM cms_media_aliases")
            .fetch_all(&mut *conn)
            .await?;
        for bytes in aliases {
            let path = String::from_utf8_lossy(&bytes);
            let key = normal(&path);
            if images.contains(&key) || (move_reserved && relocated.contains(&key)) {
                return Err(Error::conflict(format!(
                    "媒体路径已用于旧链接跳转，请更名或取消导入媒体：{path}"
                )));
            }
        }
    }
    load_images(conn, store, &mut current, |path| {
        let key = normal(path);
        images.contains(&key) || relocated.contains(&key)
    })
    .await?;
    Ok(current)
}

pub async fn reviewed_import(
    pool: &AnyPool,
    store: &MediaStore,
    incoming: Files,
    dry_run: bool,
    first_start: bool,
    options: Decisions,
) -> Result<Report> {
    // Bound this request, not the size of the library accumulated over time.
    if incoming.len() > COUNT_LIMIT || incoming.values().map(Vec::len).sum::<usize>() > LIMIT {
        return Err(Error::bad("站点包超过 5,000 个文件或解压后超过 128 MiB"));
    }
    let mut conn = pool.begin().await?;
    if !dry_run {
        db::lock(&mut conn).await?;
    }
    if first_start {
        // Recheck under the write lock before looking up media. A partial
        // restore may have lost every file but retained drafts or indexes.
        let allowed = if options.includes("media") {
            db::site_state(&mut conn).await? == db::SiteState::Empty
        } else {
            db::can_initialize(&mut conn).await?
        };
        if !allowed {
            conn.rollback().await?;
            return Ok(Report::default());
        }
    }
    let current = if options.includes("media") {
        import_sources(&mut conn, store, &incoming, options.move_reserved_media).await?
    } else {
        db::all_files(&mut conn).await?
    };
    let prior: Option<Vec<u8>> =
        sqlx::query_scalar("SELECT payload FROM cms_options WHERE opt_key='migration'")
            .fetch_optional(&mut *conn)
            .await?;
    let mut history: merge::History = prior
        .as_deref()
        .map(serde_json::from_slice)
        .transpose()?
        .unwrap_or_default();
    let mut incoming = incoming;
    if current.contains_key(SETTINGS) {
        let links = crate::workspace::media_references::aliases(
            &mut conn,
            &document(&current, SETTINGS)?,
            std::env::var("CMS_SITE_URL").ok().as_deref(),
        )
        .await?;
        crate::workspace::media_references::rewrite_files(&mut incoming, &links)?;
    }
    let (report, merged, doc) = merge::prepare(&current, &incoming, &mut history, &options)?;
    if dry_run || !report.ok {
        conn.rollback().await?;
        if !dry_run && !report.ok {
            return Err(Error::conflict(report.warnings.join(" / ")));
        }
        return Ok(report);
    }
    let next = serde_json::to_vec(&history)?;
    if prior.as_ref() == Some(&next) && current == merged {
        conn.rollback().await?;
        return Ok(report);
    }
    // Imports can replace an item and later restore its exact bytes, including
    // updatedAt. Keep earlier editor tokens stale across that round trip. An
    // unchanged item (or a private revision) must survive an unrelated import.
    for change in &report.changes {
        if change["status"] == "update"
            && let Some((kind @ ("article" | "page"), id)) = field(change, "key").split_once(':')
        {
            crate::workspace::edit_version::advance(&mut conn, kind, id).await?;
        }
    }
    for path in [SETTINGS, FRIENDS, ABOUT] {
        if current.contains_key(path) && current.get(path) != merged.get(path) {
            crate::workspace::edit_version::advance(&mut conn, "form", path).await?;
        }
    }
    sqlx::query("DELETE FROM cms_options WHERE opt_key='migration'")
        .execute(&mut *conn)
        .await?;
    sqlx::query("INSERT INTO cms_options(opt_key,payload) VALUES ('migration',?)")
        .bind(next)
        .execute(&mut *conn)
        .await?;
    for name in current.keys().filter(|k| !merged.contains_key(*k)) {
        db::remove_file(&mut conn, name).await?;
    }
    let mut pending = Vec::new();
    for (name, bytes) in &merged {
        if current.get(name) == Some(bytes) {
            continue;
        }
        if name.starts_with("public/") {
            if current.contains_key(name) {
                return Err(Error::conflict(format!("导入不能覆盖已有媒体：{name}")));
            }
            pending.push(store.save(&mut conn, name, bytes).await?);
        } else {
            db::save(&mut conn, name, bytes).await?;
        }
    }
    rebuild(&mut conn, &merged, &doc).await?;
    // Once COMMIT is sent a connection error does not prove a rollback.
    for file in pending {
        file.keep();
    }
    conn.commit().await?;
    Ok(report)
}

pub async fn reindex(pool: &AnyPool) -> Result<usize> {
    let mut conn = pool.begin().await?;
    db::lock(&mut conn).await?;
    let files = db::all_files(&mut conn).await?;
    let mut doc = document(&files, DOC)?;
    // Older taxonomy operations inserted explicit nulls into unrelated records.
    // Preserve the exact input for recovery. No other malformed data is coerced.
    let mut repaired = 0;
    if let Some(items) = doc.get_mut("articles").and_then(Value::as_array_mut) {
        for item in items {
            if item.get("tags").is_some_and(Value::is_null) {
                item.as_object_mut().unwrap().remove("tags");
                repaired += 1;
            }
        }
    }
    if repaired > 0 {
        sqlx::query("INSERT INTO cms_options(opt_key,payload) VALUES(?,?)")
            .bind(format!("backup:tags:{}", db::new_version()))
            .bind(&files[DOC])
            .execute(&mut *conn)
            .await?;
        db::save(&mut conn, DOC, &yaml(&doc)?).await?;
    } else {
        db::manifest::checkpoint(&mut conn, &files[DOC]).await?;
    }
    let entries = articles(&doc)?;
    check_routing(entries)?;
    rebuild(&mut conn, &files, &doc).await?;
    conn.commit().await?;
    Ok(entries.len())
}
