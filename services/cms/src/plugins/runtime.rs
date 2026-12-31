use super::{
    manifest::{self, ensure},
    sandbox,
    store::{self, Plugin},
};
use crate::{
    app::{App, Error, Result},
    db,
    site::field,
};
use axum::{
    Json,
    extract::{Path, State},
};
use chrono::Utc;
use serde_json::{Value, json};
use sqlx::AnyPool;
use std::{
    collections::BTreeSet,
    time::{Duration, Instant},
};
use tokio::sync::Notify;
static CHANGE: Notify = Notify::const_new();

pub fn notify() {
    CHANGE.notify_one()
}
pub async fn start(pool: AnyPool) -> anyhow::Result<()> {
    store::init(&pool).await?;
    if !store::safe() {
        tokio::spawn(async move {
            loop {
                if let Err(e) = tick(&pool).await {
                    eprintln!("插件调度失败：{e}");
                }
                tokio::select! {_=CHANGE.notified()=>{},_=tokio::time::sleep(Duration::from_secs(1))=>{}}
            }
        });
    }
    Ok(())
}

fn needs_events(p: &Plugin) -> bool {
    p.active() && (p.can("events.published") || p.can("events.withdrawn"))
}
fn enqueue(p: &mut Plugin, current: &BTreeSet<String>) {
    let max = p.manifest.limits.queue as usize + 1;
    let mut observed = p.runtime.observed.clone();
    for id in p.runtime.observed.symmetric_difference(current) {
        let point = if current.contains(id) {
            "post.published"
        } else {
            "post.withdrawn"
        };
        if let Some(c) = p.manifest.contributes.iter().find(|c| c["point"] == point) {
            if p.runtime.queue.len() >= max {
                break;
            }
            p.runtime.version += 1;
            p.runtime.queue.push_back(json!({"event":point,"eventId":db::new_version(),"contentId":id,
                "contentVersion":p.runtime.version,"handler":c["handler"],"occurredAt":Utc::now().to_rfc3339()}));
        }
        if current.contains(id) {
            observed.insert(id.clone());
        } else {
            observed.remove(id);
        }
    }
    p.runtime.observed = observed;
}
fn claim(p: &mut Plugin, now: i64) -> Result<()> {
    ensure(p.active(), "插件未启用")?;
    ensure(
        p.runtime.until <= now && p.runtime.next <= now,
        "插件正在运行或冷却",
    )?;
    p.runtime.token = db::new_version();
    p.runtime.until = now + p.manifest.limits.timeout_ms as i64 + 5000;
    p.runtime.next = now + 1000;
    Ok(())
}

pub(super) async fn tick(pool: &AnyPool) -> Result<()> {
    let (plugins, current) = {
        let mut tx = pool.begin().await?;
        let mut plugins = store::all(&mut tx).await?;
        plugins.retain(|_, p| needs_events(p));
        if plugins.is_empty() {
            return Ok(());
        }
        (plugins, store::current(&mut tx).await?)
    };
    for (id, prev) in plugins {
        let now = Utc::now().timestamp_millis();
        if prev.runtime.observed == current
            && (prev.runtime.queue.is_empty()
                || prev.runtime.next > now
                || prev.runtime.until > now)
        {
            continue;
        }
        let mut tx = store::lock(pool).await?;
        let Ok(mut p) = store::get(&mut tx, &id).await else {
            continue;
        };
        if !needs_events(&p)
            || p.runtime.observed != prev.runtime.observed
            || p.sha256 != prev.sha256
        {
            continue;
        }
        enqueue(&mut p, &current);
        let next = p
            .runtime
            .queue
            .front()
            .cloned()
            .filter(|_| claim(&mut p, now).is_ok());
        store::save(&mut tx, &p).await?;
        tx.commit().await?;
        if let Some(event) = next {
            let pool = pool.clone();
            tokio::spawn(async move {
                let _ = run(&pool, &p, event, true).await;
            });
        }
    }
    Ok(())
}

pub async fn probe(m: &manifest::Manifest, files: &manifest::Files) -> Result<()> {
    if let Some(name) = &m.entry.server {
        sandbox::invoke(files.get(name).ok_or_else(Error::missing)?, &m.limits, None).await?;
    }
    Ok(())
}

