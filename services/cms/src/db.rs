use crate::{
    app::{Error, Result},
    site::*,
};
use chrono::Utc;
use serde_json::{Value, json};
use sqlx::{Any, AnyConnection, AnyPool, QueryBuilder, Row, any::AnyPoolOptions};
use tokio::time::Duration;
use uuid::Uuid;

#[path = "manifest.rs"]
pub mod manifest;
#[path = "search.rs"]
mod search;
#[cfg(test)]
mod tests;

const INDEX_VERSION: u32 = 6;

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum SiteState {
    Empty,
    MediaOnly,
    Installed,
}

// All supported installs commit the three source documents together. If a
// restore lost any of them, seeding could replace surviving indexes or bind
// old drafts to unrelated demo articles. Leave the database for recovery.
pub(crate) async fn site_state(conn: &mut AnyConnection) -> Result<SiteState> {
    let configs: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM cms_files WHERE path_hash IN (?,?,?)")
            .bind(hash(SETTINGS))
            .bind(hash(DOC))
            .bind(hash(FRIENDS))
            .fetch_one(&mut *conn)
            .await?;
    if configs == 3 {
        return Ok(SiteState::Installed);
    }
    let state: i64 = sqlx::query_scalar(
        "SELECT CASE
           WHEN EXISTS (SELECT 1 FROM cms_files f LEFT JOIN cms_media_files m
                        ON f.path_hash=m.path_hash WHERE m.path_hash IS NULL)
             OR EXISTS (SELECT 1 FROM cms_media_files m LEFT JOIN cms_files f
                        ON f.path_hash=m.path_hash WHERE f.path_hash IS NULL)
             OR EXISTS (SELECT 1 FROM cms_media_aliases a LEFT JOIN cms_media_files m
                        ON a.target_hash=m.path_hash WHERE m.path_hash IS NULL)
             OR EXISTS (SELECT 1 FROM cms_articles)
             OR EXISTS (SELECT 1 FROM cms_pages)
             OR EXISTS (SELECT 1 FROM cms_routes)
             OR EXISTS (SELECT 1 FROM cms_ranking)
             OR EXISTS (SELECT 1 FROM cms_search_text)
             OR EXISTS (SELECT 1 FROM cms_list_meta)
             OR EXISTS (SELECT 1 FROM cms_series)
             OR EXISTS (SELECT 1 FROM cms_tags)
             OR EXISTS (SELECT 1 FROM cms_manifest_edits)
             OR EXISTS (SELECT 1 FROM cms_drafts)
             OR EXISTS (SELECT 1 FROM cms_media)
             OR EXISTS (SELECT 1 FROM cms_options WHERE opt_key='migration')
             THEN 2
           WHEN EXISTS (SELECT 1 FROM cms_files) THEN 1
           ELSE 0 END",
    )
    .fetch_one(conn)
    .await?;
    match (configs, state) {
        (0, 0) => Ok(SiteState::Empty),
        (0, 1) => Ok(SiteState::MediaOnly),
        _ => Err(Error::conflict(
            "检测到不完整的站点数据，已停止初始化。请核对数据库地址并从同一份完整备份恢复站点文件和索引。",
        )),
    }
}

// Called with the site write lock held, only for an explicit blank install.
pub(crate) async fn can_initialize(conn: &mut AnyConnection) -> Result<bool> {
    match site_state(conn).await? {
        SiteState::Empty => Ok(true),
        SiteState::Installed => Ok(false),
        SiteState::MediaOnly => {
            let paths: Vec<Vec<u8>> = sqlx::query_scalar(
                "SELECT source_path FROM cms_files UNION ALL SELECT alias_path FROM cms_media_aliases",
            )
            .fetch_all(conn)
            .await?;
            for raw in paths {
                let path = std::str::from_utf8(&raw).map_err(|_| Error::bad("媒体路径无效"))?;
                if !path.starts_with("public/") || normal(path) == "public/favicon.ico" {
                    return Err(Error::conflict(
                        "现有文件或旧址可能被空站默认图标公开，请先核对媒体并导入经确认的站点设置。",
                    ));
                }
            }
            Ok(true)
        }
    }
}

// Use the driver's decoded path, including relative URLs and escaped filenames.
// Explicit mode=rw is an opt-out from creating a missing database.
async fn prepare_sqlite(options: &mut sqlx::any::AnyConnectOptions) -> Result<bool> {
    let url = &mut options.database_url;
    let mut mode = None;
    for (key, value) in url.query_pairs() {
        match key.as_ref() {
            "mode" => {
                if mode.replace(value.into_owned()).is_some() {
                    return Err(Error::bad("SQLite 地址中只能指定一次 mode"));
                }
            }
            "immutable" if matches!(value.as_ref(), "1" | "true") => {
                return Err(Error::bad(
                    "CMS 需要可写的 SQLite 数据库，请移除 immutable 选项",
                ));
            }
            _ => {}
        }
    }
    if mode.as_deref() == Some("ro") {
        return Err(Error::bad("CMS 需要可写的 SQLite 数据库，请检查 mode=ro"));
    }
    if mode.as_deref() == Some("memory")
        || matches!(
            url.as_str().split('?').next(),
            Some("sqlite::memory:" | "sqlite://:memory:")
        )
    {
        return Ok(true);
    }
    if mode.is_none() {
        url.query_pairs_mut().append_pair("mode", "rwc");
    }
    let sqlite = sqlx::sqlite::SqliteConnectOptions::try_from(&*options)?;
    let file = sqlite.get_filename();
    if file.as_os_str().is_empty() || file.is_dir() {
        return Err(Error::bad(
            "SQLite 地址须指向数据库文件，不能是空路径或目录",
        ));
    }
    if mode.as_deref() != Some("rw")
        && let Some(parent) = file.parent().filter(|p| !p.as_os_str().is_empty())
    {
        tokio::fs::create_dir_all(parent).await.map_err(|error| {
            Error::bad(format!(
                "无法创建 SQLite 数据目录 {}，请检查路径和写入权限。{error}",
                parent.display()
            ))
        })?;
    }
    Ok(false)
}

