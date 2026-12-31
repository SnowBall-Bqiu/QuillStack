use super::*;
use crate::{pages, publication};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;

// One pass collects all linked paths for missing-file diagnostics and marks
// which ones become publicly readable at this point in time.
fn asset_refs(
    files: &Files,
    doc: &Value,
    now: i64,
    mut warnings: Option<&mut Vec<String>>,
) -> Result<BTreeMap<String, bool>> {
    let mut paths = BTreeMap::new();
    let mut include = |assets: HashSet<String>, public: bool| {
        for path in assets {
            *paths.entry(path).or_insert(false) |= public;
        }
    };
    let settings = files
        .contains_key(SETTINGS)
        .then(|| document(files, SETTINGS))
        .transpose()?;
    let site = settings.as_ref().and_then(publication::media_base);
    let base = site.as_ref();
    if let Some(data) = settings {
        include(publication::site_images(SETTINGS, &data, base), true);
    }
    if files.contains_key(FRIENDS) {
        include(
            publication::site_images(FRIENDS, &document(files, FRIENDS)?, base),
            true,
        );
    }
    let mut include_body = |name: &str, meta: &Value, text: &str, public: bool| {
        let (assets, warning) = publication::article_assets(meta, text, base);
        if let (Some(messages), Some(path)) = (warnings.as_mut(), warning) {
            messages.push(format!("{name} 中的本地媒体路径 {path} 可能无法访问，请使用 /images/ 下的图片或 /uploads/、/files/ 下的附件。"));
        }
        include(assets, public);
    };
    if let Some(bytes) = files.get(ABOUT) {
        include_body(ABOUT, &Value::Null, &String::from_utf8_lossy(bytes), true);
    }
    for item in articles(doc)?.iter().chain(pages::items(doc)?) {
        include_body(
            field(item, "contentPath"),
            item,
            body(files, item)?,
            visible(item, now),
        );
    }
    Ok(paths)
}

fn missing_assets(files: &Files, doc: &Value) -> Result<Vec<String>> {
    Ok(
        asset_refs(files, doc, chrono::Utc::now().timestamp_millis(), None)?
            .into_keys()
            .filter(|path| !files.contains_key(path) && !provided_by_build(path))
            .collect(),
    )
}

fn provided_by_build(path: &str) -> bool {
    path == "public/favicon.ico" || path.starts_with("public/og/")
}

pub(super) fn asset_warnings(
    previous: &Files,
    old: &Value,
    merged: &Files,
    doc: &Value,
) -> Result<Vec<String>> {
    let now = chrono::Utc::now().timestamp_millis();
    let mut warnings = Vec::new();
    let next = asset_refs(merged, doc, now, Some(&mut warnings))?;
    let before = if previous.is_empty() || !next.values().any(|v| *v) {
        BTreeMap::new()
    } else {
        asset_refs(previous, old, now, None)?
    };
    for (path, public) in next {
        if !merged.contains_key(&path) {
            if !provided_by_build(&path) {
                warnings.push(format!(
                    "缺少被引用的本地媒体 {path}，请检查是否选择了媒体文件及对应目录"
                ));
            }
        } else if public {
            match (
                previous.contains_key(&path),
                before.get(&path) == Some(&true),
            ) {
                (true, false) => warnings.push(format!(
                    "本次导入将公开 CMS 中原本未公开的媒体 {path}，请确认允许读者访问该原件"
                )),
                (false, true) => warnings.push(format!(
                    "已有公开内容引用 {path}，本次导入该文件后读者即可访问"
                )),
                _ => {}
            }
        }
    }
    Ok(warnings)
}

// The upload limit covers the ZIP plus the confirmation header, entry count
// includes the template, and expansion limits cover just the imported files.
fn reimport_warnings(
    zip_bytes: usize,
    entries: usize,
    expanded: u64,
    oversized: Option<String>,
) -> Vec<String> {
    let mut warnings = vec![];
    let review_bytes = json!({"choices":{},"categoryMap":{},"drafts":[],"snapshot":"0".repeat(64)})
        .to_string()
        .len()
        + 1;
    if zip_bytes + review_bytes > LIMIT {
        warnings.push("ZIP 加确认信息超过单次上传上限 128 MiB。".into());
    }
    if entries > COUNT_LIMIT {
        warnings.push(format!("ZIP 共 {entries} 项，超过单次导入上限 5,000 项。"));
    }
    if expanded > LIMIT as u64 {
        warnings.push("解压后站点内容与本地媒体合计超过 128 MiB。".into());
    }
    if let Some(name) = oversized {
        warnings.push(format!("单个文件超过 64 MiB，请先处理 {name}。"));
    }
    warnings
}

#[test]
fn reimport_warnings_distinguish_transfer_and_expansion_limits() {
    assert!(reimport_warnings(100, COUNT_LIMIT, LIMIT as u64, None).is_empty());
    let warnings = reimport_warnings(
        LIMIT,
        COUNT_LIMIT + 1,
        LIMIT as u64 + 1,
        Some("content/large.md".to_owned()),
    );
    assert_eq!(warnings.len(), 4);
    assert!(warnings[0].contains("确认信息"));
    assert!(warnings[1].contains("5,000"));
    assert!(warnings[2].contains("解压后"));
    assert!(warnings[3].contains("content/large.md"));
}

