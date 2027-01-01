use crate::app::{Error, Result};
use chrono::{DateTime, Utc};
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashMap, HashSet};
use unicode_normalization::UnicodeNormalization;

pub const SETTINGS: &str = "content/settings.yaml";
pub const DOC: &str = "content/sitedoc.yaml";
pub const FRIENDS: &str = "content/friends.yaml";
pub const ABOUT: &str = "content/about.md";
pub const CONFIGS: [&str; 3] = [SETTINGS, DOC, FRIENDS];
pub type Files = BTreeMap<String, Vec<u8>>;

pub fn hash(raw: &str) -> String {
    format!("{:x}", Sha256::digest(raw.as_bytes()))
}

pub fn normal(raw: &str) -> String {
    raw.nfc().collect::<String>().to_lowercase()
}

pub fn field<'a>(item: &'a Value, name: &str) -> &'a str {
    item.get(name).and_then(Value::as_str).unwrap_or("")
}

fn reserved(s: &str) -> bool {
    let n = s.split('.').next().unwrap_or("").to_ascii_lowercase();
    matches!(n.as_str(), "con" | "prn" | "aux" | "nul")
        || (n.len() == 4
            && (n.starts_with("com") || n.starts_with("lpt"))
            && matches!(n.as_bytes()[3], b'1'..=b'9'))
}

pub fn portable(path: &str) -> bool {
    !path.is_empty()
        && path.len() <= 2048
        && !path.split('/').any(|s| {
            s.is_empty()
                || s.ends_with([' ', '.'])
                || reserved(s)
                || s.chars()
                    .any(|c| c.is_control() || "<>:\"\\|?*".contains(c))
        })
}

pub fn article_path(value: &str) -> Result<String> {
    let path = value.trim().replace('\\', "/");
    // Match path.posix.extname in the static builder. A basename such as
    // ".md" has no extension and cannot be built from the exported project.
    let ext = std::path::Path::new(&path)
        .extension()
        .and_then(|v| v.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if path.eq_ignore_ascii_case(ABOUT) {
        return Err(Error::bad(
            "content/about.md 是公开的关于页面，不能作为文章正文",
        ));
    }
    if !portable(&path) || !matches!(ext.as_str(), "md" | "markdown") {
        return Err(Error::bad(format!("正文路径无效：{value}")));
    }
    Ok(if path.starts_with("content/") {
        path
    } else {
        format!("content/posts/{path}")
    })
}

pub fn resource_type(path: &str) -> Option<&'static str> {
    match path.rsplit('.').next()?.to_ascii_lowercase().as_str() {
        "png" => Some("image/png"),
        "jpeg" | "jpg" => Some("image/jpeg"),
        "gif" => Some("image/gif"),
        "webp" => Some("image/webp"),
        "avif" => Some("image/avif"),
        "ico" => Some("image/x-icon"),
        "svg" => Some("image/svg+xml"),
        _ => None,
    }
}

pub fn date_ms(value: &str) -> Result<i64> {
    DateTime::parse_from_rfc3339(value)
        .map(|d| d.timestamp_millis())
        .map_err(|_| Error::bad(format!("日期必须包含时区：{value}")))
}

pub fn visible(meta: &Value, now: i64) -> bool {
    !is_draft(meta) && date_ms(field(meta, "publishedAt")).is_ok_and(|ts| ts <= now)
}

pub fn is_draft(meta: &Value) -> bool {
    meta["draft"] == true || meta["status"] == "draft"
}

fn valid_segment(s: &str) -> bool {
    let normalized = s.nfc().collect::<String>();
    normalized.starts_with(char::is_alphanumeric)
        && !normalized.ends_with('.')
        && !reserved(&normalized)
        && normalized
            .chars()
            .all(|c| c.is_alphanumeric() || "._~-".contains(c))
}