// SQLx Any maps MySQL LONGTEXT and LONGBLOB to bytes. Keep source and index
// payloads binary on both engines. Fixed ASCII keys avoid collation differences.
pub async fn open(url: &str) -> Result<AnyPool> {
    sqlx::any::install_default_drivers();
    let sqlite = url.starts_with("sqlite:");
    if !sqlite && !url.starts_with("mysql://") {
        return Err(Error::bad("DATABASE_URL 只支持 SQLite 或 MySQL"));
    }
    let mut options = url.parse()?;
    let memory = sqlite && prepare_sqlite(&mut options).await?;
    let pool = AnyPoolOptions::new()
        .max_connections(if memory { 1 } else { 8 })
        .acquire_timeout(Duration::from_secs(8))
        .after_connect(move |conn, _| {
            Box::pin(async move {
                if sqlite {
                    sqlx::query("PRAGMA foreign_keys=ON")
                        .execute(&mut *conn)
                        .await?;
                    sqlx::query("PRAGMA busy_timeout=5000")
                        .execute(&mut *conn)
                        .await?;
                }
                Ok(())
            })
        })
        .connect_with(options)
        .await?;
    let blob = if sqlite { "BLOB" } else { "LONGBLOB" };
    let suffix = if sqlite {
        ""
    } else {
        " ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin"
    };
    for (name, columns) in [
        (
            "cms_revision",
            "singleton BIGINT PRIMARY KEY, revision VARCHAR(36) NOT NULL",
        ),
        (
            "cms_files",
            "path_hash CHAR(64) PRIMARY KEY, source_path DATA NOT NULL, payload DATA NOT NULL",
        ),
        (
            "cms_manifest_edits",
            "item_key CHAR(64) PRIMARY KEY, path_hash CHAR(64) NOT NULL, pos BIGINT NOT NULL UNIQUE, meta DATA NOT NULL, FOREIGN KEY(path_hash) REFERENCES cms_files(path_hash) ON DELETE CASCADE",
        ),
        (
            "cms_media_files",
            "path_hash CHAR(64) PRIMARY KEY, file_key VARCHAR(40) NOT NULL, file_size BIGINT NOT NULL, FOREIGN KEY(path_hash) REFERENCES cms_files(path_hash) ON DELETE CASCADE",
        ),
        (
            "cms_media_integrity",
            "path_hash CHAR(64) PRIMARY KEY, digest CHAR(64) NOT NULL, FOREIGN KEY(path_hash) REFERENCES cms_media_files(path_hash) ON DELETE CASCADE",
        ),
        (
            "cms_media_cleanup",
            "file_key VARCHAR(40) PRIMARY KEY, payload DATA NOT NULL, attempts BIGINT NOT NULL",
        ),
        (
            "cms_media_names",
            "path_hash CHAR(64) PRIMARY KEY, display_name DATA NOT NULL, FOREIGN KEY(path_hash) REFERENCES cms_media_files(path_hash) ON DELETE CASCADE",
        ),
        (
            "cms_media_aliases",
            "alias_hash CHAR(64) PRIMARY KEY, alias_path DATA NOT NULL, target_hash CHAR(64) NOT NULL, FOREIGN KEY(target_hash) REFERENCES cms_media_files(path_hash) ON DELETE CASCADE",
        ),
        (
            "cms_media_s3",
            "path_hash CHAR(64) PRIMARY KEY, profile_id CHAR(36) NOT NULL, content_hash CHAR(64) NOT NULL, FOREIGN KEY(path_hash) REFERENCES cms_media_files(path_hash) ON DELETE CASCADE",
        ),
        (
            "cms_articles",
            "item_key CHAR(64) PRIMARY KEY, meta DATA NOT NULL, card DATA NOT NULL, pub_ms BIGINT NOT NULL, pos BIGINT NOT NULL, is_draft BIGINT NOT NULL, is_pinned BIGINT NOT NULL, is_featured BIGINT NOT NULL, category_key CHAR(64) NOT NULL, tag_keys DATA NOT NULL, search_doc DATA NOT NULL",
        ),
        (
            "cms_routes",
            "route_key CHAR(64) PRIMARY KEY, item_key CHAR(64) NOT NULL",
        ),
        (
            "cms_media",
            "asset_key CHAR(64) NOT NULL, owner_key CHAR(64) NOT NULL, visible_ms BIGINT NOT NULL, PRIMARY KEY(asset_key,owner_key)",
        ),
        (
            "cms_tags",
            "tag_key CHAR(64) NOT NULL, item_key CHAR(64) NOT NULL, PRIMARY KEY(tag_key,item_key)",
        ),
        (
            "cms_list_meta",
            "item_key CHAR(64) PRIMARY KEY, category_id DATA NOT NULL, labels DATA NOT NULL, archive DATA NOT NULL, FOREIGN KEY(item_key) REFERENCES cms_articles(item_key) ON DELETE CASCADE",
        ),
        (
            "cms_series",
            "item_key CHAR(64) PRIMARY KEY, series_key CHAR(64) NOT NULL, series_order BIGINT NOT NULL, FOREIGN KEY(item_key) REFERENCES cms_articles(item_key) ON DELETE CASCADE",
        ),
        (
            "cms_ranking",
            "rank_key CHAR(64) PRIMARY KEY, modified_ms BIGINT NOT NULL, title_doc DATA NOT NULL, slug_doc DATA NOT NULL, excerpt_doc DATA NOT NULL",
        ),
        (
            "cms_search_text",
            "doc_key CHAR(64) PRIMARY KEY, plain_text DATA NOT NULL, FOREIGN KEY(doc_key) REFERENCES cms_articles(item_key) ON DELETE CASCADE",
        ),
        (
            "cms_pages",
            "item_key CHAR(64) PRIMARY KEY, slug_key CHAR(64) NOT NULL UNIQUE, meta DATA NOT NULL, visible_ms BIGINT NOT NULL",
        ),
        (
            "cms_drafts",
            "item_key CHAR(64) PRIMARY KEY, payload DATA NOT NULL",
        ),
        (
            "cms_options",
            "opt_key VARCHAR(80) PRIMARY KEY, payload DATA NOT NULL",
        ),
    ] {
        let sql = format!(
            "CREATE TABLE IF NOT EXISTS {name} ({}){suffix}",
            columns.replace("DATA", blob)
        );
        sqlx::query(&sql).execute(&pool).await?;
    }
    // The first S3 schema predated content hashes. Even a local preview joins
    // this table, so upgrade it before indexing or serving any files.
    let has_hash = if sqlite {
        "SELECT COUNT(*) FROM pragma_table_info('cms_media_s3') WHERE name='content_hash'"
    } else {
        "SELECT COUNT(*) FROM information_schema.columns WHERE table_schema=DATABASE() AND table_name='cms_media_s3' AND column_name='content_hash'"
    };
    if sqlx::query_scalar::<_, i64>(has_hash).fetch_one(&pool).await? == 0
        && let Err(error) = sqlx::query("ALTER TABLE cms_media_s3 ADD COLUMN content_hash CHAR(64) NULL")
            .execute(&pool).await
        // A second API replica may have completed the same upgrade.
        && sqlx::query_scalar::<_, i64>(has_hash).fetch_one(&pool).await? == 0
    {
        return Err(error.into());
    }
    for (table, index, cols) in [
        ("cms_articles", "cms_pub_date", "is_draft,pub_ms,pos"),
        (
            "cms_articles",
            "cms_home_order",
            "is_draft,is_pinned DESC,pub_ms DESC,pos,item_key",
        ),
        (
            "cms_articles",
            "cms_cat_date",
            "category_key,is_draft,pub_ms,pos",
        ),
        ("cms_tags", "cms_tag_item", "item_key"),
        ("cms_series", "cms_series_order", "series_key,series_order"),
        ("cms_routes", "cms_route_item", "item_key"),
        ("cms_media", "cms_media_owner", "owner_key"),
        ("cms_media_aliases", "cms_alias_target", "target_hash"),
        ("cms_ranking", "cms_modified", "modified_ms"),
    ] {
        let guard = if sqlite { "IF NOT EXISTS " } else { "" };
        let sql = format!("CREATE INDEX {guard}{index} ON {table} ({cols})");
        if let Err(err) = sqlx::query(&sql).execute(&pool).await {
            if !sqlite
                && err
                    .as_database_error()
                    .and_then(|e| e.try_downcast_ref::<sqlx::mysql::MySqlDatabaseError>())
                    .is_some_and(|e| e.number() == 1061)
            {
                continue;
            }
            return Err(err.into());
        }
    }
    let insert = if sqlite {
        "INSERT OR IGNORE"
    } else {
        "INSERT IGNORE"
    };
    let sql = format!("{insert} INTO cms_revision (singleton,revision) VALUES (1,?)");
    sqlx::query(&sql).bind(new_version()).execute(&pool).await?;
    // Inspect one committed snapshot. In particular, do not read a manifest
    // before another replica's write and its per-item edits after that write.
    let mut tx = pool.begin().await?;
    let installed = site_state(&mut tx).await? == SiteState::Installed;
    let index_schema = format!(
        "{INDEX_VERSION}:{}",
        std::env::var("CMS_SITE_URL").unwrap_or_default()
    );
    let schema: Option<Vec<u8>> =
        sqlx::query_scalar("SELECT payload FROM cms_options WHERE opt_key='index_schema'")
            .fetch_optional(&mut *tx)
            .await?;
    if schema
        .as_deref()
        .and_then(|raw| std::str::from_utf8(raw).ok())
        .and_then(|value| value.split(':').next()?.parse::<u32>().ok())
        .is_some_and(|version| version > INDEX_VERSION)
    {
        return Err(Error::conflict(
            "数据库索引由更新版本创建，请使用匹配的 API 或在完整备份的副本上回退。",
        ));
    }
    let upgrade = schema.as_deref() != Some(index_schema.as_bytes());
    let rebuild = installed && (upgrade || !indexes_complete(&mut tx).await?);
    tx.commit().await?;
    if rebuild {
        crate::package::reindex(&pool).await?;
    }
    // A failed rebuild must leave the old marker so startup will retry.
    if upgrade {
        sqlx::query("REPLACE INTO cms_options(opt_key,payload) VALUES('index_schema',?)")
            .bind(index_schema.as_bytes())
            .execute(&pool)
            .await?;
    }
    crate::community::init(&pool).await?;
    Ok(pool)
}

