//! A guest is only decoded and instantiated inside a short-lived process.
//! There is deliberately no linker registration (including WASI).
use super::manifest::{Limits, MAX_IO, MAX_WASM, ensure};
use crate::app::{Error, Result};
use base64::{Engine as _, engine::general_purpose::STANDARD};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    io::{Read, Write},
    process::Stdio,
    time::Duration,
};
use tokio::{io::AsyncWriteExt, process::Command, sync::Semaphore};
use wasmi::{Config, Engine, Linker, Module, Store, StoreLimitsBuilder};

static SLOTS: Semaphore = Semaphore::const_new(3);
#[derive(Serialize, Deserialize)]
struct Input {
    limits: Limits,
    module: String,
    request: Option<Value>,
}
#[derive(Serialize, Deserialize, Debug)]
pub struct Reply {
    pub output: Value,
    pub memory_kib: usize,
    pub fuel: u64,
    #[serde(skip)]
    pub startup_ms: u64,
    #[serde(skip)]
    pub execution_ms: u64,
}
const CAP: usize = MAX_WASM * 2 + MAX_IO;

#[cfg(target_os = "linux")]
fn isolate() -> anyhow::Result<()> {
    // The child runs before tokio is initialized. Cap address space as well
    // as guest pages, and remove core dumps and file output.
    for (kind, n) in [
        (libc::RLIMIT_AS, 256 * 1024 * 1024),
        (libc::RLIMIT_CPU, 1),
        (libc::RLIMIT_CORE, 0),
        (libc::RLIMIT_FSIZE, 0),
        (libc::RLIMIT_NOFILE, 16),
    ] {
        let lim = libc::rlimit {
            rlim_cur: n,
            rlim_max: n,
        };
        // SAFETY: lim is valid for this synchronous syscall and only affects this child.
        if unsafe { libc::setrlimit(kind, &lim) } != 0 {
            return Err(std::io::Error::last_os_error().into());
        }
    }
    // SAFETY: no pointers are passed; use only Linux's scalar no-new-privileges flag.
    if unsafe { libc::prctl(libc::PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0) } != 0 {
        return Err(std::io::Error::last_os_error().into());
    }
    Ok(())
}

fn execute(input: Input) -> anyhow::Result<Reply> {
    anyhow::ensure!(
        (1..=64).contains(&input.limits.memory) && (1..=500).contains(&input.limits.cpu)
    );
    #[cfg(target_os = "linux")]
    {
        // ITIMER_PROF charges both kernel and user CPU time in this one-shot
        // process. Runtime dispatch allows only one call per plugin per second.
        let limit = libc::itimerval {
            it_interval: libc::timeval {
                tv_sec: 0,
                tv_usec: 0,
            },
            it_value: libc::timeval {
                tv_sec: 0,
                tv_usec: (input.limits.cpu * 1000).into(),
            },
        };
        // SAFETY: limit lives for the syscall, the previous timer is not needed.
        if unsafe { libc::setitimer(libc::ITIMER_PROF, &limit, std::ptr::null_mut()) } != 0 {
            return Err(std::io::Error::last_os_error().into());
        }
    }
    let wasm = STANDARD.decode(input.module)?;
    anyhow::ensure!(wasm.len() <= MAX_WASM);
    let mut config = Config::default();
    config.consume_fuel(true);
    let engine = Engine::new(&config);
    let module = Module::new(&engine, wasm.as_slice())?;
    anyhow::ensure!(module.imports().next().is_none(), "imports unavailable");
    let limits = StoreLimitsBuilder::new()
        .memory_size(input.limits.memory as usize * 1024 * 1024)
        .memories(1)
        .tables(1)
        .instances(1)
        .table_elements(2048)
        .trap_on_grow_failure(true)
        .build();
    let mut store = Store::new(&engine, limits);
    store.limiter(|limits| limits);
    let fuel = u64::from(input.limits.cpu) * 10_000;
    store.set_fuel(fuel)?;
    let instance = Linker::new(&engine)
        .instantiate(&mut store, &module)?
        .start(&mut store)?;
    let memory = instance
        .get_memory(&store, "memory")
        .ok_or_else(|| anyhow::anyhow!("memory"))?;
    let handle = instance.get_typed_func::<(i32, i32), i64>(&store, "handle")?;
    anyhow::ensure!(memory.data_size(&store) >= MAX_IO);
    let output = if let Some(request) = input.request {
        let data = serde_json::to_vec(&request)?;
        anyhow::ensure!(data.len() <= MAX_IO);
        memory.write(&mut store, 0, &data)?;
        let pair = handle.call(&mut store, (0, data.len() as i32))? as u64;
        let (offset, len) = ((pair >> 32) as usize, (pair as u32) as usize);
        anyhow::ensure!(len <= MAX_IO);
        let mut bytes = vec![0u8; len];
        memory.read(&store, offset, &mut bytes)?;
        let value: Value = serde_json::from_slice(&bytes)?;
        anyhow::ensure!(value.is_object());
        value
    } else {
        json!({})
    };
    Ok(Reply {
        output,
        memory_kib: memory.data_size(&store) / 1024,
        fuel: fuel - store.get_fuel()?,
        startup_ms: 0,
        execution_ms: 0,
    })
}