async fn execute(pool: &AnyPool, p: &Plugin, mut request: Value) -> Result<sandbox::Reply> {
    let name = p
        .manifest
        .entry
        .server
        .as_ref()
        .ok_or_else(Error::missing)?;
    let bytes = store::bundle(&mut *pool.acquire().await?, p).await?;
    let mut files = store::files(bytes).await?;
    let module = files.remove(name).ok_or_else(Error::missing)?;
    request["requestId"] = json!(db::new_version());
    request["siteId"] =
        json!(std::env::var("CMS_PLUGIN_SITE_ID").unwrap_or_else(|_| "default".into()));
    request["pluginId"] = json!(p.manifest.id);
    request["apiVersion"] = json!("1.0");
    request["deadline"] = json!(
        (Utc::now() + chrono::Duration::milliseconds(p.manifest.limits.timeout_ms as i64))
            .to_rfc3339()
    );
    if p.can("config.read") {
        request["config"] = p.config.clone();
    }
    if p.can("storage.read") {
        request["storage"] = p.storage.clone();
    }
    let invoke = sandbox::invoke(&module, &p.manifest.limits, Some(request));
    tokio::pin!(invoke);
    loop {
        tokio::select! {
            result=&mut invoke=>return result,
            _=tokio::time::sleep(Duration::from_millis(100))=>{
                let current=store::get(&mut *pool.acquire().await?,&p.manifest.id).await?;
                ensure(current.active()&&current.runtime.token==p.runtime.token,"插件已停用，执行已撤销")?;
            }
        }
    }
}

// Only propose narrowly-scoped, owner-confirmed changes from manual actions.
// Background events can never invoke these capabilities.
fn output(p: &Plugin, reply: &Value, event: bool) -> Result<(Value, Value)> {
    let map = reply
        .as_object()
        .ok_or_else(|| Error::bad("Wasm 响应必须是对象"))?;
    ensure(
        map.keys().all(|k| {
            matches!(
                k.as_str(),
                "message" | "set" | "increment" | "delete" | "proposal"
            )
        }),
        "Wasm 返回未知指令",
    )?;
    let mut result = json!({"message":""});
    if let Some(msg) = reply.get("message") {
        ensure(
            msg.as_str().is_some_and(|m| m.len() <= 4096),
            "响应消息无效",
        )?;
        result["message"] = msg.clone();
    }
    let mut storage = p.storage.clone();
    let data = storage
        .as_object_mut()
        .ok_or_else(|| Error::bad("插件存储无效"))?;
    let key_ok = |k: &str| {
        !k.is_empty()
            && k.len() <= 64
            && k.bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    };
    for cmd in ["set", "delete", "increment"] {
        let Some(v) = reply.get(cmd) else { continue };
        ensure(p.can("storage.write"), "插件无存储写入权限")?;
        if cmd == "set" {
            for (k, val) in v
                .as_object()
                .ok_or_else(|| Error::bad("set 需要键值对象"))?
            {
                ensure(key_ok(k), "存储键无效")?;
                data.insert(k.clone(), val.clone());
            }
        } else {
            let k = v
                .as_str()
                .filter(|s| key_ok(s))
                .ok_or_else(|| Error::bad("存储键无效"))?;
            if cmd == "delete" {
                data.remove(k);
            } else {
                ensure(p.can("storage.read"), "计数器需要读取权限")?;
                let n = data
                    .get(k)
                    .unwrap_or(&json!(0))
                    .as_u64()
                    .and_then(|n| n.checked_add(1))
                    .ok_or_else(|| Error::bad("计数器无效或溢出"))?;
                data.insert(k.into(), json!(n));
            }
        }
    }
    ensure(
        store::storage_size(&storage)? <= p.manifest.limits.storage as usize * 1024,
        "插件存储超限",
    )?;
    if let Some(change) = reply.get("proposal") {
        ensure(!event, "事件插件不能修改站点或文章")?;
        let valid = match field(change, "kind") {
            "draft" => {
                p.can("content.write")
                    && !field(change, "title").trim().is_empty()
                    && !field(change, "content").is_empty()
            }
            "description" => {
                p.can("site.manage") && (1..=1000).contains(&field(change, "description").len())
            }
            _ => false,
        };
        ensure(valid, "操作未授权或参数无效")?;
        result["proposal"] = change.clone();
        result["approval"] = json!(manifest::checksum(&serde_json::to_vec(&(
            &p.sha256, change
        ))?));
    }
    Ok((storage, result))
}