async fn indexes_complete(conn: &mut AnyConnection) -> Result<bool> {
    let doc = config(conn, DOC).await?;
    if !crate::readiness::indexes(conn, &doc).await? {
        return Ok(false);
    }
    // Site and about indexes include an empty-path marker even without images.
    let (config_markers, about_file, about_marker): (i64, i64, i64) = sqlx::query_as(
        "SELECT
            (SELECT COUNT(*) FROM cms_media WHERE asset_key=? AND owner_key IN ('settings','friends')),
            (SELECT COUNT(*) FROM cms_files WHERE path_hash=?),
            (SELECT COUNT(*) FROM cms_media WHERE owner_key='about' AND asset_key=?)",
    )
    .bind(hash(""))
    .bind(hash(ABOUT))
    .bind(hash(""))
    .fetch_one(conn)
    .await?;
    Ok(config_markers == 2 && about_file == about_marker)
}

pub fn new_version() -> String {
    Uuid::new_v4().to_string()
}

pub async fn revision(conn: &mut AnyConnection) -> Result<String> {
    Ok(
        sqlx::query_scalar("SELECT revision FROM cms_revision WHERE singleton=1")
            .fetch_one(conn)
            .await?,
    )
}

// Serialize competing writes before reading the current manifest. The version
// and indexes commit in the same transaction, including multi-instance writes.
pub async fn lock(conn: &mut AnyConnection) -> Result<()> {
    sqlx::query("UPDATE cms_revision SET revision=? WHERE singleton=1")
        .bind(new_version())
        .execute(conn)
        .await?;
    Ok(())
}