pub fn worker_main() -> anyhow::Result<()> {
    #[cfg(target_os = "linux")]
    isolate()?;
    let mut data = Vec::new();
    std::io::stdin()
        .take((CAP + 1) as u64)
        .read_to_end(&mut data)?;
    anyhow::ensure!(data.len() <= CAP);
    let input: Input = serde_json::from_slice(&data)?;
    #[cfg(test)]
    if let Some(body) = &input.request {
        if body["_testFailure"] == "exit" {
            std::process::exit(70);
        }
        if body["_testFailure"] == "hang" {
            std::thread::sleep(Duration::from_secs(5));
        }
    }
    let result = execute(input);
    let out = match result {
        Ok(reply) => serde_json::to_string(&reply)?,
        Err(err) => {
            let msg = err.to_string().to_ascii_lowercase();
            if msg.contains("fuel") {
                "fuel".to_string()
            } else if msg.contains("memory") || msg.contains("grow") {
                "memory".to_string()
            } else {
                "invalid".to_string()
            }
        }
    };
    writeln!(std::io::stdout(), "\nQS-WORKER {out}")?;
    Ok(())
}

// In tests the parent executable is a libtest harness, not the production main.
#[cfg(test)]
#[test]
fn test_worker() {
    if std::env::var_os("QS_PRIVATE_TEST_WORKER").is_some() {
        std::io::stderr().write_all(b"R").unwrap();
        worker_main().unwrap();
        // The response has been written. Exclude libtest's final reporting and
        // teardown from the guest deadline in the test-only subprocess.
        std::io::stdout().flush().unwrap();
        std::process::exit(0);
    }
}

// Loading the debug libtest executable under concurrent builds can take longer
// than a guest's entire allowance. Wait only for libtest to enter test_worker;
// the guest receives no input until the normal invocation deadline starts.
#[cfg(test)]
async fn wait_for_test_worker(child: &mut tokio::process::Child) -> Result<()> {
    use tokio::io::AsyncReadExt;
    let stderr = child
        .stderr
        .as_mut()
        .ok_or_else(|| Error::bad("测试进程没有就绪管道"))?;
    let ready = tokio::time::timeout(Duration::from_secs(5), stderr.read_u8())
        .await
        .map_err(|_| Error::bad("测试进程未能及时启动"))?
        .map_err(|_| Error::bad("测试进程启动失败"))?;
    ensure(ready == b'R', "测试进程就绪信号异常")
}

pub async fn invoke(module: &[u8], limits: &Limits, request: Option<Value>) -> Result<Reply> {
    let queue_limit = if cfg!(test) {
        Duration::from_secs(10)
    } else {
        Duration::from_millis(500)
    };
    let _permit = tokio::time::timeout(queue_limit, SLOTS.acquire())
        .await
        .map_err(|_| Error::bad("执行器忙，请稍后重试"))?
        .map_err(|_| Error::bad("执行器已停止"))?;
    ensure(module.len() <= MAX_WASM, "Wasm 过大")?;
    if let Some(ref body) = request {
        ensure(
            serde_json::to_vec(body)?.len() <= MAX_IO,
            "插件输入超过 64 KiB",
        )?;
    }
    let data = serde_json::to_vec(&Input {
        module: STANDARD.encode(module),
        limits: limits.clone(),
        request,
    })?;
    ensure(data.len() <= CAP, "插件执行请求过大")?;
    let mut command =
        Command::new(std::env::current_exe().map_err(|_| Error::bad("无法定位插件执行器"))?);
    command
        .env_clear()
        .kill_on_drop(true)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    #[cfg(windows)]
    command.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    #[cfg(test)]
    command
        .stderr(Stdio::piped())
        .args(["--exact", "plugins::sandbox::test_worker", "--nocapture"])
        .env("QS_PRIVATE_TEST_WORKER", "1");
    #[cfg(not(test))]
    command.arg("--plugin-worker");
    let launch = std::time::Instant::now();
    let mut child = command
        .spawn()
        .map_err(|_| Error::bad("无法启动独立插件进程"))?;
    #[cfg(test)]
    wait_for_test_worker(&mut child).await?;
    let startup = launch.elapsed();
    let started = std::time::Instant::now();
    let mut stdin = child
        .stdin
        .take()
        .ok_or_else(|| Error::bad("执行器不可用"))?;
    let result = tokio::time::timeout(Duration::from_millis(limits.timeout_ms), async move {
        stdin.write_all(&data).await?;
        drop(stdin);
        child.wait_with_output().await
    })
    .await
    .map_err(|_| {
        eprintln!(
            "插件执行超时，启动 {} ms，运行 {} ms，配额 {} ms",
            startup.as_millis(),
            started.elapsed().as_millis(),
            limits.timeout_ms
        );
        Error::bad("插件执行超时，已终止进程")
    })?
    .map_err(|_| Error::bad("插件执行器意外退出"))?;
    ensure(
        result.status.success() && result.stdout.len() <= MAX_IO + 4096,
        "插件进程异常或输出超限",
    )?;
    let stdout = String::from_utf8(result.stdout).map_err(|_| Error::bad("无效执行结果"))?;
    let message = stdout
        .lines()
        .find_map(|line| line.strip_prefix("QS-WORKER "))
        .ok_or_else(|| Error::bad("执行器没有响应"))?;
    match message {
        "fuel" => Err(Error::bad("Wasm 执行量超限")),
        "memory" => Err(Error::bad("Wasm 内存超限或缺少 memory")),
        "invalid" => Err(Error::bad("Wasm 模块、入口或响应不合法，或运行中断")),
        _ => {
            let mut result: Reply = serde_json::from_str(message)?;
            result.startup_ms = startup.as_millis() as u64;
            result.execution_ms = started.elapsed().as_millis() as u64;
            Ok(result)
        }
    }
}
