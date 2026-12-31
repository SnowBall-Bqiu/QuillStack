import { promises as fs } from 'node:fs';
import { fileStamp } from './file-cache';
import { readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { parse } from 'yaml';
import { z } from 'zod';
import {
  friendLinkSettingsSchema,
  readerSettingsSchema,
  readerFriendsSchema,
  siteDocSchema,
  siteSettingsSchema,
  type FriendLinkSettings,
  type SiteDocument,
  type SiteSettings,
} from './types';

const contentPath = (fileName: string) => path.join(process.cwd(), 'content', fileName);

function displayPath(fileName: string): string {
  return `content/${fileName}`;
}

function formatValidationIssues(error: z.ZodError): string {
  return error.issues
    .map((issue) => {
      const field = issue.path.length > 0 ? issue.path.join('.') : '(root)';
      return `${field}: ${issue.message}`;
    })
    .join('\n');
}

export function parseConfigSource<T>(
  fileName: string,
  source: string,
  schema: z.ZodType<T, z.ZodTypeDef, unknown>
): T {
  let value: unknown;

  try {
    value = parse(source);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`无法解析 ${displayPath(fileName)}：${message}`);
  }

  const result = schema.safeParse(value);
  if (!result.success) {
    throw new Error(`配置校验失败 ${displayPath(fileName)}：\n${formatValidationIssues(result.error)}`);
  }

  return result.data;
}

type ConfigEntry = {stamp: string; schema: unknown; data: unknown};
const cached = new Map<string, ConfigEntry>();
function remember<T>(key: string, stamp: string, schema: unknown, data: T) {
  if (cached.size >= 12) cached.delete(cached.keys().next().value!);
  cached.set(key, {stamp, schema, data});
  return structuredClone(data);
}

export function readConfigSync<T>(fileName: string, schema: z.ZodType<T, z.ZodTypeDef, unknown>): T {
  const key = contentPath(fileName);
  let source: string, stamp: string;
  try {
    stamp = fileStamp(statSync(key, {bigint:true}));
    const hit = cached.get(key);
    if (hit?.stamp === stamp && hit.schema === schema) return structuredClone(hit.data as T);
    source = readFileSync(key, 'utf8');
  } catch (error) {
    throw new Error(`无法读取 ${displayPath(fileName)}：${error instanceof Error ? error.message : String(error)}`);
  }
  return remember(key, stamp, schema, parseConfigSource(fileName, source, schema));
}

const pending = new Map<string, {stamp: string; schema: unknown; promise: Promise<unknown>}>();
export async function readConfig<T>(fileName: string, schema: z.ZodType<T, z.ZodTypeDef, unknown>): Promise<T> {
  const key = contentPath(fileName);
  const stamp = fileStamp(await fs.stat(key,{bigint:true}).catch(error => {
    throw new Error(`无法读取 ${displayPath(fileName)}：${error.message}`);
  }));
  const hit = cached.get(key);
  if (hit?.stamp === stamp && hit.schema === schema) return structuredClone(hit.data as T);
  const reading = pending.get(key);
  if (reading?.stamp === stamp && reading.schema === schema) return structuredClone(await reading.promise as T);
  const promise = fs.readFile(key,'utf8').catch(error => {
    throw new Error(`无法读取 ${displayPath(fileName)}：${error.message}`);
  }).then(source => parseConfigSource(fileName, source, schema));
  pending.set(key, {stamp, schema, promise});
  try {
    const result = await promise;
    return pending.get(key)?.promise === promise ? remember(key, stamp, schema, result) : structuredClone(result);
  } finally {
    if (pending.get(key)?.promise === promise) pending.delete(key);
  }
}

export function loadSiteSettingsSync(): SiteSettings {
  return readerSettingsSchema.parse(readConfigSync('settings.yaml', siteSettingsSchema));
}

export function loadSiteDocumentSync(): SiteDocument {
  return readConfigSync('sitedoc.yaml', siteDocSchema);
}

export async function loadSiteSettings(): Promise<SiteSettings> {
  return readerSettingsSchema.parse(await readConfig('settings.yaml', siteSettingsSchema));
}

export async function loadSiteDocument(): Promise<SiteDocument> {
  return readConfig('sitedoc.yaml', siteDocSchema);
}

export async function loadFriendLinks(): Promise<FriendLinkSettings> {
  return readerFriendsSchema.parse(await readConfig('friends.yaml', friendLinkSettingsSchema));
}
