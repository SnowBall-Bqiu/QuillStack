import { promises as fs } from 'node:fs';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { parse } from 'yaml';
import { z } from 'zod';
import {
  friendLinkSettingsSchema,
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

export function readConfigSync<T>(fileName: string, schema: z.ZodType<T, z.ZodTypeDef, unknown>): T {
  let source: string;

  try {
    source = readFileSync(contentPath(fileName), 'utf-8');
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`无法读取 ${displayPath(fileName)}：${message}`);
  }

  return parseConfigSource(fileName, source, schema);
}

export async function readConfig<T>(fileName: string, schema: z.ZodType<T, z.ZodTypeDef, unknown>): Promise<T> {
  let source: string;

  try {
    source = await fs.readFile(contentPath(fileName), 'utf-8');
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`无法读取 ${displayPath(fileName)}：${message}`);
  }

  return parseConfigSource(fileName, source, schema);
}

export function loadSiteSettingsSync(): SiteSettings {
  return readConfigSync('settings.yaml', siteSettingsSchema);
}

export function loadSiteDocumentSync(): SiteDocument {
  return readConfigSync('sitedoc.yaml', siteDocSchema);
}

export async function loadSiteSettings(): Promise<SiteSettings> {
  return readConfig('settings.yaml', siteSettingsSchema);
}

export async function loadSiteDocument(): Promise<SiteDocument> {
  return readConfig('sitedoc.yaml', siteDocSchema);
}

export async function loadFriendLinks(): Promise<FriendLinkSettings> {
  return readConfig('friends.yaml', friendLinkSettingsSchema);
}
