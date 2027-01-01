// Only reader-facing fields cross this boundary. Keep imported source bytes
// separately so owner-only extensions cannot become public through API/export.
use crate::app::{Error, Result};
use crate::site::*;
use percent_encoding::percent_decode_str;
use pulldown_cmark::{Options, Parser, html};
use quick_xml::{Reader, events::Event};
use serde_json::{Value, json};
use std::collections::HashSet;

fn pick(src: &Value, fields: &str) -> Value {
    let mut object = json!({});
    for name in fields.split_ascii_whitespace() {
        if let Some(v) = src.get(name)
            && !v.is_object()
            && !v.is_array()
            && !v.is_null()
        {
            object[name] = v.clone();
        }
    }
    object
}
fn map_array(src: &Value, convert: impl Fn(&Value) -> Value) -> Value {
    Value::Array(src.as_array().into_iter().flatten().map(convert).collect())
}
fn strings(src: &Value) -> Value {
    map_array(src, |v| json!(v.as_str().unwrap_or("")))
}
fn nav(item: &Value) -> Value {
    let mut output = pick(item, "id label href");
    if item["items"].is_array() {
        output["items"] = map_array(&item["items"], nav);
    }
    output
}
fn default_fields(target: &mut Value, defaults: Value) {
    for (k, v) in defaults.as_object().unwrap() {
        if target[k].is_null() {
            target[k] = v.clone();
        }
    }
}

pub fn settings(src: &Value) -> Value {
    let mut out = pick(src, "siteTitle siteDescription");
    out["navigation"] = map_array(&src["navigation"], nav);
    out["categories"] = map_array(&src["categories"], |cat| pick(cat, "id name color"));
    if let Some(lang) = src.get("i18n") {
        let mut copy = pick(lang, "enabled defaultLanguage");
        if let Some(en) = lang.get("en") {
            let mut text = pick(
                en,
                "siteTitle siteDescription heroTitle bio author footerName footerDescription footerText",
            );
            for key in ["navigation", "categories"] {
                if let Some(items) = en.get(key) {
                    text[key] = map_array(items, |item| pick(item, "id label"));
                }
            }
            copy["en"] = text;
        }
        if let Some(posts) = lang.get("posts") {
            copy["posts"] = map_array(posts, |pair| pick(pair, "zh en"));
        }
        out["i18n"] = copy;
    }
    for (section, keys) in [
        (
            "header",
            "heroImageUrl heroImageHint avatarUrl avatarHint title bio",
        ),
        ("author", "name avatarUrl avatarHint"),
        ("branding", "logoUrl faviconUrl"),
        (
            "footer",
            "enabled text brandName brandDescription brandHref logoIcon madeIn showHalo showRss rssLabel rssHref",
        ),
        (
            "theme",
            "bodyFont headlineFont primaryColor season layout readingWidth cardRadius cardGap",
        ),
        ("pagination", "postsPerPage"),
        ("articleRoutes", "postsId postSlug postId"),
        ("backToTop", "showAfter"),
        ("featured", "enabled"),
        (
            "readerServices",
            "comments repository repoId category categoryId friendIssues activity communityUrl newsletterUrl analyticsId umamiEnabled umamiWebsiteId umamiScriptUrl umamiHostUrl umamiDomains umamiTag umamiEvents monitor reportPath",
        ),
        (
            "seo",
            "siteUrl ogImageGenerationLimit ogImageCacheLimit fallbackOgImage twitterHandle",
        ),
        (
            "ogImage",
            "slogan primaryColor backgroundColor gradientEndColor textColor secondaryTextColor tertiaryTextColor",
        ),
        ("sitemap", "enabled changefreq priority"),
    ] {
        if src[section].is_object() {
            out[section] = pick(&src[section], keys);
        }
    }
    // Older stores can contain values written before validation existed.
    // Dropping just a malformed host, domain list or switch in pick() would
    // activate Cloud or broaden tracking for the remaining valid website ID.
    if let Some(fields) = out.get_mut("readerServices").and_then(Value::as_object_mut)
        && validate_umami(&src["readerServices"]).is_err()
    {
        fields.retain(|key, _| !key.starts_with("umami"));
    }
    if src["theme"]["seasons"].is_object() {
        let mut seasons = json!({});
        for key in SEASONS {
            let config = &src["theme"]["seasons"][key];
            if config.is_object() {
                seasons[key] = pick(config, "primaryColor heroImageUrl");
            }
        }
        out["theme"]["seasons"] = seasons;
    }
    if let Some(seo) = out.get_mut("seo") {
        let fallback = src["header"]["heroImageUrl"]
            .as_str()
            .unwrap_or("/favicon.ico");
        default_fields(seo, json!({"fallbackOgImage":fallback}));
        if src["seo"]["keywords"].is_array() {
            seo["keywords"] = strings(&src["seo"]["keywords"]);
        }
        if src["seo"]["rss"].is_object() {
            seo["rss"] = pick(&src["seo"]["rss"], "enabled title description");
        }
    }
    let title = field(src, "siteTitle");
    let photo = src["header"]["avatarUrl"]
        .as_str()
        .unwrap_or("/favicon.ico");
    default_fields(
        &mut out["author"],
        json!({"name":title,"avatarUrl":photo,"avatarHint":title}),
    );
    default_fields(
        &mut out["header"],
        json!({"title":title,"bio":"","avatarUrl":photo,"avatarHint":title,"heroImageUrl":photo,"heroImageHint":title}),
    );
    default_fields(&mut out["pagination"], json!({"postsPerPage":10}));
    default_fields(
        &mut out["theme"],
        json!({"bodyFont":"PT Sans","headlineFont":"Space Grotesk"}),
    );
    default_fields(
        &mut out["footer"],
        json!({
            "enabled":true,"text":"","brandName":title,"brandDescription":"","brandHref":"/",
            "logoIcon":"Code","madeIn":"","showHalo":true,"showRss":true,
            "rssLabel":"订阅 RSS","rssHref":""
        }),
    );
    for key in ["legalLinks", "socialLinks"] {
        out["footer"][key] = map_array(&src["footer"][key], |link| pick(link, "id label href"));
    }
    out["footer"]["linkSections"] = map_array(&src["footer"]["linkSections"], |section| {
        let mut result = pick(section, "id title");
        result["links"] = map_array(&section["links"], |link| pick(link, "id label href"));
        result
    });
    out
}

