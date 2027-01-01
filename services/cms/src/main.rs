mod admin;
mod app;
mod cache;
mod community;
mod db;
mod media;
mod metrics;
mod package;
mod pages;
mod plugins;
mod public;
mod publication;
mod readiness;
mod site;
#[cfg(test)]
mod tests;
mod web;
mod workspace;

fn main() -> anyhow::Result<()> {
    let mut args = std::env::args().skip(1);
    let command = args.next();
    if command.as_deref() == Some("--plugin-worker") {
        return plugins::worker_main();
    }
    tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()?
        .block_on(async {
            match command.as_deref() {
                None => app::run().await,
                Some("reset-owner-password") => community::recover_owner(args).await,
                _ => anyhow::bail!("未知命令。使用 reset-owner-password --help 查看站主恢复说明。"),
            }
        })
}
