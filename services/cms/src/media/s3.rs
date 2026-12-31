use crate::app::{Error, Result};
use axum::http::StatusCode;
use reqwest::{Client, Response, redirect::Policy};
use rusty_s3::{Bucket, Credentials, S3Action, UrlStyle};
use serde::{Deserialize, Serialize};
use std::time::Duration;
use url::Url;
use uuid::Uuid;

const SIGNATURE_TTL: Duration = Duration::from_secs(120);

pub(super) fn http_client() -> Result<Client> {
    Client::builder()
        .redirect(Policy::none())
        .connect_timeout(Duration::from_secs(5))
        .timeout(Duration::from_secs(30))
        .build()
        .map_err(|_| {
            Error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "无法初始化对象存储客户端".into(),
            )
        })
}

// The secret is kept separately so a configuration shown to the admin can
// never serialize it, including when extra profile fields are added later.
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Target {
    pub endpoint: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cdn_url: Option<String>,
    pub bucket: String,
    pub region: String,
    #[serde(default)]
    pub prefix: String,
    pub path_style: bool,
    pub access_key_id: String,
}

fn normalize_cdn_url(raw: &str) -> Result<String> {
    let raw = raw.trim();
    if raw.is_empty() {
        return Ok(String::new());
    }
    if raw.len() > 2048
        || raw.contains('\\')
        || raw.chars().any(char::is_control)
        || raw
            .split_once("://")
            .is_none_or(|(_, rest)| rest.starts_with('/'))
    {
        return Err(Error::bad("请填写完整的 CDN 加速地址"));
    }
    crate::public::base_address(raw)
        .map_err(|_| Error::bad("CDN 加速地址应为不含凭据、查询参数或锚点的 HTTP(S) 地址"))
}

impl Target {
    fn object_path(&self, key: &str) -> String {
        if self.prefix.is_empty() {
            key.to_owned()
        } else {
            format!("{}/{key}", self.prefix)
        }
    }

    pub fn cdn_object_url(&self, key: &str) -> Option<String> {
        let base = self.cdn_url.as_deref().filter(|s| !s.is_empty())?;
        let path = self
            .object_path(key)
            .split('/')
            .map(crate::public::segment)
            .collect::<Vec<_>>()
            .join("/");
        Some(format!("{base}/{path}"))
    }

    pub fn same_location(&self, other: &Self) -> bool {
        self.endpoint == other.endpoint
            && self.bucket == other.bucket
            && self.prefix == other.prefix
            && self.path_style == other.path_style
    }

    pub fn normalize(&mut self) -> Result<()> {
        let endpoint =
            Url::parse(self.endpoint.trim()).map_err(|_| Error::bad("S3 服务端点无效"))?;
        if !matches!(endpoint.scheme(), "http" | "https")
            || endpoint.host().is_none()
            || !endpoint.username().is_empty()
            || endpoint.password().is_some()
            || endpoint.path() != "/"
            || endpoint.query().is_some()
            || endpoint.fragment().is_some()
            || self.endpoint.len() > 1024
        {
            return Err(Error::bad("请填写 S3 服务端点的协议、主机和可选端口"));
        }
        if !self.path_style && endpoint.domain().is_none() {
            return Err(Error::bad("使用 IP 地址时请选择路径式寻址"));
        }
        self.endpoint = endpoint.origin().ascii_serialization();
        if let Some(cdn) = &mut self.cdn_url {
            *cdn = normalize_cdn_url(cdn)?;
        }
        self.bucket = self.bucket.trim().to_owned();
        if !(3..=63).contains(&self.bucket.len())
            || self.bucket.parse::<std::net::Ipv4Addr>().is_ok()
            || self.bucket.split('.').any(|part| {
                part.is_empty()
                    || part.starts_with('-')
                    || part.ends_with('-')
                    || !part
                        .bytes()
                        .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
            })
        {
            return Err(Error::bad(
                "存储桶名称应为 3 至 63 位小写字母、数字、点或短横线",
            ));
        }
        self.region = self.region.trim().to_owned();
        self.access_key_id = self.access_key_id.trim().to_owned();
        if self.region.is_empty()
            || self.region.len() > 64
            || !self
                .region
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
        {
            return Err(Error::bad("S3 区域无效"));
        }
        if self.access_key_id.is_empty()
            || self.access_key_id.len() > 256
            || !self
                .access_key_id
                .bytes()
                .all(|b| b.is_ascii_graphic() && b != b'/')
        {
            return Err(Error::bad("S3 Access Key ID 无效"));
        }
        self.prefix = self.prefix.trim().trim_matches('/').to_owned();
        if self.prefix.len() > 900
            || self.prefix.contains('\\')
            || self.prefix.chars().any(char::is_control)
            || (!self.prefix.is_empty()
                && self.prefix.split('/').any(|p| matches!(p, "" | "." | "..")))
        {
            return Err(Error::bad("请检查对象前缀的长度和路径段"));
        }
        Ok(())
    }
}

