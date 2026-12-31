export type S3Fields = {
  endpoint: string;
  cdnUrl: string;
  bucket: string;
  region: string;
  prefix: string;
  pathStyle: boolean;
  accessKeyId: string;
};
export type Profile = Omit<S3Fields, 'cdnUrl'> & { id: string; hasSecret: boolean; cdnUrl?: string };
export type StorageSettings = {
  mode: 'local' | 's3';
  directory: string;
  revision: string;
  profileId: string | null;
  profiles: Profile[];
  remoteCount: number;
  remoteBytes: number;
  migration: { running: boolean; total: number; completed: number; failed: number; error: string | null };
};

export function fileSize(bytes: number) {
  if (bytes < 1_000) return bytes + ' B';
  if (bytes < 1_000_000) return Number((bytes / 1_000).toFixed(1)) + ' KB';
  if (bytes < 1_000_000_000) return Number((bytes / 1_000_000).toFixed(1)) + ' MB';
  return Number((bytes / 1_000_000_000).toFixed(1)) + ' GB';
}

export function profileFields(profile?: Profile): S3Fields {
  return {
    endpoint: profile?.endpoint ?? '',
    cdnUrl: profile?.cdnUrl ?? '',
    bucket: profile?.bucket ?? '',
    region: profile?.region ?? 'us-east-1',
    prefix: profile?.prefix ?? '',
    pathStyle: profile?.pathStyle ?? true,
    accessKeyId: profile?.accessKeyId ?? '',
  };
}

export function validCdnUrl(value: string) {
  if (!value) return true;
  if (!/^https?:\/\/[^/]/i.test(value) || /[\\?#\x00-\x1f\x7f]/.test(value)
    || new TextEncoder().encode(value).length > 2048) return false;
  try {
    const url = new URL(value);
    return !url.username && !url.password;
  } catch {
    return false;
  }
}

export function canReuseKey(fields: S3Fields, profile?: Profile) {
  return !!profile?.hasSecret && fields.endpoint === profile.endpoint && fields.bucket === profile.bucket
    && fields.pathStyle === profile.pathStyle && fields.prefix === profile.prefix && fields.accessKeyId === profile.accessKeyId;
}

export function storageTarget(mode: StorageSettings['mode'], fields: S3Fields, secret: string, migrate: boolean) {
  if (mode === 'local') return migrate ? { migrate: true } : {};
  return { s3: { ...fields, ...(secret ? { secretAccessKey: secret } : {}) } };
}