/// Only normalize after validating input. A bad element must never silently
/// disappear during a write, and an omitted field should stay omitted.
pub fn tags(meta: &Value) -> Vec<&str> {
    let mut seen = HashSet::new();
    meta["tags"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .map(str::trim)
        .filter(|t| seen.insert(*t))
        .collect()
}

pub fn normalize_tags(meta: &mut Value) {
    if meta["tags"].is_array() {
        meta["tags"] = json!(tags(meta));
    }
}

fn requested_draft(input: &Value) -> Result<Option<bool>> {
    let draft = input
        .get("draft")
        .map(|v| v.as_bool().ok_or_else(|| Error::bad("draft 必须为布尔值")))
        .transpose()?;
    let Some(status) = input.get("status") else {
        return Ok(draft);
    };
    let state = match status.as_str() {
        Some("draft") => true,
        Some("published" | "scheduled") => false,
        _ => return Err(Error::bad("文章状态必须为 draft、published 或 scheduled")),
    };
    if draft.is_some_and(|v| v != state) {
        return Err(Error::bad("draft 与 status 指定的发布状态互相矛盾"));
    }
    Ok(Some(state))
}

pub fn validate_meta(meta: &Value) -> Result<()> {
    if meta
        .get("pageTemplate")
        .is_some_and(|v| !matches!(v.as_str(), Some("article" | "docs" | "product")))
    {
        return Err(Error::bad("pageTemplate 必须为 article、docs 或 product"));
    }
    for k in ["id", "slug"] {
        let s = field(meta, k);
        if !valid_segment(s) {
            return Err(Error::bad(format!("文章 {k} 无效：{s}")));
        }
    }
    if field(meta, "title").trim().is_empty() || !meta["excerpt"].is_string() {
        return Err(Error::bad("请填写文章标题和摘要（摘要可以是空字符串）"));
    }
    article_path(field(meta, "contentPath"))?;
    date_ms(field(meta, "publishedAt"))?;
    if let Some(value) = meta.get("updatedAt") {
        date_ms(value.as_str().unwrap_or(""))?;
    }
    for k in ["draft", "pinned", "featured"] {
        if meta.get(k).is_some_and(|v| !v.is_boolean()) {
            return Err(Error::bad(format!("{k} 必须为布尔值")));
        }
    }
    if let Some(status) = meta.get("status")
        && !matches!(status.as_str(), Some("draft" | "published" | "scheduled"))
    {
        return Err(Error::bad("文章状态必须为 draft、published 或 scheduled"));
    }
    for k in ["categoryId", "imageHint"] {
        if meta.get(k).is_some_and(|v| !v.is_string()) {
            return Err(Error::bad(format!("{k} 必须为字符串")));
        }
    }
    if let Some(value) = meta.get("series") {
        let name = value.as_str().unwrap_or("").trim();
        if name.is_empty()
            || name.encode_utf16().count() > 100
            || name.chars().any(char::is_control)
        {
            return Err(Error::bad("系列名称需为 1 至 100 个字符，不能含控制字符"));
        }
    }
    if let Some(value) = meta.get("seriesOrder")
        && (meta.get("series").is_none() || !matches!(value.as_i64(), Some(1..=1_000_000)))
    {
        return Err(Error::bad(
            "请填写系列名称，系列顺序需为 1 至 1000000 的整数",
        ));
    }
    if let Some(tags) = meta.get("tags")
        && !tags.as_array().is_some_and(|arr| {
            arr.iter().all(|t| {
                t.as_str().is_some_and(|tag| {
                    let tag = tag.trim();
                    !matches!(tag, "" | "." | "..")
                        && !tag.contains(['\\', '/'])
                        && !tag.chars().any(char::is_control)
                })
            })
        })
    {
        return Err(Error::bad("标签必须是非空的字符串，不能包含路径分隔符"));
    }
    if let Some(url) = meta.get("imageUrl") {
        let s = url.as_str().unwrap_or("");
        if !(s.starts_with('/') && !s.starts_with("//")
            || url::Url::parse(s)
                .is_ok_and(|u| matches!(u.scheme(), "https" | "http") && u.host_str().is_some()))
        {
            return Err(Error::bad("封面地址必须是 HTTP(S) URL 或站内根路径"));
        }
    }
    Ok(())
}

pub fn document(files: &Files, key: &str) -> Result<Value> {
    let bytes = files
        .get(key)
        .ok_or_else(|| Error::bad(format!("缺少 {key}")))?;
    let value: Value =
        serde_yaml_ng::from_slice(bytes).map_err(|e| Error::bad(format!("{key} 解析失败：{e}")))?;
    if !value.is_object() {
        return Err(Error::bad(format!("{key} 必须是对象")));
    }
    Ok(value)
}

pub fn yaml(value: &Value) -> Result<Vec<u8>> {
    serde_yaml_ng::to_string(value)
        .map(|s| s.into_bytes())
        .map_err(|_| Error::bad("无法写入 YAML"))
}

pub fn articles(doc: &Value) -> Result<&Vec<Value>> {
    doc["articles"]
        .as_array()
        .ok_or_else(|| Error::bad("sitedoc.yaml 缺少 articles 列表"))
}

pub fn check_routing(entries: &[Value]) -> Result<()> {
    let mut routes = HashSet::new();
    let mut paths = HashSet::new();
    for m in entries {
        validate_meta(m)?;
        let id = field(m, "id");
        let slug = field(m, "slug");
        if !routes.insert(normal(id)) || (id != slug && !routes.insert(normal(slug))) {
            return Err(Error::conflict(format!(
                "文章 ID 或 slug 冲突：{id} / {slug}"
            )));
        }
        let path = article_path(field(m, "contentPath"))?;
        if !paths.insert(normal(&path)) {
            return Err(Error::conflict(format!("多个文章共用了正文路径：{path}")));
        }
    }
    Ok(())
}

pub(crate) const SEASONS: [&str; 4] = ["spring", "summer", "autumn", "winter"];

// Empty overrides deliberately fall back to the site's normal artwork.
pub(crate) fn valid_artwork_url(value: &str) -> bool {
    if value.is_empty() {
        return true;
    }
    if value.trim() != value || value.contains('\\') || value.bytes().any(|c| c.is_ascii_control())
    {
        return false;
    }
    if value.starts_with('/') {
        return !value.starts_with("//");
    }
    value.split_once("://").is_some_and(|(scheme, rest)| {
        (scheme.eq_ignore_ascii_case("https") || scheme.eq_ignore_ascii_case("http"))
            && !rest.starts_with('/')
            && url::Url::parse(value).is_ok_and(|url| url.has_host())
    })
}

fn artwork(section: &Value, key: &str, path: &str) -> Result<()> {
    if let Some(value) = section.get(key)
        && !value.as_str().is_some_and(valid_artwork_url)
    {
        return Err(Error::bad(format!(
            "{path}.{key} 请留空或使用站内根路径、完整的 HTTP(S) 图片地址"
        )));
    }
    Ok(())
}

fn primary_color(section: &Value, path: &str) -> Result<()> {
    if let Some(color) = section.get("primaryColor")
        && !color
            .as_str()
            .and_then(|s| s.strip_prefix('#'))
            .is_some_and(|hex| hex.len() == 6 && hex.bytes().all(|c| c.is_ascii_hexdigit()))
    {
        return Err(Error::bad(format!(
            "{path}.primaryColor 需要使用 #RRGGBB 格式"
        )));
    }
    Ok(())
}

// Update paired slugs in one pass. A simultaneous import can swap two slugs.
pub fn relink_translations(
    settings: &mut Value,
    changes: &HashMap<&str, Option<&str>>,
) -> Result<bool> {
    let Some(rows) = settings
        .pointer_mut("/i18n/posts")
        .and_then(Value::as_array_mut)
    else {
        return Ok(false);
    };
    let mut changed = false;
    rows.retain_mut(|pair| {
        for locale in ["zh", "en"] {
            if let Some(new) = changes.get(field(pair, locale)) {
                changed = true;
                let Some(slug) = new else {
                    return false;
                };
                pair[locale] = json!(slug);
            }
        }
        true
    });
    if changed {
        validate_languages(settings)
            .map_err(|_| Error::conflict("新地址与现有翻译配对冲突，请先检查多语言设置"))?;
    }
    Ok(changed)
}

fn validate_languages(settings: &Value) -> Result<()> {
    let Some(lang) = settings.get("i18n") else {
        return Ok(());
    };
    if !lang.is_object()
        || lang.get("enabled").is_some_and(|v| !v.is_boolean())
        || lang
            .get("defaultLanguage")
            .is_some_and(|v| v != "zh-CN" && v != "en")
    {
        return Err(Error::bad(
            "i18n 请指定有效的多语言开关和默认语言（zh-CN 或 en）",
        ));
    }
    if let Some(en) = lang.get("en") {
        if !en.is_object() {
            return Err(Error::bad("i18n.en 必须为对象"));
        }
        check_string_fields(
            en,
            "siteTitle siteDescription heroTitle bio author footerName footerDescription footerText",
            "i18n.en",
        )?;
        for group in ["navigation", "categories"] {
            if let Some(items) = en.get(group) {
                for item in items
                    .as_array()
                    .ok_or_else(|| Error::bad(format!("i18n.en.{group} 须为数组")))?
                {
                    if !item["id"].is_string() || !item["label"].is_string() {
                        return Err(Error::bad(format!(
                            "i18n.en.{group} 翻译须含字符串 id 和 label"
                        )));
                    }
                }
            }
        }
    }
    if let Some(posts) = lang.get("posts") {
        let mut seen = HashSet::new();
        for pair in posts
            .as_array()
            .ok_or_else(|| Error::bad("i18n.posts 须为数组"))?
        {
            for key in ["zh", "en"] {
                let slug = field(pair, key);
                if !valid_segment(slug) || !seen.insert(slug) {
                    return Err(Error::bad(
                        "请选择两篇不同的文章，每篇文章仅可参与一次中英文配对",
                    ));
                }
            }
        }
    }
    Ok(())
}

fn validate_appearance(settings: &Value) -> Result<()> {
    if let Some(n) = settings["backToTop"].get("showAfter")
        && !n.as_f64().is_some_and(|v| v >= 0.0)
    {
        return Err(Error::bad("backToTop.showAfter 必须为非负数"));
    }
    for key in ["logoUrl", "faviconUrl"] {
        artwork(&settings["branding"], key, "branding")?;
    }
    let theme = &settings["theme"];
    primary_color(theme, "theme")?;
    if theme
        .get("layout")
        .is_some_and(|v| !matches!(v.as_str(), Some("classic" | "journal" | "compact")))
    {
        return Err(Error::bad(
            "theme.layout 必须为 classic、journal 或 compact",
        ));
    }
    for (key, min, max) in [
        ("readingWidth", 560, 1120),
        ("cardRadius", 0, 28),
        ("cardGap", 8, 48),
    ] {
        if let Some(value) = theme.get(key)
            && !value.as_u64().is_some_and(|n| (min..=max).contains(&n))
        {
            return Err(Error::bad(format!(
                "theme.{key} 需要 {min} 至 {max} 的整数"
            )));
        }
    }
    if let Some(mode) = theme.get("season")
        && !mode
            .as_str()
            .is_some_and(|v| matches!(v, "default" | "auto") || SEASONS.contains(&v))
    {
        return Err(Error::bad("theme.season 必须为 default、auto 或四季之一"));
    }
    if let Some(seasons) = theme.get("seasons") {
        let seasons = seasons
            .as_object()
            .ok_or_else(|| Error::bad("theme.seasons 必须是对象"))?;
        for (season, value) in seasons {
            if !SEASONS.contains(&season.as_str()) || !value.is_object() {
                return Err(Error::bad(
                    "theme.seasons 仅接受 spring、summer、autumn、winter 的配置对象",
                ));
            }
            let path = format!("theme.seasons.{season}");
            primary_color(value, &path)?;
            artwork(value, "heroImageUrl", &path)?;
        }
    }
    Ok(())
}

fn validate_discovery(settings: &Value) -> Result<()> {
    let sitemap = &settings["sitemap"];
    if let Some(freq) = sitemap.get("changefreq")
        && !matches!(
            freq.as_str(),
            Some("always" | "hourly" | "daily" | "weekly" | "monthly" | "yearly" | "never")
        )
    {
        return Err(Error::bad("sitemap.changefreq 更新频率无效"));
    }
    if let Some(priority) = sitemap.get("priority")
        && !priority.as_f64().is_some_and(|v| (0.0..=1.0).contains(&v))
    {
        return Err(Error::bad("sitemap.priority 必须为 0 至 1 的数值"));
    }
    let seo = &settings["seo"];
    for key in ["ogImageGenerationLimit", "ogImageCacheLimit"] {
        if let Some(limit) = seo.get(key)
            && !limit
                .as_f64()
                .is_some_and(|v| (0.0..=9_007_199_254_740_991.0).contains(&v) && v.fract() == 0.0)
        {
            return Err(Error::bad(format!("seo.{key} 必须为非负安全整数")));
        }
    }
    if let Some(keywords) = seo.get("keywords")
        && !keywords
            .as_array()
            .is_some_and(|items| items.iter().all(Value::is_string))
    {
        return Err(Error::bad("seo.keywords 必须为字符串列表"));
    }
    if let Some(rss) = seo.get("rss") {
        if !rss.is_object() {
            return Err(Error::bad("seo.rss 必须是对象"));
        }
        if rss.get("enabled").is_some_and(|v| !v.is_boolean()) {
            return Err(Error::bad("seo.rss.enabled 必须为布尔值"));
        }
        check_string_fields(rss, "title description", "seo.rss")?;
    }
    Ok(())
}

pub fn validate_site_root(address: &str) -> Result<()> {
    if !url::Url::parse(address).is_ok_and(|url| {
        matches!(url.scheme(), "http" | "https")
            && url.has_host()
            && url.username().is_empty()
            && url.password().is_none()
            && url.path().trim_matches('/').is_empty()
            && url.query().is_none()
            && url.fragment().is_none()
    }) {
        return Err(Error::bad(
            "站点公开地址需为 HTTP(S) 域名根目录，不能包含子目录、凭据、查询或片段。请在站点设置中补齐 seo.siteUrl。",
        ));
    }
    Ok(())
}

fn umami_url(value: &str, script: bool) -> bool {
    if value.is_empty() {
        return true;
    }
    if value.encode_utf16().count() > 2048
        || value.contains(['\\', '?', '#', '<', '>', '"', '\''])
        || value
            .chars()
            .any(|c| c.is_ascii_control() || c.is_whitespace() || c == '\u{feff}')
    {
        return false;
    }
    // Match the reader's check even if a proxy decodes separators first.
    let lower = value.to_ascii_lowercase();
    let shape = lower
        .replace("%2f", "/")
        .replace("%5c", "/")
        .replace("%2e", ".");
    if shape.starts_with("//") || shape.split('/').any(|part| matches!(part, "." | "..")) {
        return false;
    }
    let address = if value.starts_with('/') {
        format!("https://site.invalid{value}")
    } else if lower
        .strip_prefix("https://")
        .or_else(|| lower.strip_prefix("http://"))
        .and_then(|s| s.split('/').next())
        .is_some_and(|host| !host.is_empty() && !host.contains('@'))
    {
        value.to_owned()
    } else {
        return false;
    };
    url::Url::parse(&address).is_ok_and(|url| {
        url.username().is_empty()
            && url.password().is_none()
            && url.has_host()
            && (url.scheme() == "https"
                || matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]")))
            && (!script || !url.path().ends_with('/'))
    })
}

const UMAMI_TEXT: &str = "umamiWebsiteId umamiScriptUrl umamiHostUrl umamiDomains umamiTag";

pub(crate) fn validate_umami(cfg: &Value) -> Result<()> {
    check_string_fields(cfg, UMAMI_TEXT, "readerServices")?;
    if ["umamiEnabled", "umamiEvents"]
        .iter()
        .any(|k| cfg.get(*k).is_some_and(|v| !v.is_boolean()))
    {
        return Err(Error::bad("Umami 统计开关需为布尔值"));
    }
    let id = field(cfg, "umamiWebsiteId");
    if (cfg["umamiEnabled"] == true && id.is_empty())
        || (!id.is_empty()
            && (id.len() != 36
                || !id.bytes().enumerate().all(|(i, b)| {
                    if matches!(i, 8 | 13 | 18 | 23) {
                        b == b'-'
                    } else {
                        b.is_ascii_hexdigit()
                    }
                })))
    {
        return Err(Error::bad("请填写 Umami 的网站 ID（UUID）"));
    }
    if !umami_url(field(cfg, "umamiScriptUrl"), true)
        || !umami_url(field(cfg, "umamiHostUrl"), false)
    {
        return Err(Error::bad(
            "请检查 Umami 脚本与接收地址，使用不含参数和凭据的 HTTPS 地址或本站路径",
        ));
    }
    let domains = field(cfg, "umamiDomains");
    if !domains.is_empty()
        && (domains.encode_utf16().count() > 1024
            || !domains.split(',').all(|host| {
                // JavaScript trim also handles BOM and excludes NEL.
                let host = host.trim_matches(|c: char| {
                    (c.is_whitespace() && c != '\u{85}') || c == '\u{feff}'
                });
                host == "[::1]"
                    || (host.len() <= 253
                        && host.split('.').all(|part| {
                            (1..=63).contains(&part.len())
                                && !part.starts_with('-')
                                && !part.ends_with('-')
                                && part.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
                        }))
            }))
    {
        return Err(Error::bad(
            "请填写用英文逗号分隔的 Umami 域名，不含协议、端口或路径",
        ));
    }
    let tag = field(cfg, "umamiTag");
    if tag.len() > 50
        || !tag
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"_.-".contains(&b))
    {
        return Err(Error::bad(
            "Umami 标签限 50 个英文字母、数字、点、下划线或连字符",
        ));
    }
    Ok(())
}

