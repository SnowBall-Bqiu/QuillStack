use super::*;
use crate::{pages, publication};
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, BTreeSet};

// Only hashes survive a successful import. Record the original and resulting
// versions separately so a category remap survives a second upload.
pub(super) type History = BTreeMap<String, [String; 2]>;

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase", default, deny_unknown_fields)]
pub struct Decisions {
    pub snapshot: String,
    pub scopes: Option<BTreeSet<String>>,
    // Only the ZIP reader may populate this. An unselected manuscript can
    // occupy a just-vacated article path, but its bytes must never be loaded.
    #[serde(skip)]
    pub(crate) ignored_bodies: BTreeSet<String>,
    pub choices: HashMap<String, String>,
    pub drafts: HashSet<String>,
    pub move_reserved_media: bool,
    pub category_map: HashMap<String, String>,
}

const SCOPES: [&str; 7] = [
    "settings", "friends", "articles", "pages", "about", "media", "unlisted",
];
impl Decisions {
    pub(super) fn includes(&self, key: &str) -> bool {
        self.scopes
            .as_ref()
            .is_none_or(|scopes| scopes.contains(key))
    }
    fn validate(&self) -> Result<()> {
        if self
            .scopes
            .as_ref()
            .is_some_and(|s| s.is_empty() || s.iter().any(|k| !SCOPES.contains(&k.as_str())))
        {
            return Err(Error::bad("请至少选择一个有效的导入范围"));
        }
        if self
            .choices
            .values()
            .any(|v| !matches!(v.as_str(), "keep" | "incoming"))
        {
            return Err(Error::bad("无效的冲突处理方式"));
        }
        if !self.includes("unlisted") && !self.drafts.is_empty() {
            return Err(Error::bad("请先选中未登记正文"));
        }
        Ok(())
    }
}

// The owner sends decisions separately from the untrusted ZIP. Never read a
// decision from a file inside the archive. Existing raw ZIP clients still work.
pub fn split(
    data: &[u8],
    review: bool,
    scopes: Option<&str>,
) -> Result<(Decisions, Files, Vec<String>)> {
    let (mut decisions, archive) = if review {
        let end = data
            .iter()
            .take(2 * 1024 * 1024)
            .position(|b| *b == b'\n')
            .ok_or_else(|| Error::bad("缺少迁移选项，或选项超出容量限制"))?;
        let decisions: Decisions = serde_json::from_slice(&data[..end])?;
        if decisions.snapshot.is_empty() {
            return Err(Error::bad("请先预检站点包"));
        }
        (decisions, &data[end + 1..])
    } else {
        (
            Decisions {
                scopes: scopes.map(|raw| raw.split(',').map(str::to_owned).collect()),
                ..Decisions::default()
            },
            data,
        )
    };
    decisions.validate()?;
    let (files, ignored) = unpack_selected(archive, &decisions)?;
    decisions.ignored_bodies = ignored
        .iter()
        .filter(|name| is_body(name))
        .cloned()
        .collect();
    Ok((decisions, files, ignored))
}

fn snapshot(
    previous: &Files,
    incoming: &Files,
    history: &History,
    choices: &Decisions,
) -> Result<String> {
    let mut digest = Sha256::new();
    digest.update(serde_json::to_vec(&choices.scopes)?);
    if !choices.ignored_bodies.is_empty() {
        digest.update(serde_json::to_vec(&choices.ignored_bodies)?);
    }
    for files in [previous, incoming] {
        digest.update((files.len() as u64).to_be_bytes());
        for (path, bytes) in files {
            for data in [path.as_bytes(), bytes] {
                digest.update((data.len() as u64).to_be_bytes());
                digest.update(data);
            }
        }
    }
    digest.update(serde_json::to_vec(history)?);
    Ok(format!("{:x}", digest.finalize()))
}