pub fn friends(src: &Value) -> Value {
    let mut out = pick(src, "description");
    default_fields(&mut out, json!({"description":""}));
    out["applyInfo"] = pick(&src["applyInfo"], "title description email agreement");
    default_fields(
        &mut out["applyInfo"],
        json!({"title":"申请友链","description":"","email":"noreply@example.invalid"}),
    );
    out["links"] = map_array(&src["links"], |entry| {
        let mut item = pick(entry, "id name description avatar url");
        if entry["tags"].is_array() {
            item["tags"] = strings(&entry["tags"]);
        }
        item
    });
    out
}

fn meta(src: &Value) -> Value {
    let mut out = pick(
        src,
        "id slug title contentPath publishedAt updatedAt excerpt categoryId imageUrl imageHint draft pinned featured status series seriesOrder pageTemplate",
    );
    if src["tags"].is_array() {
        out["tags"] = json!(crate::site::tags(src));
    }
    out
}

// A copied public link may be pasted into a post or used as a cover.
// Match the saved site's origin and deployment directory, not the API host.
pub(crate) fn media_base(settings: &Value) -> Option<url::Url> {
    let base = crate::public::base_address(field(&settings["seo"], "siteUrl")).ok()?;
    url::Url::parse(&base).ok()
}

fn local_asset(src: &str, base: Option<&url::Url>) -> Option<String> {
    let path = src.trim().split(['?', '#']).next()?;
    let resolve = |path: &str, root: &str| {
        let decoded = percent_decode_str(path).decode_utf8().ok()?;
        let local = decoded.strip_prefix(root)?.strip_prefix('/')?;
        crate::media::media_type(local)?;
        Some(format!("public/{local}"))
    };
    if path.starts_with('/') {
        return resolve(path, "");
    }
    let url = url::Url::parse(path).ok()?;
    if !url.username().is_empty() || url.password().is_some() {
        return None;
    }
    let local = |base: &url::Url| {
        if url.origin() != base.origin() {
            return None;
        }
        let root = percent_decode_str(base.path()).decode_utf8().ok()?;
        resolve(url.path(), root.trim_end_matches('/'))
    };
    base.and_then(local).or_else(|| {
        // The runtime preview address may differ from the persistent address.
        let preview = std::env::var("CMS_SITE_URL").ok()?;
        local(&url::Url::parse(&preview).ok()?)
    })
}