pub async fn export(
    pool: &AnyPool,
    store: &MediaStore,
    full: bool,
    preview: bool,
    expected: Option<String>,
) -> Result<(Vec<u8>, Value)> {
    let mut tx = pool.begin().await?;
    let mut files = db::all_files(&mut tx).await?;
    if files.contains_key(SETTINGS) {
        let aliases = crate::workspace::media_references::aliases(
            &mut tx,
            &document(&files, SETTINGS)?,
            std::env::var("CMS_SITE_URL").ok().as_deref(),
        )
        .await?;
        crate::workspace::media_references::rewrite_files(&mut files, &aliases)?;
        crate::workspace::media_references::export_origins(
            &mut files,
            std::env::var("CMS_SITE_URL").ok().as_deref(),
        )?;
    }
    if !files.contains_key(DOC) {
        return Err(Error::bad("请先导入站点包"));
    }
    let revisions: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM cms_drafts")
        .fetch_one(&mut *tx)
        .await?;
    let plugin_pages = if preview {
        crate::plugins::migration_pages(&mut tx).await?
    } else {
        vec![]
    };
    let now = chrono::Utc::now().timestamp_millis();
    // Public defaults (for example /favicon.ico in a legacy theme) do not
    // authorize exposing a same-named private upload. Apply the same access
    // index as the media endpoint, then keep only actual exported references.
    let visible_assets: HashSet<String> = sqlx::query_scalar::<_, String>(
        "SELECT DISTINCT asset_key FROM cms_media WHERE visible_ms<=?",
    )
    .bind(now)
    .fetch_all(&mut *tx)
    .await?
    .into_iter()
    .collect();
    files.retain(|name, _| !name.starts_with("public/") || visible_assets.contains(&hash(name)));
    // Resolve visibility from this snapshot before fetching any disk object.
    // Private and unreferenced images need neither memory nor filesystem I/O.
    let (mut published, drafts, scheduled) = tokio::task::spawn_blocking(move || {
        let doc = document(&files, DOC)?;
        let mut drafts = 0;
        let mut scheduled = 0;
        for item in articles(&doc)?.iter().chain(pages::items(&doc)?) {
            if is_draft(item) {
                drafts += 1;
            } else if !visible(item, now) {
                scheduled += 1;
            }
        }
        Ok::<_, Error>((publication::published(files, now)?, drafts, scheduled))
    })
    .await
    .map_err(|_| Error::bad("无法准备公开站点文件"))??;
    check_tree(&published)?;
    load_images(&mut tx, store, &mut published, |_| true).await?;
    tx.commit().await?;
    tokio::task::spawn_blocking(move || {
        let settings = document(&published, SETTINGS)?;
        validate_settings(&settings)?;
        validate_friends(&document(&published, FRIENDS)?)?;
        let site_url = field(&settings["seo"], "siteUrl");
        if full && site_url.is_empty() {
            return Err(Error::bad("完整工程缺少静态构建所需的站点地址，请先在「站点设置 → 基本信息」保存站点公开地址。"));
        }
        if full { validate_site_root(site_url)?; }
        let loopback = url::Url::parse(site_url).is_ok_and(|u| match u.host() {
            Some(url::Host::Ipv4(ip)) => ip.is_loopback(),
            Some(url::Host::Ipv6(ip)) => ip.is_loopback(),
            Some(url::Host::Domain(host)) => host == "localhost" || host.ends_with(".localhost"),
            _ => false,
        });
        let doc=document(&published,DOC)?;
        let mut report=json!({
            "siteUrl":site_url,"loopback":loopback,
            "articles":articles(&doc)?.len(),"pages":pages::items(&doc)?.len(),"drafts":drafts,"scheduled":scheduled,
            "revisions":revisions,"pluginPages":plugin_pages,"about":published.contains_key(ABOUT),
            "friends":document(&published,FRIENDS)?["links"].as_array().map_or(0,Vec::len),
            "assets":published.keys().filter(|p|p.starts_with("public/")).count(),
            "excluded":["站主、读者账号与登录会话","草稿、未到期内容与编辑中的修订","评论、点赞、访问统计与互动规则","插件、插件数据及其页面","验证密钥、运行配置和数据库"],
            "manual":["插件页面和 /share/ 分享地址依赖 CMS，切换前请改用静态页面地址。","请在干净目录构建并检查旧文件，避免已撤回的内容继续可见。"],
            "missing":missing_assets(&published,&doc)?,
        });
        let zip=if full{
            let template=std::env::var_os("CMS_TEMPLATE_FILE").ok_or_else(||Error::bad("完整导出需要配置 CMS_TEMPLATE_FILE 静态项目模板"))?;
            let template=std::fs::File::open(template).map_err(|_|Error::bad("静态项目模板无法读取"))?;
            project(template,published)?
        }else{archive(published)?};
        // The hash covers the actual ZIP, including any template files. A newly
        // due article or changed template therefore requires a fresh preview.
        let snapshot=format!("{:x}",Sha256::digest(&zip));
        if expected.is_some_and(|value|value!=snapshot){
            return Err(Error::conflict("公开内容或项目模板已发生变化，请重新检查导出范围"));
        }
        if preview {
            let mut archive=ZipArchive::new(Cursor::new(&zip)).map_err(|_|Error::bad("无法检查导出包"))?;
            let mut entries=Vec::new();
            let mut expanded = 0;
            let mut oversized = None;
            for i in 0..archive.len(){
                let entry=archive.by_index(i).map_err(|_|Error::bad("无法检查导出文件"))?;
                if allowed(entry.name()) {
                    expanded += entry.size();
                    if entry.size() > FILE_LIMIT as u64 && oversized.is_none() {
                        oversized = Some(entry.name().to_owned());
                    }
                }
                entries.push(json!({"name":entry.name(),"bytes":entry.size()}));
            }
            report["reimportWarnings"] = json!(reimport_warnings(zip.len(), entries.len(), expanded, oversized));
            report["files"]=json!(entries);
            report["snapshot"]=json!(snapshot);
            report["bytes"]=json!(zip.len());
        }
        Ok((zip,report))
    }).await.map_err(|_|Error::bad("无法打包"))?
}