pub async fn file(conn: &mut AnyConnection, path: &str) -> Result<Option<Vec<u8>>> {
    let mut raw = snapshot(conn, path).await?;
    if path == DOC
        && let Some(ref mut bytes) = raw
    {
        manifest::materialize(conn, bytes).await?;
    }
    Ok(raw)
}

async fn snapshot(conn: &mut AnyConnection, path: &str) -> Result<Option<Vec<u8>>> {
    Ok(
        sqlx::query_scalar("SELECT payload FROM cms_files WHERE path_hash=?")
            .bind(hash(path))
            .fetch_optional(conn)
            .await?,
    )
}

pub async fn config(conn: &mut AnyConnection, path: &str) -> Result<Value> {
    let raw = snapshot(conn, path)
        .await?
        .ok_or_else(|| Error::bad(format!("缺少 {path}，请先导入站点包")))?;
    if path == DOC {
        return manifest::value(conn, &raw).await;
    }
    serde_yaml_ng::from_slice(&raw).map_err(|_| Error::bad(format!("{path} 格式不正确")))
}

pub async fn remove_file(conn: &mut AnyConnection, path: &str) -> Result<()> {
    sqlx::query("DELETE FROM cms_files WHERE path_hash=?")
        .bind(hash(path))
        .execute(conn)
        .await?;
    Ok(())
}

pub async fn save(conn: &mut AnyConnection, path: &str, raw: &[u8]) -> Result<()> {
    remove_file(conn, path).await?;
    sqlx::query("INSERT INTO cms_files (path_hash,source_path,payload) VALUES (?,?,?)")
        .bind(hash(path))
        .bind(path.as_bytes())
        .bind(raw)
        .execute(conn)
        .await?;
    Ok(())
}

pub async fn all_files(conn: &mut AnyConnection) -> Result<Files> {
    let mut all = Files::new();
    for row in sqlx::query("SELECT source_path,payload FROM cms_files")
        .fetch_all(&mut *conn)
        .await?
    {
        let name = String::from_utf8(row.try_get::<Vec<u8>, _>(0)?)
            .map_err(|_| Error::bad("路径不是 UTF-8"))?;
        all.insert(name, row.try_get(1)?);
    }
    if let Some(doc) = all.get_mut(DOC) {
        manifest::materialize(conn, doc).await?;
    }
    Ok(all)
}