fn validate_reader_services(settings: &Value) -> Result<()> {
    let Some(cfg) = settings.get("readerServices") else {
        return Ok(());
    };
    check_string_fields(
        cfg,
        "comments repository repoId category categoryId communityUrl newsletterUrl analyticsId monitor reportPath",
        "readerServices",
    )?;
    if ["friendIssues", "activity"]
        .iter()
        .any(|k| cfg.get(*k).is_some_and(|v| !v.is_boolean()))
    {
        return Err(Error::bad("readerServices 的互动开关需为布尔值"));
    }
    validate_umami(cfg)?;
    let repo = field(cfg, "repository");
    let provider = field(cfg, "comments");
    if cfg.get("comments").is_some() && !matches!(provider, "off" | "giscus" | "utterances") {
        return Err(Error::bad("请使用有效的评论方式"));
    }
    if !repo.is_empty()
        || cfg["friendIssues"] == true
        || matches!(provider, "giscus" | "utterances")
    {
        let valid = repo.split_once('/').is_some_and(|(owner, name)| {
            (1..=39).contains(&owner.len())
                && !owner.starts_with('-')
                && owner
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'-')
                && (1..=100).contains(&name.len())
                && !matches!(name, "." | "..")
                && name
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"_.-".contains(&b))
        });
        if !valid {
            return Err(Error::bad("请填写 GitHub owner/repository"));
        }
    }
    for key in ["repoId", "categoryId"] {
        let id = field(cfg, key);
        if id.len() > 128
            || !id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"_=-".contains(&b))
            || (provider == "giscus" && id.is_empty())
        {
            return Err(Error::bad("请检查 Giscus 的仓库 ID 和分类 ID"));
        }
    }
    let category = field(cfg, "category");
    if category.encode_utf16().count() > 100 || (provider == "giscus" && category.trim().is_empty())
    {
        return Err(Error::bad("请检查 Giscus 的讨论分类"));
    }
    let origin = field(cfg, "communityUrl");
    if !origin.is_empty() {
        let valid = (origin.starts_with("https://") || origin.starts_with("http://"))
            && !origin.contains(char::is_whitespace)
            && !origin.split_once("://").is_none_or(|(_, rest)| {
                rest.strip_suffix('/').unwrap_or(rest).contains(['/', '\\'])
            })
            && validate_site_root(origin).is_ok()
            && url::Url::parse(origin).is_ok_and(|u| {
                u.scheme() == "https"
                    || matches!(u.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"))
            });
        if !valid {
            return Err(Error::bad("请填写不含路径或凭据的 HTTPS 社区站点地址"));
        }
    }
    let newsletter = field(cfg, "newsletterUrl");
    if !newsletter.is_empty() {
        let valid = newsletter.encode_utf16().count() <= 2048
            && (newsletter.starts_with("https://") || newsletter.starts_with("http://"))
            && !newsletter.contains(char::is_whitespace)
            && !newsletter.contains(['?', '#', '\\'])
            && newsletter
                .split_once("://")
                .is_some_and(|(_, rest)| !rest.starts_with('/'))
            && url::Url::parse(newsletter).is_ok_and(|u| {
                u.username().is_empty()
                    && u.password().is_none()
                    && (u.scheme() == "https"
                        || matches!(u.host_str(), Some("localhost" | "127.0.0.1" | "[::1]")))
            });
        if !valid {
            return Err(Error::bad("请填写不含凭据或参数的 HTTPS 邮件订阅页地址"));
        }
    }
    let analytics = field(cfg, "analyticsId");
    if !analytics.is_empty()
        && !analytics.strip_prefix("G-").is_some_and(|id| {
            (4..=20).contains(&id.len())
                && id
                    .bytes()
                    .all(|b| b.is_ascii_uppercase() || b.is_ascii_digit())
        })
    {
        return Err(Error::bad("请填写 Google Analytics 衡量 ID"));
    }
    let mode = field(cfg, "monitor");
    let path = field(cfg, "reportPath");
    if (cfg.get("monitor").is_some() && !matches!(mode, "off" | "local" | "report"))
        || (mode == "report" && path.is_empty())
        || (!path.is_empty()
            && (path.len() > 180
                || !path.strip_prefix('/').is_some_and(|s| {
                    s.split('/').all(|part| {
                        !part.is_empty()
                            && part
                                .bytes()
                                .all(|b| b.is_ascii_alphanumeric() || b"_-".contains(&b))
                    })
                })))
    {
        return Err(Error::bad("请检查监控方式和同源接收路径"));
    }
    Ok(())
}

