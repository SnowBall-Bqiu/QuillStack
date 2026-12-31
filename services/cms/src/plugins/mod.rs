mod admin;
mod manifest;
mod public;
mod runtime;
mod sandbox;
mod store;
#[cfg(test)]
mod tests;
use crate::app::App;
use axum::{
    Router,
    routing::{get, post, put},
};
pub use public::page_for_path;
pub use runtime::{notify, start};
pub use sandbox::worker_main;

/// For the migration report only. Never include plugin config, code or private data.
pub async fn migration_pages(conn: &mut sqlx::AnyConnection) -> crate::app::Result<Vec<String>> {
    plugin_pages(conn, false).await
}

pub async fn sitemap_pages(conn: &mut sqlx::AnyConnection) -> crate::app::Result<Vec<String>> {
    plugin_pages(conn, true).await
}

pub(super) async fn available(conn: &mut sqlx::AnyConnection) -> crate::app::Result<bool> {
    let query = if conn.backend_name() == "MySQL" {
        "SELECT COUNT(*) FROM information_schema.tables WHERE table_schema=DATABASE() AND table_name='cms_plugins'"
    } else {
        "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name='cms_plugins'"
    };
    let available: i64 = sqlx::query_scalar(query).fetch_one(&mut *conn).await?;
    Ok(available != 0)
}

async fn plugin_pages(
    conn: &mut sqlx::AnyConnection,
    active_only: bool,
) -> crate::app::Result<Vec<String>> {
    if !available(conn).await? {
        return Ok(vec![]);
    }
    Ok(store::all(conn)
        .await?
        .values()
        .filter(|p| p.installed && (!active_only || (p.active() && p.can("ui.public"))))
        .flat_map(|p| p.manifest.pages().map(str::to_owned))
        .collect())
}

pub fn admin_router() -> Router<App> {
    Router::new()
        .route("/plugins", get(admin::list))
        .route("/plugins/inspect", post(admin::inspect))
        .route("/plugins/install", post(admin::install))
        .route("/plugins/{id}", put(admin::control))
        .route("/plugins/{id}/action", post(runtime::action))
        .route("/plugins/{id}/frame", get(public::admin_frame))
}
pub fn public_router() -> Router<App> {
    Router::new()
        .route("/api/public/plugins", get(public::list))
        .route("/api/public/plugins/page", get(public::page))
        .route("/api/public/plugins/{id}/frame", get(public::browser))
        .route("/api/public/plugins/{id}/asset/{key}", get(public::asset))
        .route("/share/plugins/{id}/{key}", get(public::share))
        .route("/share/images/plugins/{id}/{key}", get(public::share_image))
}