pub async fn remove_index(conn: &mut AnyConnection, id: &str) -> Result<()> {
    for q in [
        "DELETE FROM cms_routes WHERE item_key=?",
        "DELETE FROM cms_media WHERE owner_key=?",
        "DELETE FROM cms_tags WHERE item_key=?",
        "DELETE FROM cms_ranking WHERE rank_key=?",
        "DELETE FROM cms_articles WHERE item_key=?",
    ] {
        sqlx::query(q).bind(hash(id)).execute(&mut *conn).await?;
    }
    Ok(())
}

pub(crate) async fn references(
    conn: &mut AnyConnection,
    owner: &str,
    paths: std::collections::HashSet<String>,
    time: i64,
) -> Result<()> {
    let mut seen = std::collections::HashSet::new();
    for path in paths {
        let key = hash(&path);
        let target: Option<String> =
            sqlx::query_scalar("SELECT target_hash FROM cms_media_aliases WHERE alias_hash=?")
                .bind(&key)
                .fetch_optional(&mut *conn)
                .await?;
        let resolved = target.unwrap_or(key);
        if !seen.insert(resolved.clone()) {
            continue;
        }
        sqlx::query("INSERT INTO cms_media(asset_key,owner_key,visible_ms) VALUES(?,?,?)")
            .bind(resolved)
            .bind(owner)
            .bind(time)
            .execute(&mut *conn)
            .await?;
    }
    Ok(())
}
pub async fn config_images(
    conn: &mut AnyConnection,
    k: &str,
    value: &Value,
    base: Option<&url::Url>,
) -> Result<()> {
    let owner = if k == SETTINGS { "settings" } else { "friends" };
    sqlx::query("DELETE FROM cms_media WHERE owner_key=?")
        .bind(owner)
        .execute(&mut *conn)
        .await?;
    let mut paths = crate::publication::site_images(k, value, base);
    // The empty path marks a completed index even when a site has no local files.
    paths.insert(String::new());
    references(conn, owner, paths, 0).await
}
pub async fn index_about(
    conn: &mut AnyConnection,
    text: &str,
    base: Option<&url::Url>,
) -> Result<()> {
    let mut paths = crate::publication::article_images(&Value::Null, text, base);
    paths.insert(String::new());
    references(conn, "about", paths, 0).await
}
pub async fn index(
    conn: &mut AnyConnection,
    m: &Value,
    body: &str,
    pos: usize,
    base: Option<&url::Url>,
) -> Result<()> {
    let id = field(m, "id");
    let slug = field(m, "slug");
    let key = hash(id);
    if !is_draft(m) {
        references(
            conn,
            &key,
            crate::publication::article_images(m, body, base),
            date_ms(field(m, "publishedAt"))?,
        )
        .await?;
    }
    let card = summary(m, body);
    let tags: Vec<_> = card["tags"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(Value::as_str)
        .collect();
    let plain = search::text(body);
    let modified = m["updatedAt"]
        .as_str()
        .map(date_ms)
        .transpose()?
        .unwrap_or(date_ms(field(m, "publishedAt"))?);
    sqlx::query("INSERT INTO cms_ranking (rank_key,modified_ms,title_doc,slug_doc,excerpt_doc) VALUES (?,?,?,?,?)")
        .bind(&key).bind(modified)
        .bind(normal(field(m,"title")).into_bytes()).bind(normal(slug).into_bytes())
        .bind(normal(field(m,"excerpt")).into_bytes())
        .execute(&mut *conn).await?;
    sqlx::query("INSERT INTO cms_articles (item_key,meta,card,pub_ms,pos,is_draft,is_pinned,is_featured,category_key,tag_keys,search_doc) VALUES (?,?,?,?,?,?,?,?,?,?,?)")
        .bind(&key).bind(serde_json::to_vec(m)?).bind(serde_json::to_vec(&card)?)
        .bind(date_ms(field(m,"publishedAt"))?).bind(pos as i64)
        .bind(i64::from(is_draft(m))).bind(i64::from(m["pinned"]==true))
        .bind(i64::from(m["featured"]==true)).bind(hash(field(m,"categoryId")))
        .bind(normal(&tags.join("\n")).into_bytes()).bind(normal(&plain).into_bytes()).execute(&mut *conn).await?;
    let archive = json!({"slug":slug,"title":m["title"],"publishedAt":m["publishedAt"]});
    sqlx::query("INSERT INTO cms_list_meta (item_key,category_id,labels,archive) VALUES (?,?,?,?)")
        .bind(&key)
        .bind(field(m, "categoryId").as_bytes())
        .bind(serde_json::to_vec(&tags)?)
        .bind(serde_json::to_vec(&archive)?)
        .execute(&mut *conn)
        .await?;
    sqlx::query("INSERT INTO cms_search_text (doc_key,plain_text) VALUES (?,?)")
        .bind(&key)
        .bind(plain.into_bytes())
        .execute(&mut *conn)
        .await?;
    if let Some(name) = card["series"].as_str() {
        sqlx::query("INSERT INTO cms_series (item_key,series_key,series_order) VALUES (?,?,?)")
            .bind(&key)
            .bind(hash(name))
            .bind(card["seriesOrder"].as_i64().unwrap_or(i64::MAX))
            .execute(&mut *conn)
            .await?;
    }
    for route in std::iter::once(id).chain((id != slug).then_some(slug)) {
        sqlx::query("INSERT INTO cms_routes (route_key,item_key) VALUES (?,?)")
            .bind(hash(&normal(route)))
            .bind(&key)
            .execute(&mut *conn)
            .await?;
    }
    for k in tags
        .iter()
        .map(|t| hash(t))
        .collect::<std::collections::HashSet<_>>()
    {
        sqlx::query("INSERT INTO cms_tags (tag_key,item_key) VALUES (?,?)")
            .bind(k)
            .bind(&key)
            .execute(&mut *conn)
            .await?;
    }
    Ok(())
}

pub async fn find(conn: &mut AnyConnection, key: &str) -> Result<Value> {
    let bytes:Vec<u8>=sqlx::query_scalar("SELECT a.meta FROM cms_articles a INNER JOIN cms_routes r ON r.item_key=a.item_key WHERE r.route_key=?")
        .bind(hash(&normal(key))).fetch_optional(conn).await?.ok_or_else(Error::missing)?;
    Ok(serde_json::from_slice(&bytes)?)
}

fn filter<'a>(q: &mut QueryBuilder<'a, Any>, p: &List, admin: bool, now: i64) -> Result<()> {
    q.push(" FROM cms_articles");
    if p.sort == "updated" || !p.q.trim().is_empty() {
        q.push(" JOIN cms_ranking ON item_key=rank_key");
    }
    q.push(" WHERE 1=1");
    if p.sort == "updated" {
        q.push(" AND modified_ms>pub_ms");
    }
    match if admin {
        p.status.as_str()
    } else {
        "published"
    } {
        "published" => {
            q.push(" AND is_draft=0 AND pub_ms<=").push_bind(now);
        }
        "scheduled" => {
            q.push(" AND is_draft=0 AND pub_ms>").push_bind(now);
        }
        "draft" => {
            q.push(" AND is_draft=1");
        }
        "" | "all" => {}
        _ => return Err(Error::bad("不支持的发布状态")),
    }
    if !p.category.is_empty() {
        q.push(" AND category_key=").push_bind(hash(&p.category));
    }
    if !p.tag.is_empty() {
        q.push(" AND item_key IN (SELECT item_key FROM cms_tags WHERE tag_key=")
            .push_bind(hash(&p.tag))
            .push(")");
    }
    if !p.q.trim().is_empty() {
        let term = normal(p.q.trim()).into_bytes();
        q.push(" AND (");
        for (i, col) in [
            "title_doc",
            "slug_doc",
            "tag_keys",
            "excerpt_doc",
            "search_doc",
        ]
        .iter()
        .enumerate()
        {
            if i > 0 {
                q.push(" OR ");
            }
            q.push(format!("INSTR({col},"))
                .push_bind(term.clone())
                .push(")>0");
        }
        q.push(")");
    }
    if let Some(v) = p.featured {
        q.push(" AND is_featured=").push_bind(i64::from(v));
    }
    if let Some(v) = p.pinned {
        q.push(" AND is_pinned=").push_bind(i64::from(v));
    }
    Ok(())
}