pub fn validate_settings(settings: &Value) -> Result<()> {
    if field(settings, "siteTitle").trim().is_empty() || !settings["siteDescription"].is_string() {
        return Err(Error::bad("请填写站名和站点描述"));
    }
    for section in [
        "author",
        "branding",
        "header",
        "pagination",
        "featured",
        "readerServices",
        "footer",
        "theme",
        "seo",
        "articleRoutes",
        "backToTop",
        "sitemap",
        "ogImage",
    ] {
        if settings.get(section).is_some_and(|s| !s.is_object()) {
            return Err(Error::bad(format!("站点设置 {section} 必须是对象")));
        }
    }
    validate_reader_services(settings)?;
    validate_appearance(settings)?;
    validate_languages(settings)?;
    validate_discovery(settings)?;
    if settings["pagination"]
        .get("postsPerPage")
        .is_some_and(|n| n.as_u64().is_none_or(|size| !(1..=1000).contains(&size)))
    {
        return Err(Error::bad(
            "pagination.postsPerPage 必须为 1 至 1000 的整数",
        ));
    }
    for (section, key) in [
        ("header", "heroImageUrl"),
        ("header", "avatarUrl"),
        ("author", "avatarUrl"),
        ("seo", "fallbackOgImage"),
    ] {
        if settings[section].get(key).is_some_and(|v| !valid_image(v)) {
            return Err(Error::bad(format!(
                "{section}.{key} 必须是 HTTP(S) URL 或站内根路径"
            )));
        }
    }
    for (section, keys) in [
        ("header", "title bio avatarHint heroImageHint"),
        ("author", "name avatarHint"),
        ("theme", "bodyFont headlineFont"),
        (
            "footer",
            "text brandName brandDescription madeIn logoIcon brandHref rssLabel rssHref",
        ),
        ("seo", "twitterHandle"),
        (
            "ogImage",
            "slogan primaryColor backgroundColor gradientEndColor textColor secondaryTextColor tertiaryTextColor",
        ),
    ] {
        check_string_fields(&settings[section], keys, section)?;
    }
    for (section, keys) in [
        ("articleRoutes", "postsId postSlug postId"),
        ("footer", "enabled showHalo showRss"),
        ("featured", "enabled"),
        ("sitemap", "enabled"),
    ] {
        for key in keys.split_ascii_whitespace() {
            if settings[section].get(key).is_some_and(|v| !v.is_boolean()) {
                return Err(Error::bad(format!("{section}.{key} 必须为布尔值")));
            }
        }
    }
    if let Some(nav) = settings.get("navigation") {
        check_links(nav, true)?;
    }
    let footer = &settings["footer"];
    for key in ["brandHref", "rssHref"] {
        let href = field(footer, key);
        if !valid_footer_link(href) {
            return Err(Error::bad(format!("footer.{key} 链接无效")));
        }
    }
    let logo = field(footer, "logoIcon");
    // Keep legacy icon identifiers, including names unknown to the current theme.
    let is_name = !logo.contains(['/', ':', '?', '#']);
    if !valid_footer_link(logo) || (!is_name && !valid_image(&footer["logoIcon"])) {
        return Err(Error::bad(
            "页脚图标必须是图标名、站内根路径或 HTTP(S) 图片地址",
        ));
    }
    for key in ["socialLinks", "legalLinks"] {
        if let Some(links) = footer.get(key) {
            check_links(links, false)?;
        }
    }
    if let Some(sections) = footer.get("linkSections") {
        for item in sections
            .as_array()
            .ok_or_else(|| Error::bad("footer.linkSections 必须为列表"))?
        {
            if !item["id"].is_string() || !item["title"].is_string() {
                return Err(Error::bad("页脚分区缺少 ID 或标题"));
            }
            check_links(&item["links"], false)?;
        }
    }
    if let Some(v) = settings.get("categories") {
        let mut ids = HashSet::new();
        for item in v
            .as_array()
            .ok_or_else(|| Error::bad("categories 必须是列表"))?
        {
            if ["id", "name", "color"]
                .iter()
                .any(|k| field(item, k).trim().is_empty())
                || !valid_segment(field(item, "id"))
                || !ids.insert(normal(field(item, "id")))
            {
                return Err(Error::bad("分类缺少 ID、名称、颜色或有重复 ID"));
            }
        }
    }
    if let Some(url) = settings["seo"].get("siteUrl")
        && !url::Url::parse(url.as_str().unwrap_or("")).is_ok_and(|u| {
            matches!(u.scheme(), "http" | "https")
                && u.host_str().is_some()
                && u.query().is_none()
                && u.fragment().is_none()
        })
    {
        return Err(Error::bad("站点网址无效"));
    }
    Ok(())
}

