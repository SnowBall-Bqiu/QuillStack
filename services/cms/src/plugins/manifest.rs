use crate::{
    app::{Error, Result},
    site::{field, portable, resource_type},
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, BTreeSet},
    io::{Cursor, Read},
};

pub const PACKAGE: usize = 2 * 1024 * 1024;
pub const MAX_WASM: usize = 256 * 1024;
pub const MAX_IO: usize = 64 * 1024;
pub type Files = BTreeMap<String, Vec<u8>>;

#[derive(Clone, Serialize, Deserialize, Debug)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Manifest {
    #[serde(rename = "$schema", skip_serializing_if = "Option::is_none")]
    schema: Option<String>,
    pub id: String,
    pub name: String,
    pub publisher: String,
    pub version: String,
    pub api_version: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub changelog: Option<String>,
    pub entry: Entry,
    pub requires: BTreeMap<String, String>,
    pub assets: Vec<String>,
    pub integrity: BTreeMap<String, String>,
    pub contributes: Vec<Value>,
    pub permissions: Vec<String>,
    pub settings_schema: BTreeMap<String, Value>,
    pub data_version: u32,
    pub limits: Limits,
    pub failure_policy: FailurePolicy,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub migration: Option<Migration>,
}

#[derive(Clone, Serialize, Deserialize, Debug)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Migration {
    pub from: u32,
    pub rename_settings: BTreeMap<String, String>,
    pub rename_storage: BTreeMap<String, String>,
}

#[derive(Clone, Serialize, Deserialize, Debug)]
#[serde(deny_unknown_fields)]
pub struct Entry {
    declarative: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub browser: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub server: Option<String>,
}

#[derive(Clone, Serialize, Deserialize, Debug)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Limits {
    #[serde(rename = "memoryMiB")]
    pub memory: u32,
    #[serde(rename = "cpuMillisPerSecond")]
    pub cpu: u32,
    pub timeout_ms: u64,
    pub concurrency: u32,
    pub queue: u32,
    #[serde(rename = "storageKiB")]
    pub storage: u32,
}

#[derive(Clone, Serialize, Deserialize, Debug)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct FailurePolicy {
    on_error: String,
    pub pause_after: u32,
}

pub fn checksum(body: &[u8]) -> String {
    format!("sha256:{:x}", Sha256::digest(body))
}
pub fn ensure(ok: bool, msg: impl Into<String>) -> Result<()> {
    if !ok {
        return Err(Error::bad(msg));
    }
    Ok(())
}
pub fn version(v: &str) -> Result<[u32; 3]> {
    let mut nums = [0; 3];
    ensure(v.split('.').count() == 3, "需要三段稳定版本号")?;
    for (i, s) in v.split('.').enumerate() {
        nums[i] = s.parse().map_err(|_| Error::bad("版本号无效"))?;
        ensure(nums[i].to_string() == s, "版本号格式不规范")?;
    }
    Ok(nums)
}

fn id(s: &str) -> bool {
    s.len() <= 48
        && s.as_bytes().first().is_some_and(u8::is_ascii_lowercase)
        && s.bytes()
            .all(|c| c == b'-' || c.is_ascii_lowercase() || c.is_ascii_digit())
}
fn plugin_id(s: &str) -> bool {
    s.contains('.') && s.len() <= 128 && s.split('.').all(id)
}
fn asset(s: &str) -> bool {
    s.len() <= 180
        && portable(s)
        && s.split_once('.').is_some_and(|(name, ext)| {
            !name.is_empty()
                && !name.ends_with('/')
                && !ext.is_empty()
                && ext.bytes().all(|c| c.is_ascii_alphanumeric())
                && name
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_' | b'/'))
        })
}
fn text(s: &str, n: usize) -> bool {
    !s.trim().is_empty() && s.chars().count() <= n
}
fn exact(v: &Value, keys: &str) -> bool {
    v.as_object().is_some_and(|map| {
        map.len() == keys.split_whitespace().count()
            && keys.split_whitespace().all(|k| map.contains_key(k))
    })
}
fn setting(spec: &Value, val: &Value) -> bool {
    if !text(field(spec, "title"), 100) {
        return false;
    }
    match field(spec, "type") {
        "boolean" => exact(spec, "type title default") && val.is_boolean(),
        "integer" => {
            exact(spec, "type title default minimum maximum")
                && matches!((spec["minimum"].as_i64(),val.as_i64(),spec["maximum"].as_i64()),(Some(a),Some(b),Some(c)) if a<=b&&b<=c)
        }
        "string" => {
            exact(spec, "type title default maxLength")
                && matches!((spec["maxLength"].as_u64(),val.as_str()),(Some(n @ 1..=500),Some(s)) if s.chars().count()<=n as usize)
        }
        _ => false,
    }
}
fn placement(v: &str) -> bool {
    matches!(v, "top-left" | "top-right" | "bottom-left" | "bottom-right")
}

