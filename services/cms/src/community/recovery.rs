//! Local database maintenance only. Never register this command as an HTTP route.
use super::{accounts, config, lock};
use anyhow::{Result, ensure};
use serde_json::json;
use sqlx::{AnyConnection, Connection};
use std::io::{self, IsTerminal, Read};

const HELP: &str = "用法：quillstack-cms reset-owner-password [--disable-owner-captcha]
设置 DATABASE_URL 指向已安装的数据库。通过管道输入两行相同的新密码（UTF-8，8 至 128 个字符）。
这会撤销所有站主会话。可选参数仅关闭站主登录的人机验证。详见 docs/community.md。";

pub async fn recover_owner(mut args: impl Iterator<Item = String>) -> Result<()> {
    let disable_captcha = match (args.next().as_deref(), args.next()) {
        (None, None) => false,
        (Some("--disable-owner-captcha"), None) => true,
        (Some("--help"), None) => {
            println!("{HELP}");
            return Ok(());
        }
        _ => anyhow::bail!("{HELP}"),
    };
    let url = std::env::var("DATABASE_URL")
        .ok()
        .filter(|v| !v.trim().is_empty())
        .ok_or_else(|| anyhow::anyhow!("请显式设置 DATABASE_URL 指向已安装的站点数据库"))?;
    let input = io::stdin();
    ensure!(
        !input.is_terminal(),
        "为避免密码回显，请通过管道输入。\n{HELP}"
    );
    reset(&url, input, disable_captcha).await?;
    eprintln!("站主密码已重置，所有站主登录会话已撤销。");
    if disable_captcha {
        eprintln!("已单独关闭站主登录验证。请在登录后核对验证服务并恢复此场景。");
    }
    Ok(())
}

fn read_password(input: impl Read) -> Result<String> {
    // Two lines of up to 128 four-byte characters plus CRLF each.
    const MAX: u64 = 2 * (128 * 4 + 2);
    let mut text = String::new();
    let bytes = input.take(MAX + 1).read_to_string(&mut text)?;
    ensure!(bytes as u64 <= MAX, "密码输入过长");
    let mut lines = text.lines();
    let first = lines.next().unwrap_or_default();
    ensure!(
        lines.next() == Some(first) && lines.next().is_none(),
        "请提供两行相同的新密码"
    );
    Ok(first.to_owned())
}

// Do not call db::open: recovery must neither create nor migrate a database.
async fn existing_database(url: &str) -> Result<AnyConnection> {
    let mut url = url::Url::parse(url).map_err(|_| anyhow::anyhow!("DATABASE_URL 格式错误"))?;
    match url.scheme() {
        "sqlite" => {
            let options: Vec<_> = url
                .query_pairs()
                .into_owned()
                .filter(|(key, value)| key != "mode" || value != "rwc")
                .collect();
            url.set_query(None);
            if !options.is_empty() {
                url.query_pairs_mut().extend_pairs(options);
            }
        }
        "mysql" => {}
        _ => anyhow::bail!("DATABASE_URL 只支持 SQLite 或 MySQL"),
    }
    sqlx::any::install_default_drivers();
    AnyConnection::connect(url.as_str())
        .await
        .map_err(|_| anyhow::anyhow!("无法连接现有数据库，请核对 DATABASE_URL 和读写权限"))
}

pub(super) async fn reset(url: &str, input: impl Read, disable_captcha: bool) -> Result<()> {
    let password = read_password(input)?;
    let phc = accounts::password_work(&password, None).await?;
    let mut conn = existing_database(url).await?;
    let mut tx = conn.begin().await?;
    lock(&mut tx).await?;
    let owners: Vec<String> =
        sqlx::query_scalar("SELECT member_id FROM qs_members WHERE account_type='owner' LIMIT 2")
            .fetch_all(&mut *tx)
            .await?;
    let [owner] = owners.as_slice() else {
        anyhow::bail!("数据库中没有唯一站主，请核对站点和安装状态");
    };
    sqlx::query("UPDATE qs_members SET password_phc=? WHERE member_id=? AND account_type='owner'")
        .bind(phc)
        .bind(owner)
        .execute(&mut *tx)
        .await?;
    sqlx::query("DELETE FROM qs_sessions WHERE member_id=?")
        .bind(owner)
        .execute(&mut *tx)
        .await?;
    if disable_captcha {
        config::update(&mut tx, &json!({"captcha":{"checks":{"owner":"off"}}})).await?;
    }
    tx.commit().await?;
    Ok(())
}