pub async fn list(conn: &mut AnyConnection, p: &List, admin: bool) -> Result<Value> {
    list_rows(conn, p, admin, false).await
}

// Expose only the public projection and stripped text. Callers cannot override
// visibility, the sort order, or the maximum number of documents per request.
pub async fn search_index(conn: &mut AnyConnection, page: u32) -> Result<Value> {
    let p = List {
        page,
        page_size: 25,
        sort: "date".into(),
        ..Default::default()
    };
    list_rows(conn, &p, false, true).await
}

async fn list_rows(
    conn: &mut AnyConnection,
    p: &List,
    admin: bool,
    plain_text: bool,
) -> Result<Value> {
    let now = Utc::now().timestamp_millis();
    let page = p.page.max(1) as i64;
    let size = if p.page_size == 0 {
        10
    } else {
        p.page_size.min(1000)
    } as i64;
    let settings = public_settings(config(conn, SETTINGS).await?);
    let mut query = QueryBuilder::new("SELECT card");
    let term = normal(p.q.trim());
    if plain_text {
        query.push(",(SELECT plain_text FROM cms_search_text WHERE doc_key=item_key)");
    } else if !term.is_empty() {
        // Count matches during the substring scan and read plain text only for
        // matching records. Preserve the same Unicode and substring semantics.
        query.push(
            ",(SELECT plain_text FROM cms_search_text WHERE doc_key=item_key), COUNT(*) OVER()",
        );
    }
    filter(&mut query, p, admin, now)?;
    query.push(" ORDER BY ");
    match p.sort.as_str() {
        "relevance" if !p.q.trim().is_empty() => {
            let term = normal(p.q.trim()).into_bytes();
            query
                .push("(CASE WHEN title_doc=")
                .push_bind(term.clone())
                .push(" THEN 100 WHEN INSTR(title_doc,")
                .push_bind(term.clone())
                .push(")>0 THEN 40 ELSE 0 END");
            for (col, weight) in [
                ("slug_doc", 30),
                ("tag_keys", 20),
                ("excerpt_doc", 10),
                ("search_doc", 1),
            ] {
                query
                    .push(format!(" + CASE WHEN INSTR({col},"))
                    .push_bind(term.clone())
                    .push(format!(")>0 THEN {weight} ELSE 0 END"));
            }
            query.push(") DESC,");
        }
        "updated" => {
            query.push("modified_ms DESC,");
        }
        "date" | "relevance" => {}
        _ => {
            query.push("is_pinned DESC,");
        }
    }
    query
        .push("pub_ms DESC,pos ASC,item_key ASC LIMIT ")
        .push_bind(size)
        .push(" OFFSET ")
        .push_bind((page - 1) * size);
    let rows = query.build().fetch_all(&mut *conn).await?;
    let total: i64 = if !term.is_empty() && !rows.is_empty() {
        rows[0].try_get(2)?
    } else if rows.is_empty() && page == 1 {
        0
    } else {
        // Plain lists use their covering index. Out-of-range queries still
        // report a total so the reader can jump to the last search page.
        let mut count = QueryBuilder::new("SELECT COUNT(*)");
        filter(&mut count, p, admin, now)?;
        count.build_query_scalar().fetch_one(&mut *conn).await?
    };
    let mut result = vec![];
    for row in rows {
        let mut card: Value = serde_json::from_slice(&row.try_get::<Vec<u8>, _>(0)?)?;
        if plain_text || !term.is_empty() {
            let plain = row.try_get::<Vec<u8>, _>(1)?;
            let plain = std::str::from_utf8(&plain).map_err(|_| Error::bad("正文索引无效"))?;
            if plain_text {
                card["content"] = json!(plain);
            } else {
                card["snippet"] = json!(search::snippet(plain, field(&card, "excerpt"), &term));
            }
        }
        decorate(&mut card, &settings);
        result.push(card);
    }
    let mut page = json!({"page":page,"pageSize":size,"total":total,"items":result});
    if !admin && !p.tag.is_empty() && total > 0 {
        let mut all = QueryBuilder::new(
            "SELECT (SELECT labels FROM cms_list_meta m WHERE m.item_key=cms_articles.item_key)",
        );
        filter(&mut all, p, false, now)?;
        all.push(" ORDER BY pub_ms DESC,pos ASC");
        let cards: Vec<Vec<u8>> = all.build_query_scalar().fetch_all(&mut *conn).await?;
        let mut related = vec![];
        'posts: for row in cards {
            let names: Vec<Value> = serde_json::from_slice(&row)?;
            for tag in &names {
                if tag != &p.tag && !related.contains(tag) {
                    related.push(tag.clone());
                    if related.len() == 10 {
                        break 'posts;
                    }
                }
            }
        }
        page["relatedTags"] = Value::Array(related);
    }
    Ok(page)
}