async fn run(pool: &AnyPool, plugin: &Plugin, request: Value, event: bool) -> Result<Value> {
    let started = Instant::now();
    let result = execute(pool, plugin, request.clone())
        .await
        .and_then(|r| Ok((output(plugin, &r.output, event)?, r)));
    let mut tx = store::lock(pool).await?;
    let mut p = store::get(&mut tx, &plugin.manifest.id).await?;
    ensure(
        p.active() && p.runtime.token == plugin.runtime.token,
        "插件版本或状态已改变，丢弃过期响应",
    )?;
    p.runtime.token.clear();
    p.runtime.until = 0;
    p.last_duration_ms = started.elapsed().as_millis() as u64;
    let mut log = json!({"at":Utc::now().to_rfc3339(),"event":request["event"],"durationMs":p.last_duration_ms,"ok":result.is_ok()});
    let response = match result {
        Ok(((storage, out), metrics)) => {
            p.failures = 0;
            p.last_error.clear();
            p.storage = storage;
            p.peak_memory_ki_b = p.peak_memory_ki_b.max(metrics.memory_kib);
            log["startupMs"] = json!(metrics.startup_ms);
            log["executionMs"] = json!(metrics.execution_ms);
            log["memoryKiB"] = json!(metrics.memory_kib);
            log["fuel"] = json!(metrics.fuel);
            if event {
                ensure(
                    p.runtime
                        .queue
                        .front()
                        .is_some_and(|e| e["eventId"] == request["eventId"]),
                    "事件已过期",
                )?;
                p.runtime.queue.pop_front();
            }
            Ok(out)
        }
        Err(e) => {
            p.failures += 1;
            p.last_error = e.1.clone();
            log["error"] = json!(p.last_error);
            p.runtime.next = Utc::now().timestamp_millis() + 1000 * (1 << p.failures.min(5));
            if p.failures >= p.manifest.failure_policy.pause_after {
                p.enabled = false;
                p.paused = true;
                p.runtime.queue.clear();
                pause_dependents(&mut tx, &p.manifest.id).await?;
            }
            Err(e)
        }
    };
    p.history.push_front(log);
    p.history.truncate(12);
    store::save(&mut tx, &p).await?;
    tx.commit().await?;
    response
}
async fn pause_dependents(conn: &mut sqlx::AnyConnection, id: &str) -> Result<()> {
    let mut registry = store::all(conn).await?;
    let mut ids = vec![id.to_string()];
    while let Some(id) = ids.pop() {
        for p in registry
            .values_mut()
            .filter(|p| p.enabled && p.manifest.requires.contains_key(&id))
        {
            p.reset();
            p.paused = true;
            p.last_error = format!("所需插件 {id} 已暂停");
            store::save(conn, p).await?;
            ids.push(p.manifest.id.clone());
        }
    }
    Ok(())
}

async fn approved_get(url: &str) -> Result<String> {
    ensure(
        std::env::var("CMS_PLUGIN_GET_URLS")
            .unwrap_or_default()
            .split(',')
            .any(|v| v.trim() == url)
            && url::Url::parse(url).is_ok_and(|v| {
                v.scheme() == "https"
                    && v.has_host()
                    && v.username().is_empty()
                    && v.password().is_none()
            }),
        "目标不在站主 HTTPS 白名单内",
    )?;
    let fail = || Error::bad("受控请求失败或超时");
    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(2))
        .build()
        .map_err(|_| fail())?;
    let mut response = client.get(url).send().await.map_err(|_| fail())?;
    ensure(response.status().is_success(), "目标服务没有返回成功响应")?;
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| fail())? {
        ensure(bytes.len() + chunk.len() <= 8192, "受控请求响应超过 8 KiB")?;
        bytes.extend_from_slice(&chunk);
    }
    String::from_utf8(bytes).map_err(|_| Error::bad("响应不是 UTF-8"))
}

