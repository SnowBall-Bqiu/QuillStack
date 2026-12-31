use crate::app::Result;
use crate::site::hash;
use axum::body::Bytes;
use redis::{AsyncCommands, aio::MultiplexedConnection};
use std::{
    collections::HashMap,
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    time::{Duration, Instant},
};
use tokio::{
    sync::{Mutex, RwLock},
    time::{sleep, timeout},
};

#[derive(Default)]
struct Local {
    entries: HashMap<String, (Instant, Bytes)>,
    used: usize,
}
type RedisLink = Arc<RwLock<Option<MultiplexedConnection>>>;
pub struct Cache {
    enabled: Arc<AtomicBool>,
    configured: bool,
    capacity: usize,
    remote: RedisLink,
    local: Mutex<Local>,
}

const DEADLINE: Duration = Duration::from_millis(250);
const TTL: u64 = 180;
const MAX_OBJECT: usize = 2 * 1024 * 1024;

impl Cache {
    pub fn new(enabled: bool, url: Option<String>, capacity: usize) -> Result<Self> {
        let cache = Self {
            enabled: Arc::new(AtomicBool::new(enabled)),
            configured: url.as_deref().is_some_and(|url| !url.trim().is_empty()),
            capacity,
            remote: Arc::default(),
            local: Mutex::default(),
        };
        if let Some(url) = url.filter(|s| !s.trim().is_empty()) {
            let Ok(client) = redis::Client::open(url) else {
                eprintln!("REDIS_URL 格式有误，启用缓存时将使用本地内存。");
                return Ok(cache);
            };
            let slot = cache.remote.clone();
            let active = Arc::downgrade(&cache.enabled);
            tokio::spawn(async move {
                let mut backoff = 1;
                while active.strong_count() > 0 {
                    if !active
                        .upgrade()
                        .is_some_and(|flag| flag.load(Ordering::Relaxed))
                    {
                        *slot.write().await = None;
                        sleep(Duration::from_secs(1)).await;
                        continue;
                    }
                    if slot.read().await.is_none() {
                        match timeout(
                            Duration::from_secs(2),
                            client.get_multiplexed_async_connection(),
                        )
                        .await
                        {
                            Ok(Ok(conn)) => {
                                *slot.write().await = Some(conn);
                                backoff = 1;
                            }
                            _ => {
                                backoff = (backoff * 2).min(30);
                            }
                        }
                    }
                    sleep(Duration::from_secs(backoff)).await;
                }
            });
        }
        Ok(cache)
    }

    // A DB revision is shared by all replicas, even during a Redis outage.
    // Never promote unversioned local data to a recovered Redis instance.
    fn key(version: &str, path: &str) -> String {
        format!("quillstack:1:{version}:{}", hash(path))
    }

    pub fn enabled(&self) -> bool {
        self.enabled.load(Ordering::Relaxed)
    }

    pub async fn set_enabled(&self, enabled: bool) {
        if self.enabled.swap(enabled, Ordering::Relaxed) != enabled && !enabled {
            *self.remote.write().await = None;
            *self.local.lock().await = Local::default();
        }
    }
    pub async fn status(&self) -> serde_json::Value {
        // The management page may be the only traffic since Redis went offline.
        // A cached connection by itself is not evidence the server is reachable.
        let remote = self.remote.read().await.clone();
        let mode = if !self.enabled() {
            "off"
        } else if let Some(mut conn) = remote {
            match timeout(
                DEADLINE,
                redis::cmd("PING").query_async::<String>(&mut conn),
            )
            .await
            {
                Ok(Ok(_)) => "redis",
                _ => {
                    *self.remote.write().await = None;
                    "memory"
                }
            }
        } else {
            "memory"
        };
        let local = self.local.lock().await;
        serde_json::json!({"enabled":self.enabled(),"mode":mode,"redisConfigured":self.configured,"capacity":self.capacity,"used":local.used,"ttl":TTL,"maxItem":MAX_OBJECT})
    }

    pub async fn get(&self, version: &str, path: &str) -> Option<Bytes> {
        if !self.enabled() {
            return None;
        }
        let key = Self::key(version, path);
        let conn = self.remote.read().await.clone();
        if let Some(mut conn) = conn {
            match timeout(DEADLINE, conn.get::<_, Option<Vec<u8>>>(&key)).await {
                Ok(Ok(data)) => return data.map(Bytes::from),
                _ => *self.remote.write().await = None,
            }
        }
        let local = self.local.lock().await;
        local
            .entries
            .get(&key)
            .filter(|(expiry, _)| *expiry > Instant::now())
            .map(|(_, v)| v.clone())
    }

    pub async fn put(&self, version: &str, path: &str, data: Bytes) {
        if !self.enabled() || data.len() > MAX_OBJECT {
            return;
        }
        let key = Self::key(version, path);
        let conn = self.remote.read().await.clone();
        if let Some(mut conn) = conn {
            match timeout(DEADLINE, conn.set_ex::<_, _, ()>(&key, data.as_ref(), TTL)).await {
                Ok(Ok(())) => return,
                _ => *self.remote.write().await = None,
            }
        }
        let weight = data.len() + key.len() + 96;
        if weight > self.capacity {
            return;
        }
        let mut local = self.local.lock().await;
        if let Some((_, old)) = local.entries.remove(&key) {
            local.used -= old.len() + key.len() + 96;
        }
        while local.used + weight > self.capacity {
            let Some(first) = local
                .entries
                .iter()
                .min_by_key(|(_, item)| item.0)
                .map(|(k, _)| k.clone())
            else {
                break;
            };
            if let Some((_, old)) = local.entries.remove(&first) {
                local.used -= old.len() + first.len() + 96;
            }
        }
        local.used += weight;
        local
            .entries
            .insert(key, (Instant::now() + Duration::from_secs(TTL), data));
    }
}