/// Avoid loading excerpts, covers and every full card for the taxonomy and archive.
pub async fn archive(conn: &mut AnyConnection, now: i64) -> Result<Vec<Value>> {
    archive_rows(conn, now, false).await
}

// The compact archive contract stays unchanged unless a client needs to bind an
// export to an article identity. Both old and new databases already index this key.
pub async fn archive_rows(
    conn: &mut AnyConnection,
    now: i64,
    for_export: bool,
) -> Result<Vec<Value>> {
    let rows = sqlx::query(
        "SELECT archive, item_key FROM cms_list_meta JOIN cms_articles USING(item_key)
         WHERE is_draft=0 AND pub_ms<=? ORDER BY pub_ms DESC,pos ASC,item_key ASC",
    )
    .bind(now)
    .fetch_all(conn)
    .await?;
    rows.into_iter()
        .map(|row| {
            let mut item: Value = serde_json::from_slice(&row.try_get::<Vec<u8>, _>(0)?)?;
            if for_export {
                item["selectionKey"] = json!(row.try_get::<String, _>(1)?);
            }
            Ok(item)
        })
        .collect()
}

pub async fn category_counts(
    conn: &mut AnyConnection,
    now: i64,
) -> Result<(i64, std::collections::BTreeMap<String, i64>)> {
    let rows: Vec<(Vec<u8>, i64)> = sqlx::query_as("SELECT MIN(category_id), COUNT(*) FROM cms_list_meta JOIN cms_articles USING(item_key) WHERE is_draft=0 AND pub_ms<=? GROUP BY category_key")
        .bind(now).fetch_all(conn).await?;
    let mut counts = std::collections::BTreeMap::new();
    let mut total = 0;
    for (bytes, count) in rows {
        total += count;
        if !bytes.is_empty() {
            counts.insert(
                String::from_utf8(bytes).map_err(|_| Error::bad("分类索引无效"))?,
                count,
            );
        }
    }
    Ok((total, counts))
}