pub(super) struct Object {
    client: Client,
    bucket: Bucket,
    credentials: Credentials,
    path: String,
}

fn unavailable(operation: &str) -> Error {
    // reqwest errors can contain the signed URL. Only return the operation.
    Error(
        StatusCode::BAD_GATEWAY,
        format!("S3 {operation}失败，请检查端点、网络和存储桶权限"),
    )
}

fn checked(response: Response, operation: &str) -> Result<Response> {
    if response.status().is_success() {
        return Ok(response);
    }
    let reason = match response.status().as_u16() {
        301 | 302 | 307 | 308 => "请使用存储桶所在区域的直接端点",
        401 | 403 => "请检查访问密钥、区域和存储桶权限",
        404 => "请检查服务端点和存储桶名称",
        _ => "请检查存储配置与服务状态",
    };
    Err(Error(
        StatusCode::BAD_GATEWAY,
        format!(
            "S3 {operation}失败（HTTP {}），{reason}",
            response.status().as_u16()
        ),
    ))
}

impl Object {
    pub fn new(client: &Client, target: &Target, secret: &str, key: &str) -> Result<Self> {
        let style = if target.path_style {
            UrlStyle::Path
        } else {
            UrlStyle::VirtualHost
        };
        let endpoint = Url::parse(&target.endpoint).map_err(|_| Error::bad("S3 服务端点无效"))?;
        let bucket = Bucket::new(
            endpoint,
            style,
            target.bucket.clone(),
            target.region.clone(),
        )
        .map_err(|_| Error::bad("无法构造存储桶地址"))?;
        let path = target.object_path(key);
        Ok(Self {
            client: client.clone(),
            credentials: Credentials::new(&target.access_key_id, secret),
            bucket,
            path,
        })
    }

    pub async fn put(&self, data: &[u8], mime: &str) -> Result<()> {
        let url = self
            .bucket
            .put_object(Some(&self.credentials), &self.path)
            .sign(SIGNATURE_TTL);
        let response = self
            .client
            .put(url)
            .header("Content-Type", mime)
            .body(data.to_vec())
            .send()
            .await
            .map_err(|_| unavailable("写入"))?;
        checked(response, "写入")?;
        Ok(())
    }

    pub async fn read(&self, size: usize) -> Result<Option<Vec<u8>>> {
        let url = self
            .bucket
            .get_object(Some(&self.credentials), &self.path)
            .sign(SIGNATURE_TTL);
        let response = self
            .client
            .get(url)
            .send()
            .await
            .map_err(|_| unavailable("读取"))?;
        if response.status() == StatusCode::NOT_FOUND {
            return Ok(None);
        }
        let mut response = checked(response, "读取")?;
        let mismatch = || {
            Error(
                StatusCode::BAD_GATEWAY,
                "S3 返回的文件大小与记录不符".into(),
            )
        };
        if response
            .content_length()
            .is_some_and(|length| length != size as u64)
        {
            return Err(mismatch());
        }
        let mut data = Vec::new();
        while let Some(chunk) = response.chunk().await.map_err(|_| unavailable("读取"))? {
            if data.len() + chunk.len() > size {
                return Err(mismatch());
            }
            data.extend_from_slice(&chunk);
        }
        if data.len() != size {
            return Err(mismatch());
        }
        Ok(Some(data))
    }

    pub async fn delete(&self) -> Result<()> {
        if self.try_delete().await? {
            Ok(())
        } else {
            Err(unavailable("删除"))
        }
    }

    // Only a definitive permission refusal is eligible for restoring a row.
    // Network failures can follow a successful deletion and must be retried.
    pub(super) async fn try_delete(&self) -> Result<bool> {
        let url = self
            .bucket
            .delete_object(Some(&self.credentials), &self.path)
            .sign(SIGNATURE_TTL);
        let response = self
            .client
            .delete(url)
            .send()
            .await
            .map_err(|_| unavailable("删除"))?;
        if matches!(
            response.status(),
            StatusCode::FORBIDDEN | StatusCode::UNAUTHORIZED
        ) {
            return Ok(false);
        }
        if response.status() != StatusCode::NOT_FOUND {
            checked(response, "删除")?;
        }
        Ok(true)
    }

    pub async fn probe(client: &Client, target: &Target, secret: &str) -> Result<()> {
        let key = format!("quillstack-test-{}.txt", Uuid::new_v4().simple());
        let probe = Self::new(client, target, secret, &key)?;
        let content = Uuid::new_v4().to_string();
        probe.put(content.as_bytes(), "text/plain").await?;
        let read = probe.read(content.len()).await;
        probe.delete().await?;
        if read?.as_deref() != Some(content.as_bytes()) {
            return Err(Error(
                StatusCode::BAD_GATEWAY,
                "S3 测试对象读写校验失败".into(),
            ));
        }
        Ok(())
    }
}
