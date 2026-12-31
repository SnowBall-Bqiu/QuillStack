use super::manifest::{self, Manifest, ensure, version};
use crate::{
    app::{Error, Result},
    db,
    site::{field, hash},
};
use chrono::Utc;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::{Any, AnyConnection, AnyPool, Transaction};
use std::collections::{BTreeMap, BTreeSet, VecDeque};

pub fn safe() -> bool {
    matches!(
        std::env::var("CMS_PLUGIN_SAFE_MODE").as_deref(),
        Ok("1" | "true")
    )
}

#[derive(Clone, Serialize, Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Plugin {
    pub manifest: Manifest,
    pub sha256: String,
    pub granted: Vec<String>,
    pub enabled: bool,
    pub installed: bool,
    pub paused: bool,
    pub priority: i32,
    #[serde(default)]
    pub edit_version: String,
    pub config: Value,
    pub storage: Value,
    pub rollback_version: Option<String>,
    pub last_error: String,
    pub failures: u32,
    pub last_duration_ms: u64,
    pub peak_memory_ki_b: usize,
    pub history: VecDeque<Value>,
    pub installed_at: String,
    pub runtime: Runtime,
}

#[derive(Clone, Serialize, Deserialize, Default, Debug)]
pub struct Runtime {
    pub observed: BTreeSet<String>,
    pub queue: VecDeque<Value>,
    pub version: u64,
    pub token: String,
    pub until: i64,
    pub next: i64,
}

pub type Registry = BTreeMap<String, Plugin>;

impl Plugin {
    pub fn settings_version(&self) -> &str {
        // Existing installations have no version until their first edit.
        if self.edit_version.is_empty() {
            &self.installed_at
        } else {
            &self.edit_version
        }
    }

    pub fn active(&self) -> bool {
        self.installed && self.enabled && !self.paused && !safe()
    }
    pub fn can(&self, p: &str) -> bool {
        self.manifest.has(p) && self.granted.iter().any(|k| k == p)
    }
    pub fn status(&self) -> Result<Value> {
        let mut value = serde_json::to_value(self)?;
        let map = value.as_object_mut().unwrap();
        map.remove("runtime");
        value["editVersion"] = json!(self.settings_version());
        value["queued"] = json!(self.runtime.queue.len());
        value["storageBytes"] = json!(storage_size(&self.storage)?);
        if self.active() && self.can("ui.admin") && self.manifest.entry.browser.is_some() {
            value["frameUrl"] = json!(format!(
                "/api/admin/plugins/{}/frame?v={}",
                self.manifest.id, self.manifest.version
            ));
        }
        Ok(value)
    }
    pub fn reset(&mut self) {
        self.enabled = false;
        self.paused = false;
        self.failures = 0;
        self.runtime = Runtime {
            version: self.runtime.version,
            ..Default::default()
        };
    }
}
pub fn storage_size(storage: &Value) -> Result<usize> {
    if storage.as_object().is_some_and(|m| m.is_empty()) {
        return Ok(0);
    }
    Ok(serde_json::to_vec(storage)?.len())
}
fn rename(value: &mut Value, keys: &BTreeMap<String, String>) -> Result<()> {
    let map = value
        .as_object_mut()
        .ok_or_else(|| Error::bad("迁移输入不是对象"))?;
    for (from, to) in keys {
        ensure(!map.contains_key(to), format!("迁移覆盖已有字段：{to}"))?;
        let v = map
            .remove(from)
            .ok_or_else(|| Error::bad(format!("迁移缺少原字段：{from}")))?;
        map.insert(to.clone(), v);
    }
    Ok(())
}
pub fn prepare(reg: &Registry, m: Manifest, sha256: String) -> Result<Plugin> {
    let old = reg.get(&m.id);
    ensure(
        old.is_some() || reg.len() < 32,
        "一个站点最多保留 32 个插件",
    )?;
    let mut config = json!({});
    let mut storage = json!({});
    let mut rollback = None;
    if let Some(prev) = old {
        ensure(
            prev.manifest.publisher == m.publisher,
            "发布者变更，需要独立插件标识",
        )?;
        ensure(
            !prev.installed || version(&m.version)? > version(&prev.manifest.version)?,
            "升级版本必须高于当前版本",
        )?;
        config = prev.config.clone();
        storage = prev.storage.clone();
        if prev.manifest.data_version != m.data_version {
            let migration = m
                .migration
                .as_ref()
                .filter(|v| v.from == prev.manifest.data_version)
                .ok_or_else(|| Error::bad("数据版本变化，需要逐版迁移方案"))?;
            rename(&mut config, &migration.rename_settings)?;
            rename(&mut storage, &migration.rename_storage)?;
        }
        if prev.installed {
            rollback = Some(prev.manifest.version.clone());
        }
    }
    ensure(
        storage_size(&storage)? <= m.limits.storage as usize * 1024,
        "现有数据超出新版存储配额",
    )?;
    let mut candidate = Plugin {
        edit_version: db::new_version(),
        config: m.config(&config)?,
        granted: m.permissions.clone(),
        manifest: m,
        sha256,
        enabled: old.is_some_and(|p| p.enabled),
        installed: true,
        paused: false,
        priority: old.map_or(0, |p| p.priority),
        rollback_version: rollback,
        storage,
        last_error: String::new(),
        failures: 0,
        last_duration_ms: 0,
        peak_memory_ki_b: 0,
        history: VecDeque::new(),
        installed_at: Utc::now().to_rfc3339(),
        runtime: old
            .map(|p| Runtime {
                token: String::new(),
                until: 0,
                ..p.runtime.clone()
            })
            .unwrap_or_default(),
    };
    // An update cannot retain handlers or permissions removed by the new manifest.
    candidate.runtime.queue.retain_mut(|event| {
        if let Some(c) = candidate
            .manifest
            .contributes
            .iter()
            .find(|c| c["point"] == event["event"])
        {
            event["handler"] = c["handler"].clone();
            true
        } else {
            false
        }
    });
    ensure(
        candidate.runtime.queue.len() <= candidate.manifest.limits.queue as usize + 1,
        "待处理事件超过新版队列上限，请稍后重试",
    )?;
    validate_links(reg, &candidate)?;
    Ok(candidate)
}