fn valid_image(v: &Value) -> bool {
    let s = v.as_str().unwrap_or("");
    (s.starts_with('/') && !s.starts_with("//"))
        || url::Url::parse(s)
            .is_ok_and(|u| matches!(u.scheme(), "http" | "https") && u.host_str().is_some())
}

fn valid_footer_link(href: &str) -> bool {
    if href.contains('\\') || href.chars().any(char::is_control) {
        return false;
    }
    let href = href.trim();
    if href.starts_with("//") {
        return false;
    }
    // Empty placeholders and relative paths are valid in older YAML.
    let Some((prefix, rest)) = href.split_once(':') else {
        return true;
    };
    if prefix.contains(['/', '?', '#']) {
        return true;
    }
    url::Url::parse(href).is_ok_and(|url| match url.scheme() {
        "http" | "https" => {
            rest.starts_with("//") && !rest.starts_with("///") && url.host_str().is_some()
        }
        "mailto" | "tel" => !rest.trim().is_empty(),
        _ => false,
    })
}

fn check_string_fields(value: &Value, keys: &str, label: &str) -> Result<()> {
    for k in keys.split_ascii_whitespace() {
        if value.get(k).is_some_and(|v| !v.is_string()) {
            return Err(Error::bad(format!("{label}.{k} 必须为字符串")));
        }
    }
    Ok(())
}
fn check_links(value: &Value, nav: bool) -> Result<()> {
    for item in value
        .as_array()
        .ok_or_else(|| Error::bad("站点链接必须为列表"))?
    {
        if !item["id"].is_string() || !item["label"].is_string() {
            return Err(Error::bad("站点链接缺少 ID 或名称"));
        }
        if nav && let Some(items) = item.get("items") {
            check_links(items, true)?;
        }
        if item.get("href").is_some_and(|url| !url.is_string()) {
            return Err(Error::bad("链接地址必须是字符串"));
        }
        if !(item["href"]
            .as_str()
            .is_some_and(|url| !nav || !url.trim().is_empty())
            || nav && item["items"].as_array().is_some_and(|a| !a.is_empty()))
        {
            return Err(Error::bad(format!(
                "「{}」缺少链接地址或子菜单",
                field(item, "label")
            )));
        }
        if !nav && !valid_footer_link(field(item, "href")) {
            return Err(Error::bad(
                "页脚链接无效，请使用站内地址、HTTP(S)、mailto 或 tel",
            ));
        }
    }
    Ok(())
}