pub fn page_path(path: &str) -> bool {
    let Some(rest) = path.strip_prefix('/') else {
        return false;
    };
    let root = rest.split('/').next().unwrap_or("");
    path.len() <= 160
        && rest.split('/').all(id)
        && !matches!(
            root,
            "posts"
                | "post"
                | "category"
                | "tags"
                | "archives"
                | "about"
                | "page"
                | "search"
                | "friends"
                | "admin"
                | "api"
                | "share"
                | "assets"
                | "uploads"
                | "images"
                | "og"
                | "healthz"
                | "login"
                | "register"
                | "account"
                | "plugins"
                | "pages"
                | "user"
                | "profile"
        )
}

impl Manifest {
    pub fn has(&self, permission: &str) -> bool {
        self.permissions.iter().any(|p| p == permission)
    }
    pub fn pages(&self) -> impl Iterator<Item = &str> {
        self.contributes
            .iter()
            .filter(|c| c["point"] == "site.page")
            .map(|c| field(c, "path"))
    }
    pub fn config(&self, source: &Value) -> Result<Value> {
        let map = source
            .as_object()
            .ok_or_else(|| Error::bad("插件设置必须为对象"))?;
        ensure(
            map.keys().all(|k| self.settings_schema.contains_key(k)),
            "未知配置项或缺少数据迁移",
        )?;
        let mut out = json!({});
        for (key, spec) in &self.settings_schema {
            let value = map.get(key).unwrap_or(&spec["default"]);
            ensure(
                id(key) && setting(spec, &spec["default"]) && setting(spec, value),
                format!("插件设置类型或范围不匹配：{key}"),
            )?;
            out[key] = value.clone();
        }
        for c in &self.contributes {
            if let Some(bindings) = c["bindings"].as_object() {
                for (target, key) in bindings {
                    let Some(name) = key.as_str() else {
                        return Err(Error::bad("设置绑定无效"));
                    };
                    let value = field(&out, name);
                    ensure(
                        self.has("config.read")
                            && match target.as_str() {
                                "title" | "alt" => c.get(target).is_some() && text(value, 100),
                                "content" => c.get(target).is_some() && text(value, 4096),
                                "placement" => c["point"] == "site.overlay" && placement(value),
                                "alternate" => c["point"] == "site.frame" && out[name].is_boolean(),
                                _ => false,
                            },
                        "公开设置绑定无效或未授权",
                    )?;
                }
            }
        }
        Ok(out)
    }
    fn validate(&self, files: &Files) -> Result<()> {
        ensure(
            self.api_version == "1.0"
                && plugin_id(&self.id)
                && text(&self.name, 100)
                && text(&self.publisher, 100)
                && self.entry.declarative
                && self.data_version > 0,
            "清单 ID、名称、发布者、API 或数据版本不正确",
        )?;
        version(&self.version)?;
        ensure(
            self.source.as_ref().is_none_or(|s| {
                s.len() <= 300
                    && url::Url::parse(s).is_ok_and(|u| {
                        u.scheme() == "https"
                            && u.has_host()
                            && u.username().is_empty()
                            && u.password().is_none()
                    })
            }) && self.changelog.as_ref().is_none_or(|s| text(s, 2000)),
            "来源须为 HTTPS，更新记录最多 2000 字",
        )?;
        ensure(
            self.requires.len() <= 32
                && self.settings_schema.len() <= 64
                && self.assets.len() <= 128
                && self.assets.len() == self.integrity.len()
                && files.len() == self.assets.len()
                && (1..=64).contains(&self.contributes.len()),
            "资源清单不完整或数量超限",
        )?;
        for (k, v) in &self.requires {
            ensure(plugin_id(k) && k != &self.id, "依赖标识无效")?;
            version(v)?;
        }
        let l = &self.limits;
        ensure(
            (1..=64).contains(&l.memory)
                && (1..=500).contains(&l.cpu)
                && (1..=3000).contains(&l.timeout_ms)
                && l.concurrency == 1
                && l.queue <= 64
                && l.storage <= 512
                && self.failure_policy.on_error == "skip"
                && (1..=10).contains(&self.failure_policy.pause_after),
            "插件资源或故障策略超出宿主配额",
        )?;
        let mut permissions = BTreeSet::new();
        for p in &self.permissions {
            ensure(
                permissions.insert(p)
                    && matches!(
                        p.as_str(),
                        "ui.public"
                            | "ui.admin"
                            | "config.read"
                            | "config.write"
                            | "storage.read"
                            | "storage.write"
                            | "events.published"
                            | "events.withdrawn"
                            | "draft.read"
                            | "content.write"
                            | "site.manage"
                            | "network.request"
                    ),
                format!("权限重复或宿主尚未开放：{p}"),
            )?;
        }
        if let Some(m) = &self.migration {
            ensure(
                m.from.checked_add(1) == Some(self.data_version)
                    && m.rename_settings.len() <= 64
                    && m.rename_storage.len() <= 64
                    && m.rename_settings
                        .iter()
                        .chain(&m.rename_storage)
                        .all(|(k, v)| id(k) && id(v)),
                "迁移版本或键名不合法",
            )?;
        }
        let mut paths = BTreeSet::new();
        for name in &self.assets {
            ensure(
                asset(name) && paths.insert(name.to_lowercase()),
                "插件资源名无效或重复",
            )?;
            let bytes = files
                .get(name)
                .ok_or_else(|| Error::bad(format!("缺少资源 {name}")))?;
            ensure(
                self.integrity.get(name) == Some(&checksum(bytes)),
                format!("资源摘要不一致：{name}"),
            )?;
            if self.entry.server.as_ref() == Some(name) {
                ensure(
                    name.ends_with(".wasm")
                        && bytes.len() <= MAX_WASM
                        && bytes.starts_with(b"\0asm\x01\0\0\0"),
                    "无效的 Wasm 入口",
                )?;
            } else if self.entry.browser.as_ref() == Some(name) {
                ensure(
                    name.ends_with(".html")
                        && bytes.len() <= MAX_IO
                        && std::str::from_utf8(bytes).is_ok(),
                    "浏览器入口须为 UTF-8 HTML 且不超过 64 KiB",
                )?;
            } else {
                ensure(
                    match resource_type(name) {
                        Some("image/png") => bytes.starts_with(b"\x89PNG\r\n\x1a\n"),
                        Some("image/jpeg") => bytes.starts_with(b"\xff\xd8\xff"),
                        Some("image/webp") => {
                            bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP")
                        }
                        Some("image/gif") => {
                            bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a")
                        }
                        _ => false,
                    },
                    "仅可携带声明入口和 PNG/JPEG/WebP/GIF 图片",
                )?;
            }
        }
        let mut ids = BTreeSet::new();
        let mut pages = BTreeSet::new();
        let mut events = BTreeSet::new();
        let mut frame = false;
        let mut action = false;
        for c in &self.contributes {
            let point = field(c, "point");
            let key = field(c, "id");
            ensure(id(key) && ids.insert(key), "插件扩展 ID 无效或重复")?;
            if let Some(bindings) = c.get("bindings") {
                ensure(
                    bindings.is_object() && self.has("ui.public") && !point.starts_with("admin."),
                    "设置绑定不合法",
                )?
            }
            let mut check = c.clone();
            if let Some(map) = check.as_object_mut() {
                map.remove("bindings");
                if point == "site.frame" {
                    ensure(
                        map.remove("placement").is_none_or(|v| v == "edge-right")
                            && map.remove("alternate").is_none_or(|v| v.is_boolean()),
                        "site.frame 的 placement 仅支持 edge-right，alternate 必须为布尔值",
                    )?;
                }
            }
            let shape = |keys: &str| exact(&check, keys);
            let title = text(field(c, "title"), 100);
            let content = text(field(c, "content"), 4096);
            let on = matches!(field(c, "on"), "home" | "post" | "page");
            let allowed = if point.starts_with("admin.") {
                self.has("ui.admin")
            } else if point.starts_with("post.") && point != "post.after" {
                self.has(&point.replace("post.", "events."))
            } else {
                self.has("ui.public")
            };
            let valid = match point {
                "site.dialog" => {
                    shape("point id title content on frequency dismissible")
                        && title
                        && content
                        && on
                        && matches!(field(c, "frequency"), "session" | "once" | "daily")
                        && c["dismissible"] == true
                }
                "post.after" => shape("point id title content") && title && content,
                "site.page" => {
                    shape("point id title path summary content")
                        && title
                        && content
                        && text(field(c, "summary"), 280)
                        && page_path(field(c, "path"))
                        && pages.insert(field(c, "path"))
                }
                "site.overlay" => {
                    shape("point id asset alt placement dismissible")
                        && text(field(c, "alt"), 100)
                        && placement(field(c, "placement"))
                        && c["dismissible"] == true
                        && files.contains_key(field(c, "asset"))
                        && resource_type(field(c, "asset")).is_some()
                }
                "site.effect" => {
                    shape("point id on effect")
                        && on
                        && matches!(field(c, "effect"), "confetti" | "snow" | "sparkle")
                }
                "site.frame" => {
                    frame = true;
                    shape("point id on title") && title && on
                }
                "admin.menu" => {
                    shape("point id label page")
                        && text(field(c, "label"), 100)
                        && self
                            .contributes
                            .iter()
                            .any(|x| x["point"] == "admin.page" && x["id"] == c["page"])
                }
                "admin.page" => {
                    shape("point id title view")
                        && title
                        && match field(c, "view") {
                            "settings" => self.has("config.read") && self.has("config.write"),
                            "action" => {
                                action = true;
                                true
                            }
                            "frame" => {
                                frame = true;
                                true
                            }
                            _ => false,
                        }
                }
                "post.published" | "post.withdrawn" => {
                    shape("point id handler") && id(field(c, "handler")) && events.insert(point)
                }
                _ => false,
            };
            ensure(
                valid && allowed,
                format!("未知扩展、声明不完整、路径冲突或缺少权限：{point} / {key}"),
            )?;
        }
        ensure(
            action
                || ![
                    "draft.read",
                    "content.write",
                    "site.manage",
                    "network.request",
                ]
                .iter()
                .any(|p| self.has(p)),
            "受控操作仅适用于后台工具",
        )?;
        ensure(
            frame == self.entry.browser.is_some()
                && (!events.is_empty() || action) == self.entry.server.is_some()
                && self
                    .entry
                    .server
                    .iter()
                    .chain(&self.entry.browser)
                    .all(|name| files.contains_key(name)),
            "入口与扩展点不匹配",
        )?;
        self.config(&json!({}))?;
        Ok(())
    }
}

