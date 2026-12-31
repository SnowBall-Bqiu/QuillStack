use super::{Identity, api_root, document_head, escape, resolve_meta, root, segment};
use crate::{
    app::{App, Error, Result},
    db, pages,
    site::{ABOUT, FRIENDS, List, article_path, field, summary, valid_artwork_url, visible},
};
use axum::{
    extract::{Path, State},
    http::{StatusCode, Uri, header::CACHE_CONTROL},
    response::{Html, IntoResponse, Response},
};
use chrono::Utc;
use pulldown_cmark::{CowStr, Event, Options, Parser, Tag, html};
use serde_json::{Value, json};

fn markdown(source: &str, site: &str, api: &str) -> String {
    fn destination<'a>(url: CowStr<'a>, site: &url::Url, api: &str, image: bool) -> CowStr<'a> {
        match site.join(&url) {
            Ok(parsed) if matches!(parsed.scheme(), "https" | "http") => {
                if (image || url.starts_with("/uploads/") || url.starts_with("/files/"))
                    && url.starts_with('/')
                    && !url.starts_with("//")
                    && !url.contains('\\')
                {
                    return format!("{api}{url}").into();
                }
                url
            }
            Ok(parsed) if !image && parsed.scheme() == "mailto" => url,
            _ => "#".into(),
        }
    }
    let Ok(base) = url::Url::parse(site) else {
        return escape(source);
    };
    let options =
        Options::ENABLE_TABLES | Options::ENABLE_STRIKETHROUGH | Options::ENABLE_TASKLISTS;
    let events = Parser::new_ext(source, options).filter_map(|event| match event {
        Event::Html(_) | Event::InlineHtml(_) => None,
        Event::Start(Tag::Link {
            link_type,
            dest_url,
            title,
            id,
        }) => Some(Event::Start(Tag::Link {
            link_type,
            dest_url: destination(dest_url, &base, api, false),
            title,
            id,
        })),
        Event::Start(Tag::Image {
            link_type,
            dest_url,
            title,
            id,
        }) => Some(Event::Start(Tag::Image {
            link_type,
            dest_url: destination(dest_url, &base, api, true),
            title,
            id,
        })),
        event => Some(event),
    });
    let mut html = String::new();
    html::push_html(&mut html, events);
    html
}

const STYLES: &str = r#"<link rel="stylesheet" href="/assets/site.css"><link rel="stylesheet" href="/assets/reader.css">"#;

fn favicon(settings: &serde_json::Value) -> Result<String> {
    let url = field(&settings["branding"], "faviconUrl");
    if url.is_empty() || !valid_artwork_url(url) {
        return Ok("/favicon.ico".to_string());
    }
    if url.starts_with('/') {
        return Ok(format!("{}{url}", api_root(&root(settings)?)?));
    }
    Ok(url.to_string())
}

fn shell(lang: &str, head: &str, article: &str, icon: &str) -> String {
    let icon = escape(icon);
    format!(
        r#"<!doctype html><html lang="{lang}"><head>{head}{STYLES}<link rel="icon" href="{icon}"></head>
<body class="bg-background text-foreground">
{article}<div id="app" role="presentation"></div>
<script type="module" src="/assets/reader.js"></script></body></html>"#
    )
}

fn card_links(items: &[Value]) -> String {
    items
        .iter()
        .map(|item| {
            format!(
                r#"<li><a href="/posts/{}">{}</a></li>"#,
                segment(field(item, "slug")),
                escape(field(item, "title"))
            )
        })
        .collect()
}