// Match the static site's Zod email rule, including the final local-part character.
pub fn valid_email(email: &str) -> bool {
    let Some((local, domain)) = email.split_once('@') else {
        return false;
    };
    let Some((host, tld)) = domain.rsplit_once('.') else {
        return false;
    };
    !local.starts_with('.')
        && !local.contains("..")
        && local
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"_'+-.".contains(&b))
        && local
            .as_bytes()
            .last()
            .is_some_and(|b| b.is_ascii_alphanumeric() || b"_+-".contains(b))
        && host.split('.').all(|label| {
            label
                .as_bytes()
                .first()
                .is_some_and(u8::is_ascii_alphanumeric)
                && label
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'-')
        })
        && tld.len() >= 2
        && tld.bytes().all(|b| b.is_ascii_alphabetic())
}

pub fn validate_friends(friends: &Value) -> Result<()> {
    check_string_fields(friends, "description", "friends")?;
    check_string_fields(
        &friends["applyInfo"],
        "title description email agreement",
        "applyInfo",
    )?;
    if let Some(email) = friends["applyInfo"]["email"].as_str()
        && !valid_email(email)
    {
        return Err(Error::bad("applyInfo.email 必须是有效的邮箱地址"));
    }
    let mut ids = HashSet::new();
    for entry in friends["links"]
        .as_array()
        .ok_or_else(|| Error::bad("缺少友链 links 列表"))?
    {
        if ["id", "name", "description", "avatar", "url"]
            .iter()
            .any(|k| !entry[*k].is_string())
            || !valid_image(&entry["avatar"])
            || url::Url::parse(field(entry, "url")).is_err()
            || !ids.insert(field(entry, "id"))
        {
            return Err(Error::bad("友链字段不完整或 ID 重复"));
        }
    }
    Ok(())
}