pub async fn tag_counts(conn: &mut AnyConnection, now: i64) -> Result<Vec<Value>> {
    let bytes: Vec<Vec<u8>>=sqlx::query_scalar("SELECT labels FROM cms_list_meta JOIN cms_articles USING(item_key) WHERE is_draft=0 AND pub_ms<=? AND LENGTH(labels)>2")
        .bind(now).fetch_all(conn).await?;
    let mut counts = std::collections::BTreeMap::<String, usize>::new();
    for row in bytes {
        for tag in serde_json::from_slice::<Vec<String>>(&row)? {
            *counts.entry(tag).or_default() += 1;
        }
    }
    let mut items: Vec<_> = counts.into_iter().collect();
    items.sort_by_key(|(_, count)| std::cmp::Reverse(*count));
    Ok(items
        .into_iter()
        .map(|(name, count)| json!({"name":name,"count":count}))
        .collect())
}

pub async fn cards(conn: &mut AnyConnection, now: i64) -> Result<Vec<Value>> {
    let bytes:Vec<Vec<u8>>=sqlx::query_scalar("SELECT card FROM cms_articles WHERE is_draft=0 AND pub_ms<=? ORDER BY pub_ms DESC,pos ASC,item_key ASC")
        .bind(now).fetch_all(conn).await?;
    bytes
        .into_iter()
        .map(|b| Ok(serde_json::from_slice(&b)?))
        .collect()
}

pub async fn reading_links(conn: &mut AnyConnection, article: &mut Value, now: i64) -> Result<()> {
    let key = hash(field(article, "id"));
    if let Some(name) = article["series"].as_str() {
        // The static reader uses the same ordering, including source order for ties.
        let rows: Vec<Vec<u8>> = sqlx::query_scalar(
            "SELECT m.archive FROM cms_series s JOIN cms_articles a ON s.item_key=a.item_key JOIN cms_list_meta m ON m.item_key=a.item_key
             WHERE s.series_key=? AND a.is_draft=0 AND a.pub_ms<=?
             ORDER BY s.series_order ASC,a.pub_ms ASC,a.pos ASC",
        )
        .bind(hash(name))
        .bind(now)
        .fetch_all(&mut *conn)
        .await?;
        let mut links = Vec::with_capacity(rows.len());
        for row in rows {
            let card: Value = serde_json::from_slice(&row)?;
            links.push(json!({"title":card["title"],"slug":card["slug"]}));
        }
        article["seriesLinks"] = Value::Array(links);
    }
    let pos: i64 = sqlx::query_scalar("SELECT pos FROM cms_articles WHERE item_key=?")
        .bind(&key)
        .fetch_one(&mut *conn)
        .await?;
    let timestamp = date_ms(field(article, "publishedAt"))?;
    for (name, condition) in [
        (
            "previous",
            "(pub_ms < ? OR (pub_ms=? AND pos>?)) ORDER BY pub_ms DESC,pos ASC",
        ),
        (
            "next",
            "(pub_ms > ? OR (pub_ms=? AND pos<?)) ORDER BY pub_ms ASC,pos DESC",
        ),
    ] {
        let sql = format!(
            "SELECT card FROM cms_articles WHERE is_draft=0 AND pub_ms<=? AND {condition} LIMIT 1"
        );
        let bytes: Option<Vec<u8>> = sqlx::query_scalar(&sql)
            .bind(now)
            .bind(timestamp)
            .bind(timestamp)
            .bind(pos)
            .fetch_optional(&mut *conn)
            .await?;
        article[name] = match bytes {
            Some(b) => serde_json::from_slice(&b)?,
            None => Value::Null,
        };
    }
    let mut related: Vec<Value> = Vec::new();
    if article["tags"]
        .as_array()
        .is_some_and(|tags| !tags.is_empty())
    {
        let bytes: Vec<Vec<u8>> = sqlx::query_scalar(
            "SELECT a.card FROM cms_articles a
            JOIN (SELECT t.item_key, COUNT(*) AS hits FROM cms_tags t
                  JOIN cms_tags m ON t.tag_key=m.tag_key
                  WHERE m.item_key=? AND t.item_key<>? GROUP BY t.item_key) candidates
            ON candidates.item_key=a.item_key
            WHERE a.is_draft=0 AND a.pub_ms<=?
            ORDER BY candidates.hits DESC,a.pub_ms DESC,a.pos ASC LIMIT 3",
        )
        .bind(&key)
        .bind(&key)
        .bind(now)
        .fetch_all(&mut *conn)
        .await?;
        for row in bytes {
            related.push(serde_json::from_slice(&row)?);
        }
    }
    if related.len() < 3 && !article["category"].is_null() {
        let bytes:Vec<Vec<u8>>=sqlx::query_scalar(
           "SELECT card FROM cms_articles WHERE category_key=? AND is_draft=0 AND pub_ms<=? AND item_key<>?
            ORDER BY pub_ms DESC,pos ASC LIMIT 3")
            .bind(hash(field(article,"categoryId"))).bind(now).bind(&key).fetch_all(conn).await?;
        for row in bytes {
            let other: Value = serde_json::from_slice(&row)?;
            if !related.iter().any(|item| item["id"] == other["id"]) {
                related.push(other);
            }
            if related.len() == 3 {
                break;
            }
        }
    }
    article["related"] = Value::Array(related);
    Ok(())
}
