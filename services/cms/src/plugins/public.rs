use super::store::{self, Plugin};
use crate::{
    app::{App, Error, Result},
    site::{field, resource_type},
};
use axum::{
    Json,
    extract::{Path, Query, State},
    http::header::*,
    response::{Html, IntoResponse, Response},
};
use serde::Deserialize;
use serde_json::{Value, json};

fn visible(p: &Plugin) -> bool {
    p.active() && p.can("ui.public")
}
fn extension(p: &Plugin, c: &Value) -> Value {
    let mut out = c.clone();
    if let Some(map) = c["bindings"].as_object() {
        for (name, key) in map {
            if p.can("config.read")
                && let Some(key) = key.as_str()
            {
                out[name] = p.config[key].clone();
            }
        }
        out.as_object_mut().unwrap().remove("bindings");
    }
    let m = &p.manifest;
    out["pluginId"] = json!(m.id);
    out["version"] = json!(m.version);
    out["priority"] = json!(p.priority);
    let root = format!("/api/public/plugins/{}", m.id);
    let id = field(c, "id");
    match field(c, "point") {
        "site.page" => out["shareUrl"] = json!(format!("/share/plugins/{}/{id}", m.id)),
        "site.frame" => out["frameUrl"] = json!(format!("{root}/frame?v={}", m.version)),
        "site.overlay" => out["assetUrl"] = json!(format!("{root}/asset/{id}?v={}", m.version)),
        _ => {}
    }
    out
}
pub async fn list(State(s): State<App>) -> Result<Json<Vec<Value>>> {
    Ok(Json(items(&mut *s.pool.acquire().await?).await?))
}

async fn items(conn: &mut sqlx::AnyConnection) -> Result<Vec<Value>> {
    if store::safe() {
        return Ok(vec![]);
    }
    let mut items = vec![];
    for plugin in store::all(conn).await?.values().filter(|p| visible(p)) {
        for c in &plugin.manifest.contributes {
            if field(c, "point").starts_with("site.") || c["point"] == "post.after" {
                items.push(extension(plugin, c));
            }
        }
    }
    items.sort_by(|a, b| {
        b["priority"]
            .as_i64()
            .cmp(&a["priority"].as_i64())
            .then_with(|| field(a, "pluginId").cmp(field(b, "pluginId")))
            .then_with(|| field(a, "id").cmp(field(b, "id")))
    });
    Ok(items)
}

#[derive(Deserialize)]
pub struct Page {
    path: String,
}

pub async fn page(state: State<App>, Query(q): Query<Page>) -> Result<Json<Value>> {
    page_for_path(&mut *state.0.pool.acquire().await?, &q.path)
        .await
        .map(Json)
}

pub async fn page_for_path(conn: &mut sqlx::AnyConnection, path: &str) -> Result<Value> {
    if !super::available(conn).await? {
        return Err(Error::missing());
    }
    items(conn)
        .await?
        .into_iter()
        .find(|item| item["point"] == "site.page" && item["path"] == path)
        .ok_or_else(Error::missing)
}

pub async fn asset(
    State(s): State<App>,
    Path((id, key)): Path<(String, String)>,
) -> Result<Response> {
    let p = store::get(&mut *s.pool.acquire().await?, &id).await?;
    let c = p
        .manifest
        .contributes
        .iter()
        .find(|c| visible(&p) && c["point"] == "site.overlay" && c["id"] == key)
        .ok_or_else(Error::missing)?;
    let name = field(c, "asset");
    let mime = resource_type(name).ok_or_else(Error::missing)?;
    let data = store::bundle(&mut *s.pool.acquire().await?, &p).await?;
    let image = store::files(data)
        .await?
        .remove(name)
        .ok_or_else(Error::missing)?;
    Ok((
        [
            (CONTENT_TYPE, mime),
            (CACHE_CONTROL, "no-store"),
            (CONTENT_SECURITY_POLICY, "sandbox; default-src 'none'"),
        ],
        image,
    )
        .into_response())
}

pub async fn browser(State(s): State<App>, Path(id): Path<String>) -> Result<Response> {
    frame(&s, &id, false).await
}
pub async fn admin_frame(State(s): State<App>, Path(id): Path<String>) -> Result<Response> {
    frame(&s, &id, true).await
}

async fn frame(s: &App, id: &str, admin: bool) -> Result<Response> {
    let p = store::get(&mut *s.pool.acquire().await?, id).await?;
    let allowed = p.active()
        && p.manifest.contributes.iter().any(|c| {
            if admin {
                p.can("ui.admin") && c["point"] == "admin.page" && c["view"] == "frame"
            } else {
                p.can("ui.public") && c["point"] == "site.frame"
            }
        });
    if !allowed {
        return Err(Error::missing());
    }
    let name = p
        .manifest
        .entry
        .browser
        .as_ref()
        .ok_or_else(Error::missing)?;
    let data = store::bundle(&mut *s.pool.acquire().await?, &p).await?;
    let html = String::from_utf8(
        store::files(data)
            .await?
            .remove(name)
            .ok_or_else(Error::missing)?,
    )
    .map_err(|_| Error::missing())?;
    const CSP: &str = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; connect-src 'none'; form-action 'none'; base-uri 'none'; frame-src 'none'; worker-src 'none'";
    let doc = format!(
        "<!doctype html><meta charset=\"utf-8\"><meta http-equiv=\"Content-Security-Policy\" content=\"{CSP}\"><meta name=\"referrer\" content=\"no-referrer\">{html}"
    );
    Ok((
        [
            (
                CONTENT_SECURITY_POLICY,
                format!("sandbox allow-scripts; {CSP}"),
            ),
            (CACHE_CONTROL, "no-store".to_string()),
            (REFERRER_POLICY, "no-referrer".to_string()),
        ],
        Html(doc),
    )
        .into_response())
}
async fn page_metadata(conn: &mut sqlx::AnyConnection, id: &str, key: &str) -> Result<Value> {
    let p = store::get(conn, id).await?;
    let c = p
        .manifest
        .contributes
        .iter()
        .find(|c| visible(&p) && c["id"] == key && c["point"] == "site.page")
        .ok_or_else(Error::missing)?;
    let mut data = extension(&p, c);
    data["excerpt"] = data["summary"].clone();
    Ok(data)
}
pub async fn share(
    State(s): State<App>,
    Path((id, key)): Path<(String, String)>,
) -> Result<Html<String>> {
    let mut tx = s.pool.begin().await?;
    let meta = page_metadata(&mut tx, &id, &key).await?;
    let settings = s.settings(&mut tx).await?;
    crate::public::share_html(
        &settings,
        &meta,
        field(&meta, "path"),
        &format!("/share/images/plugins/{id}/{key}"),
    )
}
pub async fn share_image(
    State(s): State<App>,
    axum::Extension(images): axum::Extension<crate::public::og::Images>,
    Path((id, key)): Path<(String, String)>,
) -> Result<Response> {
    let mut tx = s.pool.begin().await?;
    let meta = page_metadata(&mut tx, &id, &key).await?;
    crate::public::preview_image(&s, tx, &meta, &images, false).await
}
