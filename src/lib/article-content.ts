import path from 'node:path';

function isAbsoluteOnAnyPlatform(value: string): boolean {
  return (
    path.isAbsolute(value) ||
    path.win32.isAbsolute(value) ||
    path.posix.isAbsolute(value)
  );
}

function isPathInside(parentPath: string, childPath: string): boolean {
  const relativePath = path.relative(parentPath, childPath);
  return (
    relativePath === '' ||
    (!relativePath.startsWith(`..${path.sep}`) &&
      relativePath !== '..' &&
      !path.isAbsolute(relativePath))
  );
}

export function resolveArticleContentPath(
  configuredPath: string,
  projectRoot = process.cwd()
): string {
  const value = configuredPath.trim();

  if (!value) {
    throw new Error('文章 contentPath 不能为空');
  }

  if (isAbsoluteOnAnyPlatform(value)) {
    throw new Error(`文章 contentPath 必须位于项目 content 目录内：${configuredPath}`);
  }

  const portableValue = value.replace(/\\/g, '/');
  const pathSegments = portableValue.split('/');

  if (
    portableValue.includes('\0') ||
    pathSegments.some((segment) => segment === '.' || segment === '..')
  ) {
    throw new Error(`文章 contentPath 包含不允许的路径段：${configuredPath}`);
  }

  for (const segment of pathSegments) {
    if (
      !segment ||
      /[<>:"|?*]/.test(segment) ||
      /[. ]$/.test(segment) ||
      /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(segment)
    ) {
      throw new Error(`文章 contentPath 包含不可移植的文件名：${configuredPath}`);
    }
  }

  const portablePath = path.posix.normalize(portableValue);
  // The about page reads this file independently of article visibility.
  // A legacy "about.md" still resolves under content/posts and is safe to use.
  if (portablePath.toLowerCase() === 'content/about.md') {
    throw new Error('文章 contentPath 不能使用关于页专属文件 content/about.md');
  }
  const extension = path.posix.extname(portablePath).toLowerCase();

  if (extension !== '.md' && extension !== '.markdown') {
    throw new Error(`文章 contentPath 必须指向 .md 或 .markdown 文件：${configuredPath}`);
  }

  const contentRoot = path.resolve(projectRoot, 'content');
  const startsAtContentRoot =
    portablePath === 'content' || portablePath.startsWith('content/');
  const nativePath = portablePath.split('/').join(path.sep);
  const resolvedPath = startsAtContentRoot
    ? path.resolve(projectRoot, nativePath)
    : path.resolve(contentRoot, 'posts', nativePath);

  if (!isPathInside(contentRoot, resolvedPath)) {
    throw new Error(`文章 contentPath 不能超出项目 content 目录：${configuredPath}`);
  }

  return resolvedPath;
}