fn add_asset(set: &mut HashSet<String>, src: &str, base: Option<&url::Url>) {
    if let Some(asset) = local_asset(src, base) {
        set.insert(asset);
    }
}

pub fn article_images(m: &Value, body: &str, base: Option<&url::Url>) -> HashSet<String> {
    article_assets(m, body, base).0
}

/// Also return the first suspect local path for the migration preview. The
/// diagnostic is advisory only and must never make another asset public.
pub(super) fn article_assets(
    m: &Value,
    body: &str,
    base: Option<&url::Url>,
) -> (HashSet<String>, Option<String>) {
    let mut paths = HashSet::new();
    let mut warning = None;
    let mut add = |url: &str| {
        let url = url.trim();
        let local = match url.strip_prefix("../") {
            Some(relative) if !relative.starts_with('/') => {
                local_asset(&format!("/{relative}"), base)
            }
            Some(_) => None,
            None => local_asset(url, base),
        };
        if let Some(asset) = local {
            if warning.is_none()
                && crate::media::reserved_route(&asset)
                && !asset.starts_with("public/og/")
            {
                warning = Some(asset["public".len()..].chars().take(120).collect());
            }
            paths.insert(asset);
        } else if warning.is_none() && !url.starts_with("//") && !url.contains(':') {
            let path = url.split(['?', '#']).next().unwrap_or("");
            if let Some((_, ext)) = path.rsplit_once('.')
                && crate::media::formats::known_extension(ext)
            {
                warning = Some(path.chars().take(120).collect());
            }
        }
    };
    add(field(m, "imageUrl"));
    if !body.contains(['/', '.']) {
        return (paths, warning);
    }
    for url in crate::workspace::media_links::bare_urls(body) {
        add(url);
    }
    // Resolve references and multiline destinations with the same CommonMark
    // parser as the document renderer. Code and escaped markup become text.
    let options =
        Options::ENABLE_TABLES | Options::ENABLE_STRIKETHROUGH | Options::ENABLE_TASKLISTS;
    let mut rendered = String::new();
    html::push_html(&mut rendered, Parser::new_ext(body, options));

    // Read only real URL attributes, including those in inline HTML. HTML
    // permits void elements such as <img> without a corresponding end tag.
    let mut reader = Reader::from_str(&rendered);
    reader.config_mut().check_end_names = false;
    reader.config_mut().allow_unmatched_ends = true;
    let mut skip = None::<Vec<u8>>;
    while let Ok(event) = reader.read_event() {
        if matches!(event, Event::Eof) {
            break;
        }
        if let Some(name) = &skip {
            if matches!(event, Event::End(tag) if tag.name().as_ref().eq_ignore_ascii_case(name)) {
                skip = None;
            }
            continue;
        }
        let open = matches!(event, Event::Start(_));
        let (Event::Start(tag) | Event::Empty(tag)) = event else {
            continue;
        };
        let name = tag.name().as_ref().to_ascii_lowercase();
        let attrs: &[&[u8]] = match name.as_slice() {
            b"a" => &[b"href"],
            b"img" | b"source" => &[b"src", b"srcset"],
            b"audio" => &[b"src"],
            b"video" => &[b"src", b"poster"],
            b"code" | b"pre" | b"script" | b"style" | b"textarea" | b"title" | b"iframe"
            | b"template" | b"noscript"
                if open =>
            {
                skip = Some(name);
                continue;
            }
            _ => continue,
        };
        for key in attrs {
            if let Some(attr) = tag
                .html_attributes()
                .flatten()
                .find(|a| a.key.as_ref().eq_ignore_ascii_case(key))
                && let Ok(url) = attr.unescape_value()
            {
                if *key == b"srcset" {
                    for src in crate::workspace::media_links::srcset_urls(&url) {
                        add(src);
                    }
                } else {
                    add(&url);
                }
            }
        }
    }
    (paths, warning)
}

fn link_assets(
    set: &mut HashSet<String>,
    items: &Value,
    navigation: bool,
    base: Option<&url::Url>,
) {
    for item in items.as_array().into_iter().flatten() {
        if navigation || !field(item, "label").trim().is_empty() {
            add_asset(set, field(item, "href"), base);
        }
        if navigation && item["items"].is_array() {
            link_assets(set, &item["items"], true, base);
        }
    }
}