struct Plan<'a> {
    choices: &'a Decisions,
    history: &'a mut History,
    report: Report,
}
// YAML and JSON object key order is immaterial. Keep the submitted file intact.
fn comparable(value: &Value) -> String {
    let mut item = value.clone();
    item.sort_all_objects();
    item.to_string()
}
fn excerpt(text: &str, start: usize) -> String {
    let mut s = text.chars().skip(start).take(1500).collect::<String>();
    if start > 0 {
        s.insert_str(0, "…（已跳至首处差异附近）\n");
    }
    if text.chars().nth(start + 1500).is_some() {
        s.push_str("\n…（预览已截断）");
    }
    s
}
impl Plan<'_> {
    // A locally changed item wins when its source has not changed. When both
    // changed or the baseline is absent a human must choose a side.
    fn choose(
        &mut self,
        key: &str,
        title: &str,
        old: Option<&str>,
        incoming: &str,
        mapped: Option<(&str, bool)>,
        blocked: Option<&str>,
    ) -> bool {
        let src = hash(incoming);
        let (candidate, remap) = mapped.unwrap_or((incoming, false));
        let new = mapped
            .map(|_| hash(candidate))
            .unwrap_or_else(|| src.clone());
        let local = old.map(hash);
        let base = self.history.get(key);
        let equal = local.as_ref() == Some(&new);
        let local_unchanged = base.is_some_and(|b| local.as_ref() == Some(&b[1]));
        // Tag trimming and deduplication are automatic. Replaying that source
        // must preserve prior category decisions and any subsequent CMS edits.
        let source_unchanged = base.is_some_and(|b| src == b[0] && (!remap || new == b[1]));
        let forced = self.choices.choices.get(key).map(String::as_str);
        let action = if blocked.is_some() {
            if forced == Some("keep") {
                "kept"
            } else {
                "blocked"
            }
        } else if equal {
            "same"
        } else if forced == Some("keep") {
            "kept"
        } else if forced == Some("incoming") {
            if old.is_some() { "update" } else { "add" }
        } else if key.starts_with("setting:") {
            "conflict"
        } else if source_unchanged {
            "kept"
        } else if old.is_none() && base.is_none() {
            "add"
        } else if local_unchanged {
            "update"
        } else {
            "conflict"
        };
        let mut row = json!({"key":key,"title":title,"status":action});
        if matches!(action, "conflict" | "blocked" | "update" | "kept") {
            row["reason"] = json!(blocked.unwrap_or(match action {
                "kept" => "保留 CMS 当前版本",
                "update" => "导入包有更新",
                _ if key.starts_with("setting:") => "配置值不同，请选择保留或覆盖",
                _ => "两边均有改动，或没有共同的导入版本",
            }));
            row["canReplace"] = json!(blocked.is_none());
            // Unknown private YAML keys are not part of the comparison UI.
            let display = |data: &str| -> String {
                if key == "settings" {
                    return serde_json::from_str(data)
                        .ok()
                        .map(|v| publication::settings(&v))
                        .and_then(|v| serde_yaml_ng::to_string(&v).ok())
                        .map(|s| excerpt(&s, 0))
                        .unwrap_or_default();
                }
                let changed = old
                    .unwrap_or("")
                    .chars()
                    .zip(candidate.chars())
                    .take_while(|(a, b)| a == b)
                    .count();
                excerpt(
                    data,
                    if changed >= 1350 {
                        changed.saturating_sub(220)
                    } else {
                        0
                    },
                )
            };
            row["local"] = json!(old.map(display).unwrap_or_else(|| "CMS 中无此项".into()));
            row["incoming"] = json!(display(candidate));
            row["localHash"] = json!(local);
            row["incomingHash"] = json!(new);
        }
        if matches!(action, "conflict" | "blocked") {
            self.report.conflicts += 1;
            if !key.starts_with("setting:") {
                self.report
                    .warnings
                    .push(format!("{title}，{}", field(&row, "reason")));
            }
        }
        if key.starts_with("article:") || key.starts_with("page:") {
            match action {
                "add" => self.report.added += 1,
                "update" => self.report.updated += 1,
                "same" | "kept" => self.report.skipped += 1,
                _ => {}
            }
        }
        if !key.starts_with("setting:") && matches!(action, "add" | "same" | "update") {
            self.history.insert(key.into(), [src, new]);
        } else if !key.starts_with("setting:")
            && action == "kept"
            && forced == Some("keep")
            && blocked.is_none()
        {
            // Remember a manual rejection, without considering the local copy
            // to be an unmodified import when the source changes again.
            let accepted = base.map(|v| v[1].clone()).unwrap_or_default();
            self.history.insert(key.into(), [src, accepted]);
        }
        self.report.changes.push(row);
        matches!(action, "add" | "update")
    }

    fn assets(
        &mut self,
        previous: &Files,
        incoming: &Files,
        merged: &mut Files,
    ) -> HashMap<String, String> {
        let mut retained = HashMap::new();
        let known: HashMap<_, _> = previous
            .iter()
            .filter(|(k, _)| k.starts_with("public/"))
            .map(|(n, b)| (normal(n), (n, b)))
            .collect();
        for (path, bytes) in incoming.iter().filter(|(p, _)| p.starts_with("public/")) {
            if crate::media::reserved_route(path) {
                self.choose(&format!("media:{path}"),path,None,path,None,
                    Some("媒体与站点路由冲突，请勾选迁移保留目录，或将文件移至 public/images/ 后更新引用"));
                continue;
            }
            if let Some((name, old)) = known.get(&normal(path)) {
                if *old != bytes || *name != path {
                    let describe = |n: &str, b: &[u8]| {
                        format!("{n}\n{} 字节\nSHA-256 {:x}", b.len(), Sha256::digest(b))
                    };
                    let key = format!("media:{path}");
                    self.choose(
                        &key,
                        path,
                        Some(&describe(name, old)),
                        &describe(path, bytes),
                        None,
                        Some("同名媒体内容或路径大小写不同。可沿用原件，或更名并更新包内引用"),
                    );
                    if *name != path && self.choices.choices.get(&key).is_some_and(|v| v == "keep")
                    {
                        retained.insert(path.clone(), (*name).clone());
                    }
                }
            } else {
                merged.insert(path.clone(), bytes.clone());
            }
        }
        retained
    }

    fn friends(&mut self, previous: &Files, incoming: &Files, merged: &mut Files) -> Result<()> {
        let input = document(incoming, FRIENDS)?;
        validate_friends(&input)?;
        let old = maybe(previous, FRIENDS)?;
        let mut result = input.clone();
        let details = |v: &Value| {
            let mut obj = v.clone();
            obj.as_object_mut().unwrap().remove("links");
            obj
        };
        let local = old.as_ref().map(details);
        if !self.choose(
            "friends",
            "友链申请说明",
            local.as_ref().map(comparable).as_deref(),
            &comparable(&details(&input)),
            None,
            None,
        ) {
            result = local.unwrap_or(result);
        }
        let existing = old
            .as_ref()
            .and_then(|v| v["links"].as_array())
            .into_iter()
            .flatten()
            .collect::<Vec<_>>();
        let mut known = existing
            .iter()
            .map(|&v| (field(v, "id"), v))
            .collect::<HashMap<_, _>>();
        let incoming_links = input["links"].as_array().unwrap();
        let mut links = vec![];
        for entry in incoming_links {
            let id = field(entry, "id");
            let local = known.remove(id);
            if self.choose(
                &format!("friend:{id}"),
                field(entry, "name"),
                local.map(comparable).as_deref(),
                &comparable(entry),
                None,
                None,
            ) {
                links.push(entry);
            } else if let Some(v) = local {
                links.push(v);
            }
        }
        // Compare order separately from individual card contents. IDs absent
        // from the source keep their CMS slots, even if the source order wins.
        let mut imported = links.iter().map(|v| field(v, "id"));
        let mut proposed = vec![];
        let mut current = vec![];
        for entry in &existing {
            let id = field(entry, "id");
            current.push(id);
            proposed.push(if known.contains_key(id) {
                id
            } else {
                imported
                    .next()
                    .ok_or_else(|| Error::bad("友链排序与现有链接不一致"))?
            });
        }
        proposed.extend(imported);
        let local_ids = current.iter().copied().collect::<HashSet<_>>();
        let source = incoming_links
            .iter()
            .map(|v| field(v, "id"))
            .collect::<Vec<_>>();
        let before = serde_json::to_string(&current)?;
        let source = serde_json::to_string(&source)?;
        current.extend(
            links
                .iter()
                .map(|v| field(v, "id"))
                .filter(|id| !local_ids.contains(id)),
        );
        let key = "friendOrder";
        let same = proposed == current;
        let use_source = same || self.choose(key, "友链排序", Some(&before), &source, None, None);
        let selected = links
            .into_iter()
            .chain(known.into_values())
            .map(|v| (field(v, "id"), v))
            .collect::<HashMap<_, _>>();
        // Use the chosen card details in both previews so a name change
        // cannot be mistaken for an order change.
        if !same && let Some(row) = self.report.changes.last_mut() {
            let preview = |ids: &[&str]| {
                let text = ids
                    .iter()
                    .enumerate()
                    .map(|(i, id)| format!("{}. {} · {id}", i + 1, field(selected[id], "name")))
                    .collect::<Vec<_>>()
                    .join("\n");
                json!(excerpt(&text, 0))
            };
            row["local"] = preview(&current);
            row["incoming"] = preview(&proposed);
        }
        let order = if use_source { proposed } else { current };
        if use_source {
            self.history.insert(
                key.into(),
                [hash(&source), hash(&serde_json::to_string(&order)?)],
            );
        }
        result["links"] = Value::Array(order.into_iter().map(|id| selected[id].clone()).collect());
        validate_friends(&result)?;
        self.report.friends = result["links"].as_array().unwrap().len();
        if result["applyInfo"].get("email").is_none() {
            self.report
                .warnings
                .push("友链未设置申请邮箱，公开配置会使用占位地址 noreply@example.invalid".into());
        }
        save_document(merged, incoming, FRIENDS, &input, &result)
    }

    // Only fields explicitly present in the source and visible to readers may
    // change an installed site. Optional keys omitted by older themes and CMS
    // extensions are preserved. Lists keep their order and identifiers together.
    fn settings(
        &mut self,
        previous: &Files,
        incoming: &Files,
        merged: &mut Files,
    ) -> Result<Value> {
        let old = maybe(previous, SETTINGS)?;
        if !self.choices.includes("settings") {
            return old.ok_or_else(|| Error::bad("空站请先创建站点，或同时导入站点设置"));
        }
        let new = document(incoming, SETTINGS)?;
        validate_settings(&new)?;
        let Some(mut current) = old else {
            self.report
                .changes
                .push(json!({"key":"settings","title":"站点设置","status":"add"}));
            merged.insert(SETTINGS.into(), incoming[SETTINGS].clone());
            return Ok(new);
        };
        let local = public_settings(current.clone());
        let source = publication::settings(&new);
        self.config_fields("", &new, &source, &local, &mut current)?;
        validate_settings(&current)?;
        save_document(merged, incoming, SETTINGS, &new, &current)?;
        Ok(current)
    }

    fn config_fields(
        &mut self,
        prefix: &str,
        raw: &Value,
        source: &Value,
        local: &Value,
        result: &mut Value,
    ) -> Result<()> {
        let Some(map) = source.as_object() else {
            return Ok(());
        };
        for (name, v) in map {
            let Some(input) = raw.get(name) else { continue };
            let path = if prefix.is_empty() {
                name.clone()
            } else {
                format!("{prefix}.{name}")
            };
            let before = &local[name];
            if v.is_object() {
                let mut nested = result.get(name).cloned().unwrap_or_else(|| json!({}));
                self.config_fields(&path, input, v, before, &mut nested)?;
                if nested.as_object().is_some_and(|o| !o.is_empty()) {
                    result[name] = nested;
                }
            } else if before != v {
                let describe = |value: &Value| -> Result<String> {
                    if value.is_null() {
                        return Ok("（未设置）".to_string());
                    }
                    Ok(serde_json::to_string_pretty(value)?)
                };
                if self.choose(
                    &format!("setting:{path}"),
                    &path,
                    Some(&describe(before)?),
                    &describe(v)?,
                    None,
                    None,
                ) {
                    result[name] = v.clone();
                }
            }
        }
        Ok(())
    }

    fn config(&mut self, previous: &Files, incoming: &Files, merged: &mut Files) -> Result<Value> {
        let settings = self.settings(previous, incoming, merged)?;
        self.report.categories = settings["categories"]
            .as_array()
            .into_iter()
            .flatten()
            .map(|c| json!({"id":c["id"],"name":c["name"]}))
            .collect();
        for category in self.choices.category_map.values() {
            if !self.report.categories.iter().any(|c| c["id"] == *category) {
                return Err(Error::bad("映射的目标分类不存在，请重新预检"));
            }
        }
        if self.choices.includes("friends") {
            self.friends(previous, incoming, merged)?;
        } else {
            if !merged.contains_key(FRIENDS) {
                merged.insert(FRIENDS.into(), yaml(&json!({"links":[]}))?);
            }
            self.report.friends = document(merged, FRIENDS)?["links"]
                .as_array()
                .map_or(0, Vec::len);
        }
        if self.choices.includes("about")
            && let Some(data) = incoming.get(ABOUT)
        {
            let text =
                std::str::from_utf8(data).map_err(|_| Error::bad("关于页面需要 UTF-8 编码"))?;
            let old = previous
                .get(ABOUT)
                .and_then(|v| std::str::from_utf8(v).ok());
            if self.choose("about", "关于页面", old, text, None, None) {
                merged.insert(ABOUT.into(), data.clone());
            }
        }
        Ok(settings)
    }
}