pub fn validate_links(reg: &Registry, candidate: &Plugin) -> Result<()> {
    let id = &candidate.manifest.id;
    let mut pages = BTreeSet::new();
    let mut graph = BTreeMap::new();
    for p in reg
        .values()
        .filter(|p| &p.manifest.id != id)
        .chain([candidate])
        .filter(|p| p.installed)
    {
        graph.insert(&p.manifest.id, p);
        for path in p.manifest.pages() {
            if !pages.insert(path) {
                return Err(Error::conflict(format!("插件页面地址重复：{path}")));
            }
        }
    }
    for p in graph.values() {
        for (key, v) in &p.manifest.requires {
            if &p.manifest.id != id && key != id {
                continue;
            }
            if !p.enabled && &p.manifest.id != id {
                continue;
            }
            let dep = graph
                .get(key)
                .filter(|dep| dep.enabled && !dep.paused)
                .ok_or_else(|| {
                    Error::conflict(format!(
                        "依赖 {key} 缺失或已停用，所需插件为 {}",
                        p.manifest.id
                    ))
                })?;
            let want = version(v)?;
            let got = version(&dep.manifest.version)?;
            ensure(
                want[0] == got[0] && got >= want,
                format!("插件 {key} 版本不兼容，需要 {v} 以上的同主版本"),
            )?;
        }
    }
    let mut todo: Vec<_> = candidate.manifest.requires.keys().collect();
    let mut seen = BTreeSet::new();
    while let Some(next) = todo.pop() {
        ensure(next != id, "插件依赖形成循环")?;
        if seen.insert(next)
            && let Some(p) = graph.get(next)
        {
            todo.extend(p.manifest.requires.keys())
        }
    }
    Ok(())
}

