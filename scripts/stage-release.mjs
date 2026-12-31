import { randomUUID } from 'node:crypto';
import { lstat, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, rmdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

export async function directoryExists(dir) {
  const info = await lstat(dir).catch((error) => {
    if (error.code === 'ENOENT') return;
    throw error;
  });
  if (!info) return false;
  if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('构建目录不能使用文件或链接，请检查 ' + dir);
  return true;
}

// A unique owner directory keeps a process reclaiming a stale lock from
// removing a replacement lock held by a different builder.
async function lockBuild(work, name) {
  const lock = path.join(work, name + '-build.lock');
  const owner = path.join(lock, process.pid + '-' + randomUUID());
  try {
    await mkdir(lock);
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    await directoryExists(lock);
    const entries = await readdir(lock);
    const match = entries.length === 1 && /^([1-9]\d*)-[0-9a-f-]{36}$/.exec(entries[0]);
    let dead = false;
    if (match) {
      try { process.kill(Number(match[1]), 0); }
      catch (cause) { dead = cause.code === 'ESRCH'; }
    }
    if (!dead) throw new Error(name + ' 构建已锁定，请确认没有其他构建后检查 ' + lock);
    await rmdir(path.join(lock, entries[0]));
    await rmdir(lock);
    await mkdir(lock);
  }
  try {
    await mkdir(owner);
  } catch (error) {
    await rmdir(lock);
    throw error;
  }
  return async () => {
    await rmdir(owner);
    await rmdir(lock);
  };
}

async function checkPrevious(backup, inspect) {
  if (!(await directoryExists(backup))) return false;
  const entries = await readdir(backup);
  const snapshot = await inspect(backup);
  if (entries.length !== 2 || !entries.includes('checksum') || !snapshot ||
      !(await lstat(path.join(backup, 'checksum'))).isFile() ||
      snapshot.digest !== await readFile(path.join(backup, 'checksum'), 'utf8')) {
    throw new Error('上一版备份已被修改，请先另存并移开 ' + backup);
  }
  return true;
}

// Build outside the web root. Inspect the live tree again just before the
// two renames, keep one verified backup and never remove a failed restore.
export async function stageRelease(project, options) {
  const { name, output, prefix, inspect, prepare, signal } = options;
  const root = await realpath(project);
  const parent = path.join(root, options.parent ?? '');
  const work = path.join(root, '_qs');
  for (const dir of [work, parent]) {
    if (!await directoryExists(dir)) await mkdir(dir, { recursive: true });
  }
  const unlock = await lockBuild(work, name);
  let stage;
  let keep = false;
  try {
    const live = path.join(parent, output);
    const backup = path.join(work, name + '-previous');
    const old = await inspect(parent);
    stage = await mkdtemp(path.join(work, prefix));
    const candidate = path.join(stage, output);
    await prepare({ root, stage, candidate, old });
    if (await realpath(stage) !== stage) throw new Error('临时目录已改变，已保留现有 ' + output);
    const rotate = old && await checkPrevious(backup, options.inspectBackup ?? inspect);
    if (old?.digest !== (await inspect(parent))?.digest)
      throw new Error('构建期间 ' + output + ' 已变更，请检查后重试');
    signal?.throwIfAborted();
    const previous = path.join(stage, 'previous');
    const restore = path.join(previous, output);
    if (old) {
      await mkdir(previous);
      await writeFile(path.join(previous, 'checksum'), old.digest, { flag: 'wx' });
      // A short download can still be finishing on Windows. Retry only the
      // initial move, while the old tree is live and can be checked again.
      for (let attempt = 0; ; attempt++) {
        try {
          await rename(live, restore);
          keep = true;
          break;
        } catch (error) {
          if (!['EPERM', 'EBUSY', 'EACCES'].includes(error.code) || attempt >= 4) throw error;
          await delay(80 * 2 ** attempt);
          if ((await inspect(parent))?.digest !== old.digest)
            throw new Error('等待切换期间 ' + output + ' 已变更，请检查后重试');
          signal?.throwIfAborted();
        }
      }
    }
    try {
      await rename(candidate, live);
    } catch (error) {
      if (old) {
        try {
          await rename(restore, live);
          keep = false;
        } catch (cause) {
          throw Object.assign(new Error('切换失败，请从 ' + restore + ' 恢复上一版', { cause }), { recoveryDirectory: restore });
        }
      }
      throw error;
    }
    if (old) {
      try {
        if (rotate) await rename(backup, path.join(stage, 'retired'));
        await rename(previous, backup);
        keep = false;
      } catch {
        console.warn('站点已生成，上一版未能归档，请另存 ' + restore);
      }
    }
  } finally {
    try {
      if (stage && !keep && (await realpath(stage)) === stage) {
        await rm(stage, { recursive: true, force: true, maxRetries: 3 })
          .catch(() => console.warn('构建临时目录未清理，请检查 ' + stage));
      }
    } finally {
      await unlock();
    }
  }
}