// Keep server metadata, crawlable links and HTTP status in sync with the
// reader app. Only fetch the requested page of articles, including on home.
async fn listing(
    conn: &mut sqlx::AnyConnection,
    settings: &Value,
    route: &str,
    uri: &Uri,
) -> Result<Option<String>> {
    let parts: Vec<_> = route.split('/').collect();
    let (base, path_page) = match parts.as_slice() {
        ["page", n] => ("", Some(*n)),
        ["category" | "tags", _, "page", n] | ["search", "page", n] => {
            (route.rsplit_once("/page/").unwrap().0, Some(*n))
        }
        _ => (route, None),
    };
    let query = |key: &str| {
        url::form_urlencoded::parse(uri.query().unwrap_or_default().as_bytes())
            .find(|(k, _)| k == key)
            .map(|(_, value)| value.into_owned())
    };
    let query_page = query("page");
    let mut title = String::new();
    let identity = Identity::new(settings, None);
    let mut description = identity.description.to_string();
    let mut path = format!("/{base}");
    let mut links = String::new();
    let now = Utc::now().timestamp_millis();
    let mut list = List {
        page_size: settings["pagination"]["postsPerPage"]
            .as_u64()
            .unwrap_or(10)
            .clamp(1, 1000) as u32,
        ..Default::default()
    };
    let mut show_list = false;
    match base {
        "" => {
            title.push_str(identity.title);
            show_list = true;
        }
        "account" => title.push_str(identity.text("读者账号", "Account")),
        "search" => {
            title.push_str(identity.text("站内搜索", "Search"));
            list.q = query("q")
                .unwrap_or_default()
                .trim()
                .chars()
                .take(200)
                .collect();
            list.sort = if query("sort").as_deref() == Some("date") {
                "date"
            } else {
                "relevance"
            }
            .into();
            show_list = !list.q.is_empty();
        }
        "about" => {
            title.push_str(identity.text("关于", "About"));
            let translated = field(&settings["i18n"]["en"], "bio").trim();
            description = if identity.lang == "en" && !translated.is_empty() {
                translated
            } else {
                field(&settings["header"], "bio")
            }
            .to_string();
            if let Some(bytes) = db::file(conn, ABOUT).await? {
                let src = std::str::from_utf8(&bytes).map_err(|_| Error::bad("关于页编码错误"))?;
                let site = root(settings)?;
                links = markdown(src, &site, &api_root(&site)?);
            }
        }
        "archives" => {
            title.push_str(identity.text("文章归档", "Archives"));
            links = card_links(&db::archive(conn, now).await?);
        }
        "friends" => {
            title.push_str(identity.text("友情链接", "Friends"));
            let friends = db::config(conn, FRIENDS).await?;
            description = field(&friends, "description").to_string();
            for item in friends["links"].as_array().into_iter().flatten() {
                links += &format!("<li>{}</li>", escape(field(item, "name")));
            }
        }
        "category" => {
            title.push_str(identity.text("文章分类", "Categories"));
            for item in settings["categories"].as_array().into_iter().flatten() {
                links += &format!(
                    r#"<li><a href="/category/{}">{}</a></li>"#,
                    segment(field(item, "id")),
                    escape(&identity.category(item))
                );
            }
        }
        "tags" => {
            title.push_str(identity.text("标签云", "Tags"));
            let counts = db::tag_counts(conn, now).await?;
            let aliases = crate::site::tag_aliases(counts.iter().map(|t| field(t, "name")));
            for item in counts {
                let label = field(&item, "name");
                links += &format!(
                    r#"<li><a href="/tags/{}">{}</a></li>"#,
                    segment(aliases.get(label).map_or(label, String::as_str)),
                    escape(label)
                );
            }
        }
        _ => {
            let Some((kind, key)) = base.split_once('/') else {
                return Ok(None);
            };
            if key.is_empty() || key.contains('/') || !matches!(kind, "category" | "tags") {
                return Ok(None);
            }
            path = format!("/{kind}/{}", segment(key));
            if kind == "category" {
                let category = settings["categories"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .find(|c| c["id"] == key)
                    .ok_or_else(Error::missing)?;
                title.push_str(&identity.category(category));
                list.category = key.into();
            } else {
                let counts = db::tag_counts(conn, now).await?;
                let aliases = crate::site::tag_aliases(counts.iter().map(|t| field(t, "name")));
                let label = aliases
                    .iter()
                    .find(|(_, slug)| *slug == key)
                    .map_or(key, |(name, _)| name);
                path = format!(
                    "/tags/{}",
                    segment(aliases.get(label).map_or(label, String::as_str))
                );
                title = format!("{} · {label}", identity.text("标签", "Tag"));
                list.tag = label.into();
            }
            list.sort = "date".into();
            show_list = true;
        }
    }
    if show_list {
        let mut page = match path_page {
            Some(n) if base != "search" => n
                .parse::<u32>()
                .ok()
                .filter(|p| *p >= 2)
                .ok_or_else(Error::missing)?,
            _ => path_page
                .or(query_page.as_deref())
                .filter(|s| s.bytes().all(|b| b.is_ascii_digit()))
                .and_then(|s| s.parse::<u32>().ok())
                .unwrap_or(1)
                .max(1),
        };
        list.page = page;
        let mut result = db::list(conn, &list, false).await?;
        if page > 1
            && (base == "search" || path_page.is_none())
            && result["items"].as_array().is_some_and(Vec::is_empty)
        {
            page = if base == "search" {
                result["total"]
                    .as_u64()
                    .unwrap_or(0)
                    .div_ceil(list.page_size as u64)
                    .max(1) as u32
            } else {
                1
            };
            list.page = page;
            result = db::list(conn, &list, false).await?;
        }
        let items = result["items"].as_array().unwrap();
        if items.is_empty() && (page > 1 || !list.tag.is_empty()) {
            return Err(Error::missing());
        }
        if !list.tag.is_empty() || !list.category.is_empty() {
            description = if identity.lang == "en" {
                format!("{title} · {} posts", result["total"])
            } else {
                format!("{title}，共 {} 篇文章", result["total"])
            };
        }
        if page > 1 && base != "search" {
            title += &if identity.lang == "en" {
                format!(" · Page {page}")
            } else {
                format!(" · 第 {page} 页")
            };
            path = format!("{}/page/{page}", path.trim_end_matches('/'));
        }
        links = card_links(items);
    }
    let mut head = document_head(
        settings,
        &json!({"title":title,"excerpt":description}),
        &path,
        "/share/images/site",
    )?;
    if matches!(base, "search" | "account") {
        head.push_str(r#"<meta name="robots" content="noindex">"#);
    }
    if base != "about" && !links.is_empty() {
        links = format!("<ul>{links}</ul>");
    }
    let html = format!(
        r#"<main id="reader-fallback" class="mx-auto max-w-3xl px-5 py-12"><h1 class="my-6 text-3xl font-bold">{}</h1><p>{}</p>{links}</main>"#,
        escape(&title),
        escape(&description)
    );
    Ok(Some(shell(
        identity.lang,
        &head,
        &html,
        &favicon(settings)?,
    )))
}

async fn document(app: &App, path: &str, uri: &Uri) -> Result<String> {
    let mut tx = app.pool.begin().await?;
    let route = path.trim_end_matches('/');
    let now = Utc::now().timestamp_millis();
    let (prefix, key) = route.split_once('/').unwrap_or((route, ""));
    let is_page = prefix == "pages";
    let mut settings = match app.settings(&mut tx).await {
        Err(Error(StatusCode::NOT_FOUND, _)) if route.is_empty() => {
            return Ok(r#"<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>安装 QuillStack</title><meta name="robots" content="noindex"></head><body><a href="/admin/">进入后台配置站点</a></body></html>"#.into());
        }
        result => result?,
    };
    if route.is_empty() && root(&settings).is_err() {
        return Ok(r#"<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>补全站点公开地址</title><meta name="robots" content="noindex"></head><body><h1>站点配置尚未完成</h1><p>请在站点设置中填写域名根目录作为公开地址，或配置 CMS_SITE_URL。</p><a href="/admin/">进入站点设置</a></body></html>"#.into());
    }
    if prefix == "category" {
        let (_, counts) = db::category_counts(&mut tx, now).await?;
        crate::site::reader_categories(&mut settings, counts.keys().map(String::as_str));
    }
    if !matches!(prefix, "posts" | "post" | "pages") {
        if let Some(html) = listing(&mut tx, &settings, route, uri).await? {
            return Ok(html);
        }
        let path = format!("/{route}");
        let plugin = crate::plugins::page_for_path(&mut tx, &path).await?;
        let title = field(&plugin, "title");
        let description = field(&plugin, "summary");
        let image = format!(
            "/share/images/plugins/{}/{}",
            segment(field(&plugin, "pluginId")),
            segment(field(&plugin, "id"))
        );
        let head = document_head(
            &settings,
            &json!({"title":title,"excerpt":description}),
            &path,
            &image,
        )?;
        let fallback = format!(
            r#"<main id="reader-fallback" class="mx-auto max-w-3xl px-5 py-12"><h1>{}</h1><p>{}</p></main>"#,
            escape(title),
            escape(description)
        );
        return Ok(shell(
            Identity::new(&settings, None).lang,
            &head,
            &fallback,
            &favicon(&settings)?,
        ));
    }
    if key.is_empty() || key.contains('/') {
        return Err(Error::missing());
    }
    let meta = if is_page {
        let meta = pages::get(&mut tx, key, true).await?;
        if !visible(&meta, now) || field(&meta, "slug") != key {
            return Err(Error::missing());
        }
        meta
    } else {
        resolve_meta(&mut tx, &settings, prefix, key, now).await?
    };
    let raw = app
        .read_file(&mut tx, &article_path(field(&meta, "contentPath"))?)
        .await?;
    let body = std::str::from_utf8(&raw).map_err(|_| Error::bad("正文编码错误"))?;
    let card = summary(&meta, body);
    let canonical = format!(
        "/{}/{}",
        if is_page { "pages" } else { "posts" },
        segment(field(&meta, "slug"))
    );
    let image = format!(
        "/share/images/{}/{}",
        if is_page { "pages" } else { "articles" },
        segment(field(&meta, "id"))
    );
    let head = document_head(&settings, &card, &canonical, &image)?;
    let site = root(&settings)?;
    let identity = Identity::new(&settings, (!is_page).then(|| field(&meta, "slug")));
    let lang = identity.lang;
    let article = format!(
        r#"<main id="reader-fallback" class="mx-auto max-w-3xl px-5 py-12"><a href="/" class="underline">{}</a>
<article lang="{lang}"><h1 class="my-6 text-3xl font-bold">{}</h1><div class="reader-prose">{}</div></article></main>"#,
        escape(identity.title),
        escape(field(&meta, "title")),
        markdown(body, &site, &api_root(&site)?),
    );
    Ok(shell(lang, &head, &article, &favicon(&settings)?))
}

pub async fn reader_home(State(app): State<App>, uri: Uri) -> Result<Response> {
    response(&app, "", &uri).await
}

pub async fn reader_document(
    State(app): State<App>,
    Path(path): Path<String>,
    uri: Uri,
) -> Result<Response> {
    response(&app, &path, &uri).await
}

// A missing route must keep HTTP 404 even when the API or browser storage
// is unavailable. Use the site's default text first. This small, fixed script
// only switches to the alternative locale. It includes no site-supplied text.
pub(super) fn missing_page(settings: &Value) -> String {
    let identity = Identity::new(settings, None);
    let title = identity.text("找不到页面", "Page not found");
    let back = identity.text("返回首页", "Back home");
    let archives = identity.text("查看归档", "Browse archives");
    let lang = identity.lang;
    let localize = if settings["i18n"]["enabled"] == true {
        r#"<script>
try {
  const lang = localStorage.getItem("qs.readerLanguage");
  if ((lang === "en" || lang === "zh-CN") && lang !== document.documentElement.lang) {
    const english = lang === "en";
    document.documentElement.lang = lang;
    document.title = english ? "Page not found" : "找不到页面";
    document.querySelector("main h1").textContent = document.title;
    document.getElementById("home").textContent = english ? "Back home" : "返回首页";
    document.getElementById("archives").textContent = english ? "Browse archives" : "查看归档";
  }
} catch {}
</script>"#
    } else {
        ""
    };
    format!(
        r#"<!doctype html><html lang="{lang}"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">
<title>{title}</title>{STYLES}<link rel="icon" href="/favicon.ico"></head><body class="bg-background text-foreground">
<main class="p-16 text-center"><h1 class="mb-6 text-2xl">{title}</h1>
<a id="home" class="underline" href="/">{back}</a> · <a id="archives" class="underline" href="/archives">{archives}</a></main>{localize}</body></html>"#
    )
}

async fn response(app: &App, path: &str, uri: &Uri) -> Result<Response> {
    let (status, html) = match document(app, path, uri).await {
        Ok(html) => (StatusCode::OK, html),
        Err(Error(StatusCode::NOT_FOUND, _)) => {
            let mut conn = app.pool.acquire().await?;
            let settings = match app.settings(&mut conn).await {
                Ok(data) => data,
                Err(Error(StatusCode::NOT_FOUND, _)) => Value::Null,
                Err(error) => return Err(error),
            };
            (StatusCode::NOT_FOUND, missing_page(&settings))
        }
        Err(error) => return Err(error),
    };
    Ok((status, [(CACHE_CONTROL, "no-store")], Html(html)).into_response())
}
