use super::{
    manifest::{self, ensure},
    runtime, store,
};
use crate::{
    app::{App, Error, Result},
    site::field,
};
use axum::{
    Json,
    body::Bytes,
    extract::{Path, Query, State},
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::BTreeSet;

pub async fn list(State(s): State<App>) -> Result<Json<Value>> {
    let registry = store::all(&mut *s.pool.acquire().await?).await?;
    let mut items = registry
        .values()
        .map(store::Plugin::status)
        .collect::<Result<Vec<_>>>()?;
    items.sort_by_key(|p| std::cmp::Reverse(p["priority"].as_i64().unwrap_or_default()));
    Ok(Json(json!({"safeMode":store::safe(),"items":items})))
}
async fn parse(data: Bytes) -> Result<(manifest::Manifest, String)> {
    let (m, files, digest) = tokio::task::spawn_blocking(move || {
        manifest::unpack(&data).map(|(m, f)| (m, f, manifest::checksum(&data)))
    })
    .await
    .map_err(|_| Error::bad("插件解压失败"))??;
    runtime::probe(&m, &files).await?;
    Ok((m, digest))
}

pub async fn inspect(State(s): State<App>, bytes: Bytes) -> Result<Json<Value>> {
    ensure(!store::safe(), "恢复模式下不可安装插件")?;
    let (m, digest) = parse(bytes).await?;
    let registry = store::all(&mut *s.pool.acquire().await?).await?;
    let candidate = store::prepare(&registry, m, digest)?;
    let old = registry.get(&candidate.manifest.id).filter(|p| p.installed);
    let added = candidate
        .granted
        .iter()
        .filter(|p| old.is_none_or(|v| !v.granted.contains(*p)))
        .collect::<Vec<_>>();
    Ok(Json(
        json!({"manifest":candidate.manifest,"sha256":candidate.sha256,"upgrade":old.is_some(),"addedPermissions":added}),
    ))
}

#[derive(Deserialize)]
pub struct Grants {
    sha256: String,
    #[serde(default)]
    grants: String,
}

pub async fn install(
    State(s): State<App>,
    Query(opts): Query<Grants>,
    bytes: Bytes,
) -> Result<Json<Value>> {
    ensure(!store::safe(), "恢复模式下不可安装插件")?;
    let (m, digest) = parse(bytes.clone()).await?;
    ensure(digest == opts.sha256, "文件与预检摘要不同，请重新预检")?;
    let grants = opts
        .grants
        .split(',')
        .filter(|s| !s.is_empty())
        .collect::<BTreeSet<_>>();
    ensure(
        grants == m.permissions.iter().map(String::as_str).collect(),
        "需站主逐项批准清单全部权限，请勿授予额外权限",
    )?;
    let mut tx = store::lock(&s.pool).await?;
    let registry = store::all(&mut tx).await?;
    let mut p = store::prepare(&registry, m, digest)?;
    if p.enabled
        && registry.get(&p.manifest.id).is_some_and(|old| {
            old.can("events.published") != p.can("events.published")
                || old.can("events.withdrawn") != p.can("events.withdrawn")
        })
    {
        p.runtime.observed = store::current(&mut tx).await?;
    }
    store::replace(&mut tx, &p, &bytes, p.rollback_version.is_some()).await?;
    tx.commit().await?;
    runtime::notify();
    Ok(Json(json!({"ok":true,"enabled":p.enabled})))
}

pub async fn control(
    State(s): State<App>,
    Path(id): Path<String>,
    Json(body): Json<Value>,
) -> Result<Json<Value>> {
    let action = field(&body, "action");
    if action == "enable" {
        ensure(!store::safe(), "恢复模式下不可启用插件")?;
        let mut tx = s.pool.begin().await?;
        let p = store::get(&mut tx, &id).await?;
        let bytes = store::bundle(&mut tx, &p).await?;
        tx.commit().await?;
        runtime::probe(&p.manifest, &store::files(bytes).await?).await?;
    }
    let mut tx = store::lock(&s.pool).await?;
    let registry = store::all(&mut tx).await?;
    let mut p = registry.get(&id).cloned().ok_or_else(Error::missing)?;
    ensure(p.installed || action == "purge", "插件已卸载")?;
    if matches!(action, "config" | "priority") {
        crate::workspace::edit_version::check_form(&body, p.settings_version())?;
        p.edit_version = crate::db::new_version();
    }
    match action {
        "enable" => {
            ensure(
                p.manifest.permissions.iter().all(|perm| p.can(perm)),
                "插件授权不完整",
            )?;
            if !p.enabled {
                p.reset();
                p.enabled = true;
                p.last_error.clear();
                store::validate_links(&registry, &p)?;
                if p.manifest.entry.server.is_some() {
                    p.runtime.observed = store::current(&mut tx).await?;
                }
            }
            store::save(&mut tx, &p).await?;
        }
        "disable" | "uninstall" | "purge" => {
            ensure(
                !registry
                    .values()
                    .any(|q| q.installed && q.enabled && q.manifest.requires.contains_key(&id)),
                "请先停用依赖当前插件的扩展",
            )?;
            if action != "disable" {
                ensure(!p.enabled, "请先停用插件")?
            }
            p.reset();
            match action {
                "purge" => {
                    ensure(
                        field(&body, "confirm") == id,
                        "永久删除插件数据需输入完整 ID",
                    )?;
                    store::remove(&mut tx, &id).await?;
                }
                "uninstall" => {
                    p.installed = false;
                    p.granted.clear();
                    p.rollback_version = None;
                    store::replace(&mut tx, &p, &[], false).await?;
                }
                _ => store::save(&mut tx, &p).await?,
            }
        }
        "config" => {
            ensure(
                p.can("config.write") && p.can("config.read"),
                "插件没有配置读写授权",
            )?;
            p.config = p.manifest.config(&body["config"])?;
            p.runtime.token.clear();
            p.runtime.until = 0;
            store::save(&mut tx, &p).await?;
        }
        "priority" => {
            let n = body["priority"]
                .as_i64()
                .filter(|n| (-999..=999).contains(n))
                .ok_or_else(|| Error::bad("优先级范围为 -999 到 999"))?;
            p.priority = n as i32;
            store::save(&mut tx, &p).await?;
        }
        "rollback" => {
            ensure(
                !registry
                    .values()
                    .any(|q| q.enabled && q.manifest.requires.contains_key(&id)),
                "请先停用依赖此插件的扩展",
            )?;
            let (mut old, bytes) = store::backup(&mut tx, &id).await?;
            old.edit_version = crate::db::new_version();
            store::validate_links(&registry, &old)?;
            store::replace(&mut tx, &old, &bytes, false).await?;
        }
        _ => return Err(Error::bad("不支持的插件管理操作")),
    }
    tx.commit().await?;
    runtime::notify();
    Ok(Json(json!({"ok":true})))
}
