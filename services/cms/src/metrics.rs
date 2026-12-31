//! Optional, bounded, per-process reader diagnostics. No user identity, URLs,
//! stack traces or writable database tables.
use crate::app::{App, Error, Result};
use axum::{
    Extension, Json,
    body::Bytes,
    extract::State,
    http::{HeaderMap, StatusCode},
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    collections::VecDeque,
    sync::{Arc, Mutex},
};

#[derive(Default)]
struct Window {
    second: i64,
    requests: u32,
    samples: VecDeque<Value>,
}

#[derive(Clone, Default)]
pub struct Store(Arc<Mutex<Window>>);

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Sample {
    page: String,
    name: String,
    value: u32,
}
impl Sample {
    fn valid(&self) -> bool {
        matches!(
            self.page.as_str(),
            "home"
                | "posts"
                | "post"
                | "pages"
                | "archives"
                | "friends"
                | "about"
                | "tags"
                | "category"
                | "search"
                | "page"
        ) && match self.name.as_str() {
            "error" | "rejection" | "resource_error" => self.value == 1,
            "ttfb_ms" | "load_ms" | "lcp_ms" | "cls_milli" | "interaction_ms" => {
                self.value <= 3_600_000
            }
            _ => false,
        }
    }
}

pub async fn collect(
    State(app): State<App>,
    Extension(store): Extension<Store>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<StatusCode> {
    if headers
        .get("sec-fetch-site")
        .is_some_and(|h| h != "same-origin")
        || headers
            .get("content-type")
            .and_then(|h| h.to_str().ok())
            .and_then(|s| s.split(';').next())
            != Some("application/json")
    {
        return Err(Error::bad("仅接受站内 JSON 报告"));
    }
    let received = chrono::Utc::now().timestamp();
    {
        let mut window = store.0.lock().unwrap_or_else(|e| e.into_inner());
        if received != window.second {
            window.second = received;
            window.requests = 0;
        }
        if window.requests >= 60 {
            return Err(Error(
                StatusCode::TOO_MANY_REQUESTS,
                "报告发送过于频繁".into(),
            ));
        }
        window.requests += 1;
    }
    let samples: Vec<Sample> =
        serde_json::from_slice(&body).map_err(|_| Error::bad("无效的性能数据"))?;
    if samples.is_empty() || samples.len() > 8 || !samples.iter().all(Sample::valid) {
        return Err(Error::bad("无效的性能数据"));
    }
    let mut conn = app.pool.acquire().await?;
    let settings = app.settings(&mut conn).await?;
    let cfg = &settings["readerServices"];
    if cfg["monitor"] != "report" || cfg["reportPath"] != "/api/metrics" {
        return Err(Error::missing());
    }
    let mut window = store.0.lock().unwrap_or_else(|e| e.into_inner());
    for sample in samples {
        if window.samples.len() >= 256 {
            window.samples.pop_front();
        }
        window.samples.push_back(
            json!({"at":received,"page":sample.page,"name":sample.name,"value":sample.value}),
        );
    }
    Ok(StatusCode::NO_CONTENT)
}

pub async fn recent(Extension(store): Extension<Store>) -> Json<Value> {
    let window = store.0.lock().unwrap_or_else(|e| e.into_inner());
    Json(json!(window.samples.iter().rev().collect::<Vec<_>>()))
}