pub async fn init(pool: &AnyPool) -> Result<()> {
    let mut conn = pool.acquire().await?;
    let mysql = conn.backend_name() == "MySQL";
    let blob = if mysql { "LONGBLOB" } else { "BLOB" };
    let suffix = if mysql { " ENGINE=InnoDB" } else { "" };
    for stmt in [
        format!(
            "CREATE TABLE IF NOT EXISTS cms_plugin_lock (singleton BIGINT PRIMARY KEY, revision VARCHAR(36) NOT NULL){suffix}"
        ),
        format!(
            "CREATE TABLE IF NOT EXISTS cms_plugins (plugin_key CHAR(64) PRIMARY KEY, record_data {blob} NOT NULL, bundle {blob} NOT NULL, backup_data {blob} NOT NULL, backup_bundle {blob} NOT NULL){suffix}"
        ),
    ] {
        sqlx::query(&stmt).execute(&mut *conn).await?;
    }
    let insert = if mysql {
        "INSERT IGNORE"
    } else {
        "INSERT OR IGNORE"
    };
    sqlx::query(&format!(
        "{insert} INTO cms_plugin_lock(singleton,revision) VALUES (1,?)"
    ))
    .bind(db::new_version())
    .execute(&mut *conn)
    .await?;
    Ok(())
}
pub async fn lock(pool: &AnyPool) -> Result<Transaction<'_, Any>> {
    let mut tx = pool.begin().await?;
    sqlx::query("UPDATE cms_plugin_lock SET revision=? WHERE singleton=1")
        .bind(db::new_version())
        .execute(&mut *tx)
        .await?;
    Ok(tx)
}
pub async fn all(conn: &mut AnyConnection) -> Result<Registry> {
    let values: Vec<Vec<u8>> = sqlx::query_scalar("SELECT record_data FROM cms_plugins")
        .fetch_all(conn)
        .await?;
    let mut map = Registry::new();
    for data in values {
        let p: Plugin = serde_json::from_slice(&data)?;
        map.insert(p.manifest.id.clone(), p);
    }
    Ok(map)
}
pub async fn get(conn: &mut AnyConnection, id: &str) -> Result<Plugin> {
    let data: Vec<u8> =
        sqlx::query_scalar("SELECT record_data FROM cms_plugins WHERE plugin_key=?")
            .bind(hash(id))
            .fetch_optional(conn)
            .await?
            .ok_or_else(Error::missing)?;
    Ok(serde_json::from_slice(&data)?)
}

pub async fn save(conn: &mut AnyConnection, p: &Plugin) -> Result<()> {
    sqlx::query("UPDATE cms_plugins SET record_data=? WHERE plugin_key=?")
        .bind(serde_json::to_vec(p)?)
        .bind(hash(&p.manifest.id))
        .execute(conn)
        .await?;
    Ok(())
}

pub async fn remove(conn: &mut AnyConnection, id: &str) -> Result<()> {
    sqlx::query("DELETE FROM cms_plugins WHERE plugin_key=?")
        .bind(hash(id))
        .execute(conn)
        .await?;
    Ok(())
}

pub async fn replace(
    conn: &mut AnyConnection,
    p: &Plugin,
    bytes: &[u8],
    backup: bool,
) -> Result<()> {
    let key = hash(&p.manifest.id);
    let previous: Option<(Vec<u8>, Vec<u8>)> = if backup {
        sqlx::query_as("SELECT record_data,bundle FROM cms_plugins WHERE plugin_key=?")
            .bind(&key)
            .fetch_optional(&mut *conn)
            .await?
    } else {
        None
    };
    let (data, bundle) = previous.unwrap_or_default();
    remove(conn, &p.manifest.id).await?;
    sqlx::query("INSERT INTO cms_plugins(plugin_key,record_data,bundle,backup_data,backup_bundle) VALUES (?,?,?,?,?)")
        .bind(key).bind(serde_json::to_vec(p)?).bind(bytes).bind(data).bind(bundle).execute(conn).await?;
    Ok(())
}
pub async fn backup(conn: &mut AnyConnection, id: &str) -> Result<(Plugin, Vec<u8>)> {
    let (state, data): (Vec<u8>, Vec<u8>) =
        sqlx::query_as("SELECT backup_data,backup_bundle FROM cms_plugins WHERE plugin_key=?")
            .bind(hash(id))
            .fetch_optional(conn)
            .await?
            .filter(|(s, _): &(Vec<u8>, Vec<u8>)| !s.is_empty())
            .ok_or_else(|| Error::bad("没有可以恢复的旧版"))?;
    let mut old: Plugin = serde_json::from_slice(&state)?;
    ensure(manifest::checksum(&data) == old.sha256, "备份包校验失败")?;
    old.rollback_version = None;
    old.reset();
    Ok((old, data))
}
pub async fn bundle(conn: &mut AnyConnection, p: &Plugin) -> Result<Vec<u8>> {
    let bytes: Vec<u8> = sqlx::query_scalar("SELECT bundle FROM cms_plugins WHERE plugin_key=?")
        .bind(hash(&p.manifest.id))
        .fetch_optional(conn)
        .await?
        .ok_or_else(Error::missing)?;
    ensure(manifest::checksum(&bytes) == p.sha256, "插件包摘要无效")?;
    Ok(bytes)
}
pub async fn files(data: Vec<u8>) -> Result<manifest::Files> {
    tokio::task::spawn_blocking(move || manifest::unpack(&data).map(|(_, files)| files))
        .await
        .map_err(|_| Error::bad("读取插件包失败"))?
}
pub async fn current(conn: &mut AnyConnection) -> Result<BTreeSet<String>> {
    let cards = db::cards(conn, Utc::now().timestamp_millis()).await?;
    Ok(cards
        .iter()
        .map(|item| field(item, "id").to_string())
        .collect())
}