pub fn summary(meta: &Value, content: &str) -> Value {
    let mut value = json!({});
    for k in [
        "id",
        "slug",
        "title",
        "excerpt",
        "categoryId",
        "seriesOrder",
        "pageTemplate",
        "imageUrl",
        "imageHint",
        "publishedAt",
        "updatedAt",
    ] {
        if let Some(v) = meta.get(k) {
            value[k] = v.clone();
        }
    }
    for k in ["draft", "pinned", "featured"] {
        value[k] = json!(meta[k] == true);
    }
    value["draft"] = json!(is_draft(meta));
    if let Some(name) = meta["series"].as_str() {
        value["series"] = json!(name.trim());
    }
    if let Some(v) = meta.get("imageUrl") {
        value["coverImage"] = v.clone();
    }
    value["tags"] = json!(tags(meta));
    // Keep card and detail estimates aligned with calculateReadingTime in src/lib/utils.ts.
    let text = if content.is_empty() {
        field(meta, "excerpt")
    } else {
        content
    };
    let mut units = 0usize;
    let mut in_word = false;
    for ch in text.chars() {
        let word = ch.is_ascii_alphabetic();
        if word && !in_word {
            units += 2;
        }
        if ('\u{4e00}'..='\u{9fa5}').contains(&ch) {
            units += 1;
        }
        in_word = word;
    }
    value["readingTime"] = json!(if text.is_empty() {
        0
    } else {
        ((units + 200) / 400).max(1)
    });
    value
}

pub fn tag_aliases<'a>(names: impl IntoIterator<Item = &'a str>) -> BTreeMap<String, String> {
    let mut aliases = BTreeMap::new();
    let mut used = HashSet::new();
    for name in names.into_iter().collect::<std::collections::BTreeSet<_>>() {
        let key = name.nfc().collect::<String>().to_uppercase();
        let stem = key.split('.').next().unwrap_or("");
        if name.len() > 96
            || !portable(name)
            || name.starts_with(['.', '~'])
            || !name
                .chars()
                .all(|c| c.is_alphanumeric() || "._+ ~-".contains(c))
            || matches!(stem, "COM¹" | "COM²" | "COM³" | "LPT¹" | "LPT²" | "LPT³")
            || !used.insert(key)
        {
            aliases.insert(name.to_owned(), format!("~t-{}", hash(name)));
        }
    }
    aliases
}

pub fn reader_categories<'a>(settings: &mut Value, ids: impl IntoIterator<Item = &'a str>) {
    let Some(list) = settings.get_mut("categories").and_then(Value::as_array_mut) else {
        return;
    };
    let mut taken = list
        .iter()
        .map(|v| normal(field(v, "id")))
        .collect::<HashSet<_>>();
    for id in ids.into_iter().collect::<std::collections::BTreeSet<_>>() {
        if id.len() <= 160 && valid_segment(id) && taken.insert(normal(id)) {
            list.push(json!({"id":id, "name":format!("未分类（{id}）"),"color":"#64748b"}));
        }
    }
}

pub fn decorate(article: &mut Value, settings: &Value) {
    if let Some(category) = settings["categories"]
        .as_array()
        .and_then(|cats| cats.iter().find(|c| c["id"] == article["categoryId"]))
    {
        article["category"] = category.clone();
    } else if let Some(id) = article["categoryId"].as_str()
        && id.len() <= 160
        && valid_segment(id)
        && !settings["categories"]
            .as_array()
            .into_iter()
            .flatten()
            .any(|category| normal(field(category, "id")) == normal(id))
    {
        article["category"] = json!({"id":id,"name":format!("未分类（{id}）"),"color":"#64748b"});
    }
}