pub fn site_images(key: &str, data: &Value, base: Option<&url::Url>) -> HashSet<String> {
    let mut set = HashSet::new();
    if key == SETTINGS {
        for (section, k) in [
            ("header", "heroImageUrl"),
            ("header", "avatarUrl"),
            ("author", "avatarUrl"),
            ("branding", "logoUrl"),
            ("branding", "faviconUrl"),
            ("seo", "fallbackOgImage"),
        ] {
            add_asset(&mut set, field(&data[section], k), base);
        }
        link_assets(&mut set, &data["navigation"], true, base);
        let footer = &data["footer"];
        if footer["enabled"] != false {
            add_asset(&mut set, field(footer, "logoIcon"), base);
            add_asset(&mut set, field(footer, "brandHref"), base);
            if footer["showRss"] != false {
                add_asset(&mut set, field(footer, "rssHref"), base);
            }
            for key in ["socialLinks", "legalLinks"] {
                link_assets(&mut set, &footer[key], false, base);
            }
            for section in footer["linkSections"].as_array().into_iter().flatten() {
                link_assets(&mut set, &section["links"], false, base);
            }
        }
        // All configured seasons are public, including those that become
        // active later or in a different timezone.
        for season in SEASONS {
            add_asset(
                &mut set,
                field(&data["theme"]["seasons"][season], "heroImageUrl"),
                base,
            );
        }
    } else {
        for f in data["links"].as_array().into_iter().flatten() {
            add_asset(&mut set, field(f, "avatar"), base);
        }
    }
    set
}

pub fn filter_translations(settings: &mut Value, doc: &Value, now: i64) -> Result<()> {
    if let Some(pairs) = settings
        .pointer_mut("/i18n/posts")
        .and_then(Value::as_array_mut)
    {
        let slugs: HashSet<&str> = articles(doc)?
            .iter()
            .filter(|a| visible(a, now))
            .map(|a| field(a, "slug"))
            .collect();
        pairs.retain(|pair| slugs.contains(field(pair, "zh")) && slugs.contains(field(pair, "en")));
    }
    Ok(())
}

pub fn published(mut files: Files, now: i64) -> Result<Files> {
    let old_settings = document(&files, SETTINGS)?;
    let old_friends = document(&files, FRIENDS)?;
    let old_doc = document(&files, DOC)?;
    let mut settings = settings(&old_settings);
    filter_translations(&mut settings, &old_doc, now)?;
    let friends = friends(&old_friends);
    let site = media_base(&settings);
    let base = site.as_ref();
    let mut keep = site_images(SETTINGS, &settings, base);
    keep.extend(site_images(FRIENDS, &friends, base));
    if let Some(about) = files.get(ABOUT) {
        let text = std::str::from_utf8(about)
            .map_err(|_| Error::bad("content/about.md 需要使用 UTF-8 编码"))?;
        keep.insert(ABOUT.to_owned());
        keep.extend(article_images(&Value::Null, text, base));
    }
    let mut exported = Vec::new();
    for original in articles(&old_doc)?.iter().filter(|m| visible(m, now)) {
        let item = meta(original);
        let path = article_path(field(&item, "contentPath"))?;
        let content = files.get(&path).ok_or_else(Error::missing)?;
        keep.extend(article_images(
            &item,
            std::str::from_utf8(content).map_err(|_| Error::bad("正文不是 UTF-8"))?,
            base,
        ));
        keep.insert(path);
        exported.push(item);
    }
    let mut doc = json!({"articles":exported});
    let mut pages = Vec::new();
    for original in crate::pages::items(&old_doc)?
        .iter()
        .filter(|p| visible(p, now))
    {
        let page = meta(original);
        let path = article_path(field(&page, "contentPath"))?;
        let source = files.get(&path).ok_or_else(Error::missing)?;
        keep.extend(article_images(
            &page,
            std::str::from_utf8(source).map_err(|_| Error::bad("页面文件需要 UTF-8 编码"))?,
            base,
        ));
        keep.insert(path);
        pages.push(page);
    }
    if !pages.is_empty() || old_doc.get("pages").is_some() {
        doc["pages"] = Value::Array(pages);
    }
    files.retain(|path, _| CONFIGS.contains(&path.as_str()) || keep.contains(path));
    for (key, old, new) in [
        (SETTINGS, old_settings, settings),
        (FRIENDS, old_friends, friends),
        (DOC, old_doc, doc),
    ] {
        if old != new {
            files.insert(key.into(), yaml(&new)?);
        }
    }
    Ok(files)
}
