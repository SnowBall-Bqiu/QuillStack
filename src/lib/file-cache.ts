import { readFile, stat } from 'node:fs/promises';
import type { BigIntStats } from 'node:fs';

export function fileStamp(info: BigIntStats) {
  return [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join(':');
}

// Keep at most 32 MiB of source text and cap the number of tiny files as well.
const maxBytes = 32 * 1024 * 1024;
const bodies = new Map<string, { stamp: string; text: Promise<string>; bytes: number }>();
let used = 0;

function forget(file: string) {
  used -= bodies.get(file)?.bytes ?? 0;
  bodies.delete(file);
}

export async function readSource(file: string) {
  const info = await stat(file, { bigint: true });
  if (!info.isFile()) throw new Error('文章 contentPath 必须指向普通文件');
  const stamp = fileStamp(info);
  const hit = bodies.get(file);
  if (hit?.stamp === stamp) {
    bodies.delete(file);
    bodies.set(file, hit);
    return hit.text;
  }
  forget(file);
  const bytes = Number(info.size) * 2;
  if (bytes > maxBytes) return readFile(file, 'utf8');
  while (bodies.size >= 4096 || used + bytes > maxBytes) forget(bodies.keys().next().value!);
  const text = readFile(file, 'utf8');
  bodies.set(file, { stamp, text, bytes });
  used += bytes;
  try {
    return await text;
  } catch (error) {
    if (bodies.get(file)?.text === text) forget(file);
    throw error;
  }
}

// Preserve source order. Let in-flight writes finish before a caller retries.
export async function mapBounded<T, R>(items: readonly T[], limit: number, work: (value: T, index: number) => Promise<R>) {
  if (!Number.isSafeInteger(limit) || limit < 1) throw new RangeError('Invalid concurrency');
  const result = new Array<R>(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const i = next++;
      try {
        result[i] = await work(items[i], i);
      } catch (error) {
        next = items.length;
        throw error;
      }
    }
  }
  const tasks = await Promise.allSettled(Array.from({length: Math.min(limit, items.length)}, worker));
  for (const task of tasks) if (task.status === 'rejected') throw task.reason;
  return result;
}