pub fn unpack(bytes: &[u8]) -> Result<(Manifest, Files)> {
    ensure(bytes.len() <= PACKAGE, "插件包超过 2 MiB")?;
    let mut files = Files::new();
    let manifest = if bytes.starts_with(b"PK") {
        let mut zip = zip::ZipArchive::new(Cursor::new(bytes))
            .map_err(|_| Error::bad("请上传 ZIP 或 JSON 清单"))?;
        ensure(zip.len() <= 160, "包内文件过多")?;
        let mut total = 0;
        for i in 0..zip.len() {
            let entry = zip.by_index(i).map_err(|_| Error::bad("插件 ZIP 损坏"))?;
            if entry.is_dir() {
                continue;
            }
            let key = entry.name().to_owned();
            ensure(
                !entry.is_symlink() && asset(&key) && !files.contains_key(&key),
                "插件中存在非法或重复路径",
            )?;
            let mut data = Vec::new();
            entry
                .take((PACKAGE - total + 1) as u64)
                .read_to_end(&mut data)
                .map_err(|_| Error::bad("插件资源解压失败"))?;
            total += data.len();
            ensure(total <= PACKAGE, "插件包解压后超过 2 MiB")?;
            files.insert(key, data);
        }
        files
            .remove("manifest.json")
            .ok_or_else(|| Error::bad("ZIP 根目录缺少 manifest.json"))?
    } else {
        bytes.to_vec()
    };
    ensure(manifest.len() <= MAX_IO, "清单超过 64 KiB")?;
    let parsed: Manifest = serde_json::from_slice(&manifest)
        .map_err(|e| Error::bad(format!("插件清单解析失败：{e}")))?;
    parsed.validate(&files)?;
    Ok((parsed, files))
}