async fn record_application(
    pool: &AnyPool,
    plugin: &Plugin,
    started: Instant,
    applied: &Result<Json<Value>>,
) -> Result<()> {
    let mut tx = store::lock(pool).await?;
    let mut current = store::get(&mut tx, &plugin.manifest.id).await?;
    ensure(current.sha256 == plugin.sha256, "插件版本已改变")?;
    let mut log = json!({"at":Utc::now().to_rfc3339(),"event":"admin.apply",
        "durationMs":started.elapsed().as_millis() as u64,"ok":applied.is_ok()});
    if let Err(error) = applied {
        log["error"] = json!(error.1);
    }
    current.history.push_front(log);
    current.history.truncate(12);
    store::save(&mut tx, &current).await?;
    tx.commit().await?;
    Ok(())
}

pub async fn action(
    State(s): State<App>,
    Path(id): Path<String>,
    Json(input): Json<Value>,
) -> Result<Json<Value>> {
    let mut p = store::get(&mut *s.pool.acquire().await?, &id).await?;
    ensure(
        p.active()
            && p.can("ui.admin")
            && p.manifest.contributes.iter().any(|c| {
                c["point"] == "admin.page" && c["view"] == "action" && c["id"] == input["page"]
            }),
        "后台插件操作未授权",
    )?;
    let text = field(&input, "input");
    ensure(text.len() <= 8192, "输入不超过 8 KiB")?;
    let mut request = json!({"event":"admin.action","page":input["page"],"input":text});
    if let Some(draft) = input["draftId"].as_str() {
        ensure(p.can("draft.read"), "未授权草稿读取")?;
        let item = crate::admin::detail(State(s.clone()), Path(draft.into()))
            .await?
            .0;
        ensure(item["draft"] == true, "仅能选择草稿")?;
        request["draft"] = json!({"title":item["title"],"content":item["content"]});
    }
    if let Some(url) = input["getUrl"].as_str() {
        ensure(p.can("network.request"), "未授权网络请求")?;
        request["response"] = json!(approved_get(url).await?);
    }
    let mut tx = store::lock(&s.pool).await?;
    let fresh = store::get(&mut tx, &id).await?;
    ensure(fresh.sha256 == p.sha256, "插件版本已改变")?;
    p = fresh;
    claim(&mut p, Utc::now().timestamp_millis())?;
    store::save(&mut tx, &p).await?;
    tx.commit().await?;
    let mut result = run(&s.pool, &p, request, false).await?;
    let mut version = Value::Null;
    if result["proposal"]["kind"] == "description" {
        let current = crate::admin::settings(State(s.clone())).await?.0;
        version = current["editVersion"].clone();
        // Bind approval to the exact settings reviewed by the owner. On a
        // concurrent change, return a fresh proposal instead of auto-applying.
        result["approval"] = json!(manifest::checksum(&serde_json::to_vec(&(
            &p.sha256,
            &result["proposal"],
            &version
        ))?));
        result["currentDescription"] = current["siteDescription"].clone();
    }
    if let Some(change) = result.get("proposal")
        && input["approval"] == result["approval"]
    {
        let started = Instant::now();
        let applied = match field(change, "kind") {
            "draft" => {
                crate::admin::create(
                    State(s.clone()),
                    Json(json!({
                        "title":change["title"],"content":change["content"],"draft":true
                    })),
                )
                .await
            }
            "description" => {
                crate::admin::put_settings(
                    State(s.clone()),
                    Json(json!({
                        "siteDescription":change["description"],"editVersion":version
                    })),
                )
                .await
            }
            _ => return Err(Error::bad("不支持的操作")),
        };
        // Do not cause a successfully committed action to be repeated if only
        // the separate audit record failed to save.
        if let Err(error) = record_application(&s.pool, &p, started, &applied).await {
            eprintln!("无法保存插件操作结果：{error}");
        }
        let _ = applied?;
        result = json!({"message":"已应用站主批准的更改"});
    }
    Ok(Json(result))
}