fn maybe(files: &Files, path: &str) -> Result<Option<Value>> {
    files
        .contains_key(path)
        .then(|| document(files, path))
        .transpose()
}

fn save_document(
    merged: &mut Files,
    input: &Files,
    path: &str,
    source: &Value,
    result: &Value,
) -> Result<()> {
    if merged.contains_key(path) && document(merged, path)? == *result {
        return Ok(());
    }
    merged.insert(
        path.into(),
        if result == source && input.contains_key(path) {
            input[path].clone()
        } else {
            yaml(result)?
        },
    );
    Ok(())
}

fn keys(kind: &str, v: &Value) -> Result<Vec<String>> {
    let mut keys = vec![format!(
        "file:{}",
        normal(&article_path(field(v, "contentPath"))?)
    )];
    keys.push(format!("{kind}:id:{}", normal(field(v, "id"))));
    let group = if kind == "page" { "slug" } else { "id" };
    keys.push(format!("{kind}:{group}:{}", normal(field(v, "slug"))));
    Ok(keys)
}

fn rows<'a>(doc: &'a Value, kind: &str) -> Result<&'a [Value]> {
    if kind == "article" {
        Ok(articles(doc)?)
    } else {
        pages::items(doc)
    }
}

// Only retarget URLs backed by an actual file in this package. A remote URL
// with the same basename is not evidence that a private local upload belongs
// to this article. Keep absolute links absolute for GFM and <autolinks>.
fn imported_media<'a>(
    previous: &Files,
    incoming: &'a Files,
    merged: &mut Files,
    plan: &mut Plan<'_>,
) -> Result<std::borrow::Cow<'a, Files>> {
    let mut copy = std::borrow::Cow::Borrowed(incoming);
    if !plan.choices.includes("media") || !incoming.keys().any(|p| p.starts_with("public/")) {
        return Ok(copy);
    }
    let mut moved = HashMap::new();
    if plan.choices.move_reserved_media {
        for path in incoming
            .keys()
            .filter(|p| p.starts_with("public/") && crate::media::reserved_route(p))
        {
            let name = format!("public/images/{}", &path["public/".len()..]);
            if copy.contains_key(&name)
                || previous
                    .get(&name)
                    .is_some_and(|old| old != &incoming[path])
                || !portable(&name)
            {
                return Err(Error::conflict(format!(
                    "迁移目标 {name} 已存在或路径无效，请在来源中更名"
                )));
            }
            let data = copy.to_mut().remove(path).unwrap();
            copy.to_mut().insert(name.clone(), data);
            plan.report.warnings.push(format!(
                "已在本次导入副本中迁移 {path} 至 {name}，请复核包外引用。"
            ));
            moved.insert(path, name);
        }
    }
    let retained = plan.assets(previous, &copy, merged);
    let address = |files: &Files| -> Result<String> {
        let settings = maybe(files, SETTINGS)?.unwrap_or(Value::Null);
        Ok(field(&settings["seo"], "siteUrl")
            .trim_end_matches('/')
            .to_owned())
    };
    let local = address(previous)?;
    let origin = if plan.choices.includes("settings") {
        address(incoming)?
    } else {
        local.clone()
    };
    let preview = std::env::var("CMS_SITE_URL").unwrap_or_default();
    let rebase = origin != local
        && crate::public::base_address(&origin).is_ok()
        && validate_site_root(&local).is_ok()
        && plan
            .choices
            .choices
            .get("setting:seo.siteUrl")
            .is_none_or(|v| v != "incoming");
    if !rebase && moved.is_empty() && retained.is_empty() {
        return Ok(copy);
    }
    let mut links = HashMap::new();
    for path in incoming.keys().filter(|p| p.starts_with("public/")) {
        let location = moved.get(path).unwrap_or(path);
        if crate::media::reserved_route(location) {
            continue;
        }
        let final_path = retained.get(location).unwrap_or(location);
        let from = &path["public/".len()..];
        let to = crate::public::media_url(&final_path["public/".len()..]);
        if final_path != path {
            links.insert(format!("/{from}"), to.clone());
            for root in [&origin, &local, preview.trim_end_matches('/')] {
                if !root.is_empty() {
                    links.insert(format!("{root}/{from}"), to.clone());
                }
            }
        }
        if rebase {
            links.insert(format!("{origin}/{from}"), format!("{local}{to}"));
        }
    }
    if !links.is_empty() {
        crate::workspace::media_references::rewrite_files(copy.to_mut(), &links)?;
    }
    Ok(copy)
}