pub fn public_settings(raw: Value) -> Value {
    let mut settings = crate::publication::settings(&raw);
    if !settings["categories"].is_array() {
        settings["categories"] = json!([]);
    }
    if !settings["articleRoutes"].is_object() {
        settings["articleRoutes"] = json!({});
    }
    for k in ["postsId", "postId", "postSlug"] {
        if !settings["articleRoutes"][k].is_boolean() {
            settings["articleRoutes"][k] = json!(false);
        }
    }
    settings
}

// The public projection deliberately drops an invalid analytics destination.
// Only an authenticated settings form may recover its editable text. Never
// stringify an unexpected object or silently turn a broken address into Cloud.
pub(crate) fn editable_settings(raw: Value) -> Value {
    let services = &raw["readerServices"];
    if !services.is_object() || validate_umami(services).is_ok() {
        return public_settings(raw);
    }
    let mut repair = serde_json::Map::new();
    for key in UMAMI_TEXT.split_ascii_whitespace() {
        if services.get(key).is_some() {
            repair.insert(key.into(), json!(field(services, key)));
        }
    }
    if services.get("umamiEvents").is_some() {
        repair.insert("umamiEvents".into(), json!(services["umamiEvents"] == true));
    }
    repair.insert("umamiEnabled".into(), json!(false));
    repair.insert("umamiRepair".into(), json!("pending"));
    let mut result = public_settings(raw);
    if let Some(fields) = result["readerServices"].as_object_mut() {
        fields.extend(repair);
    }
    result
}

pub fn resolves(meta: &Value, settings: &Value, prefix: &str, key: &str) -> bool {
    let r = &settings["articleRoutes"];
    let slug = field(meta, "slug") == key;
    let id = field(meta, "id") == key;
    match prefix {
        "posts" => slug || id && r["postsId"] == true,
        "post" => slug && r["postSlug"] == true || id && r["postId"] == true,
        _ => false,
    }
}

pub fn edit(current: Option<&Value>, patch: &Value, id: &str) -> Result<Value> {
    if !patch.is_object() {
        return Err(Error::bad("文章必须是对象"));
    }
    let requested = requested_draft(patch)?;
    let now = Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
    let mut meta = current.cloned().unwrap_or_else(|| {
        json!({
            "id":id,"slug":id,"title":"","excerpt":"","contentPath":format!("content/doc/{id}.md"),
            "publishedAt":now,"draft":true
        })
    });
    for k in [
        "slug",
        "title",
        "excerpt",
        "publishedAt",
        "pinned",
        "featured",
        "draft",
        "tags",
        "imageHint",
        "categoryId",
        "seriesOrder",
        "pageTemplate",
        "imageUrl",
    ] {
        if let Some(v) = patch.get(k) {
            if (v.is_null() || v == "")
                && matches!(
                    k,
                    "imageHint" | "categoryId" | "imageUrl" | "seriesOrder" | "pageTemplate"
                )
            {
                meta.as_object_mut().unwrap().remove(k);
            } else if !(v == "" && matches!(k, "publishedAt" | "slug")) {
                meta[k] = v.clone();
            }
        }
    }
    if let Some(v) = patch.get("series") {
        if v.is_null() || v.as_str().is_some_and(|name| name.trim().is_empty()) {
            let fields = meta.as_object_mut().unwrap();
            fields.remove("series");
            fields.remove("seriesOrder");
        } else {
            meta["series"] = json!(v.as_str().unwrap_or("").trim());
        }
    }
    if patch.get("imageUrl").is_none()
        && let Some(v) = patch.get("coverImage")
    {
        if v.is_null() || v == "" {
            meta.as_object_mut().unwrap().remove("imageUrl");
        } else {
            meta["imageUrl"] = v.clone();
        }
    }
    if patch.get("categoryId").is_none()
        && let Some(v) = patch.get("category")
    {
        let category = v.as_str().or_else(|| v["id"].as_str()).unwrap_or("");
        if category.is_empty() {
            meta.as_object_mut().unwrap().remove("categoryId");
        } else {
            meta["categoryId"] = json!(category);
        }
    }
    if patch["status"] == "scheduled"
        && date_ms(field(&meta, "publishedAt"))? <= Utc::now().timestamp_millis()
    {
        return Err(Error::bad("定时发布需要有效的未来时间"));
    }
    meta["draft"] = json!(requested.unwrap_or_else(|| is_draft(&meta)));
    meta.as_object_mut().unwrap().remove("status");
    if current.is_some() {
        meta["updatedAt"] = json!(now);
    }
    validate_meta(&meta)?;
    normalize_tags(&mut meta);
    Ok(meta)
}

#[derive(Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct List {
    pub page: u32,
    pub page_size: u32,
    pub q: String,
    pub category: String,
    pub tag: String,
    pub status: String,
    pub sort: String,
    pub featured: Option<bool>,
    pub pinned: Option<bool>,
}

pub fn warn_categories(settings: &Value, doc: &Value) -> Vec<String> {
    let cats: HashMap<_, _> = settings["categories"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|cat| (field(cat, "id"), cat))
        .collect();
    doc["articles"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|m| {
            let cat = field(m, "categoryId");
            (!cat.is_empty() && !cats.contains_key(cat))
                .then(|| format!("文章 {} 引用了未定义分类 {cat}，已保留原值", field(m, "id")))
        })
        .collect()
}