pub(super) fn prepare(
    previous: &Files,
    incoming: &Files,
    history: &mut History,
    choices: &Decisions,
) -> Result<(Report, Files, Value)> {
    choices.validate()?;
    let snapshot = snapshot(previous, incoming, history, choices)?;
    if !choices.snapshot.is_empty() && snapshot != choices.snapshot {
        return Err(Error::conflict("站点或导入包已改变，请重新预检后再确认"));
    }
    let mut plan = Plan {
        choices,
        history,
        report: Report {
            snapshot,
            ..Report::default()
        },
    };
    // Decisions bind to the original package. Relocation is explicit and only
    // changes the incoming copy, never the source ZIP or prior local content.
    let mut merged = previous.clone();
    let rewritten = imported_media(previous, incoming, &mut merged, &mut plan)?;
    let incoming = rewritten.as_ref();
    let mut settings = plan.config(previous, incoming, &mut merged)?;
    let address = field(&settings["seo"], "siteUrl");
    if address.is_empty() {
        plan.report.warnings.push("缺少正式站点公开地址。未配置 CMS_SITE_URL 时首页将显示安装引导，请到「站点设置」补填 seo.siteUrl 后再上线或导出完整工程。".into());
    } else if validate_site_root(address).is_err() {
        plan.report.warnings.push(
            "站点公开地址包含子目录等不支持的部分，请改为 HTTP(S) 域名根目录后再上线。".into(),
        );
    }
    let old = maybe(previous, DOC)?.unwrap_or_else(|| json!({"articles":[]}));
    let source = if choices.includes("articles")
        || choices.includes("pages")
        || (choices.includes("unlisted") && incoming.contains_key(DOC))
    {
        document(incoming, DOC)?
    } else {
        // No index was selected or parsed. A fabricated empty source would
        // compare equal on a fresh site and copy the unselected raw YAML.
        Value::Null
    };
    let mut doc = if choices.includes("articles") && choices.includes("pages") {
        source.clone()
    } else {
        old.clone()
    };
    for (name, value) in old.as_object().unwrap() {
        if name != "articles" && name != "pages" {
            doc[name] = value.clone();
        }
    }
    let mut owners = HashMap::new();
    let mut listed = HashSet::new();
    let mut existing = HashSet::new();
    for kind in ["article", "page"] {
        for item in rows(&old, kind)? {
            let owner = format!("{kind}:{}", field(item, "id"));
            for key in keys(kind, item)? {
                owners.insert(key, owner.clone());
            }
            existing.insert(article_path(field(item, "contentPath"))?);
        }
    }
    for (kind, list) in [("article", "articles"), ("page", "pages")] {
        let mut result = vec![];
        let prior = rows(&old, kind)?;
        if !choices.includes(list) {
            if choices.includes("unlisted") && !source.is_null() {
                for item in rows(&source, kind)? {
                    listed.insert(article_path(field(item, "contentPath"))?);
                }
            }
            if old.get(list).is_some() {
                doc[list] = old[list].clone();
            }
            continue;
        }
        let local = prior
            .iter()
            .map(|x| (field(x, "id"), x))
            .collect::<HashMap<_, _>>();
        let mut seen = HashSet::new();
        for (index, item) in rows(&source, kind)?.iter().enumerate() {
            validate_meta(item)?;
            let id = field(item, "id");
            let file = article_path(field(item, "contentPath"))?;
            let text = body(incoming, item)?;
            listed.insert(file.clone());
            let repeated = !seen.insert(id);
            let key = if repeated {
                format!("{kind}:{id}#{index}")
            } else {
                format!("{kind}:{id}")
            };
            let before = local.get(id).copied();
            let old_text = before
                .map(|prev| body(previous, prev).map(|s| format!("{}\n{s}", comparable(prev))))
                .transpose()?;
            let mut meta = item.clone();
            normalize_tags(&mut meta);
            let cat = field(item, "categoryId");
            if !cat.is_empty() && !plan.report.categories.iter().any(|c| c["id"] == cat) {
                plan.report.unknown_categories.insert(cat.to_string());
                if let Some(value) = choices.category_map.get(cat) {
                    meta["categoryId"] = json!(value);
                }
            }
            let paths = keys(kind, item)?;
            let blocked = if !is_draft(item) && text.trim().is_empty() {
                Some(
                    "公开或定时发布需要非空 Markdown 正文。请跳过此项、补齐正文或在源清单中改为草稿",
                )
            } else if repeated
                || paths
                    .iter()
                    .any(|v| owners.get(v).is_some_and(|other| other != &key))
                || kind == "article"
                    && field(item, "id") != field(item, "slug")
                    && normal(field(item, "id")) == normal(field(item, "slug"))
            {
                Some("ID、地址或正文路径已被占用。可跳过该项或先修改源文件")
            } else if !existing.contains(&file)
                && previous.get(&file).is_some_and(|v| v != &incoming[&file])
            {
                Some("该路径已保存另一份未登记的正文，请修改导入路径")
            } else {
                None
            };
            let title = format!(
                "{} · {id} · {}",
                if kind == "article" {
                    "文章"
                } else {
                    "独立页"
                },
                field(item, "title")
            );
            let mapped = (meta != *item).then(|| format!("{}\n{text}", comparable(&meta)));
            if plan.choose(
                &key,
                &title,
                old_text.as_deref(),
                &format!("{}\n{text}", comparable(item)),
                mapped
                    .as_deref()
                    .map(|text| (text, meta["categoryId"] != item["categoryId"])),
                blocked,
            ) {
                for path in paths {
                    owners.insert(path, key.clone());
                }
                merged.insert(file.clone(), incoming[&file].clone());
                result.push(meta);
            } else if let Some(prev) = before
                && !repeated
            {
                result.push(prev.clone());
            }
        }
        result.extend(
            prior
                .iter()
                .filter(|v| !seen.contains(field(v, "id")))
                .cloned(),
        );
        // A partial import must not change date ties, neighbours or series order.
        let positions = prior
            .iter()
            .enumerate()
            .map(|(i, item)| (field(item, "id"), i))
            .collect::<HashMap<_, _>>();
        result.sort_by_key(|item| {
            positions
                .get(field(item, "id"))
                .copied()
                .unwrap_or(usize::MAX)
        });
        if list == "articles" || source.get(list).is_some() || !result.is_empty() {
            doc[list] = Value::Array(result);
        }
    }
    let keep = articles(&doc)?
        .iter()
        .chain(pages::items(&doc)?)
        .map(|v| article_path(field(v, "contentPath")))
        .collect::<Result<HashSet<_>>>()?;
    for name in existing.difference(&keep) {
        // The previous path may now be an unlisted manuscript. If that scope
        // is off, preserve its local bytes without reading the incoming copy.
        if listed.contains(name)
            || (!incoming.contains_key(name) && !choices.ignored_bodies.contains(name))
        {
            merged.remove(name);
        }
    }
    for (path, bytes) in incoming
        .iter()
        .filter(|(p, _)| choices.includes("unlisted") && is_body(p) && !listed.contains(*p))
    {
        if let Some(old) = previous.get(path) {
            if old != bytes {
                plan.choose(
                    &format!("file:{path}"),
                    path,
                    Some(&String::from_utf8_lossy(old)),
                    &String::from_utf8_lossy(bytes),
                    None,
                    Some("未登记文件和现有正文同名，请跳过或更名"),
                );
            }
        } else {
            merged.insert(path.clone(), bytes.clone());
        }
    }
    let mut additions = 0;
    for (path, bytes) in merged
        .iter()
        .filter(|(p, _)| choices.includes("unlisted") && is_body(p) && !keep.contains(*p))
    {
        if incoming.get(path) == Some(bytes) && !listed.contains(path) {
            plan.report.unlisted.push(path.clone());
        } else {
            plan.report.existing_unlisted.push(path.clone());
        }
        if !choices.drafts.contains(path) {
            continue;
        }
        let text = std::str::from_utf8(bytes)
            .map_err(|_| Error::bad(format!("未登记文件不是 UTF-8：{path}")))?;
        let id = format!("draft-{}", &hash(path)[..20]);
        let fallback = Path::new(path)
            .file_stem()
            .and_then(|v| v.to_str())
            .unwrap_or(path);
        let title = text
            .lines()
            .find_map(|line| line.strip_prefix("# "))
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(fallback);
        let article = json!({"id":id,"slug":id,"contentPath":path,"title":title,"excerpt":"","draft":true,
            "publishedAt":chrono::Utc::now().to_rfc3339()});
        doc["articles"].as_array_mut().unwrap().push(article);
        plan.report.added += 1;
        additions += 1;
    }
    if additions != choices.drafts.len() {
        return Err(Error::bad("仅能补录本次预检列出的未登记文件"));
    }
    if !plan.report.unlisted.is_empty() {
        plan.report.warnings.push(format!(
            "发现 {} 份未登记的 Markdown，选中 {} 份补录为草稿。未登记文件不会公开。",
            plan.report.unlisted.len(),
            additions
        ));
    }
    check_tree(&merged)?;
    check_routing(articles(&doc)?)?;
    pages::validate(&doc)?;
    if choices.includes("articles")
        && settings["i18n"]["posts"].is_array()
        && let Some(original) = maybe(previous, SETTINGS)?
    {
        // Settings and individual articles can come from opposite sides of
        // a conflict. Resolve each pair against the IDs in its own manifest
        // before following those IDs to the final, selected article slugs.
        let paired = if original["i18n"]["posts"] == settings["i18n"]["posts"] {
            &old
        } else {
            &source
        };
        let by_id: HashMap<_, _> = articles(&doc)?
            .iter()
            .map(|m| (field(m, "id"), field(m, "slug")))
            .collect();
        let renames: HashMap<_, _> = articles(paired)?
            .iter()
            .filter_map(|m| {
                let new = *by_id.get(field(m, "id"))?;
                let slug = field(m, "slug");
                (new != slug).then_some((slug, Some(new)))
            })
            .collect();
        if relink_translations(&mut settings, &renames)? {
            let bytes = if settings == original {
                previous[SETTINGS].clone()
            } else {
                yaml(&settings)?
            };
            merged.insert(SETTINGS.into(), bytes);
            plan.report
                .warnings
                .push("已按文章 ID 同步中英文配对地址。".into());
        }
    }
    plan.report.articles = articles(&doc)?.len();
    plan.report.pages = pages::items(&doc)?.len();
    plan.report
        .warnings
        .extend(warn_categories(&settings, &doc));
    save_document(&mut merged, incoming, DOC, &source, &doc)?;
    plan.report.warnings.extend(super::report::asset_warnings(
        previous, &old, &merged, &doc,
    )?);
    if plan.report.conflicts > 0
        && plan
            .report
            .changes
            .iter()
            .any(|c| field(c, "key").starts_with("setting:") && c["status"] == "conflict")
    {
        plan.report
            .warnings
            .push("站点配置有差异，请选择要覆盖的字段或全部跳过".into());
    }
    plan.report.ok = plan.report.conflicts == 0;
    Ok((plan.report, merged, doc))
}
fn is_body(path: &str) -> bool {
    path.starts_with("content/") && path != ABOUT && !CONFIGS.contains(&path)
}
