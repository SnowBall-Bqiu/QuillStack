import { createReadStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';

export const playerTypes = Object.freeze({
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  flac: 'audio/flac',
  ogg: 'audio/ogg',
  aac: 'audio/aac',
  m4a: 'audio/mp4',
  opus: 'audio/ogg',
  oga: 'audio/ogg',
  avi: 'video/x-msvideo',
  mkv: 'video/x-matroska',
  mp4: 'video/mp4',
  webm: 'video/webm',
  mov: 'video/quicktime',
  m4v: 'video/mp4',
  ogv: 'video/ogg',
});

export function playbackRange(value, size) {
  if (!value) return;
  const match = /^bytes=(\d*)-(\d*)$/i.exec(value.trim());
  if (!match || (!match[1] && !match[2])) return null;
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  const end = match[1] && match[2] ? Math.min(size - 1, Number(match[2])) : size - 1;
  return start < size && start <= end ? { start, end } : null;
}

// Single byte ranges cover browser playback and seeking. Stream the selected
// section instead of buffering a whole video for each seek.
export async function servePlayback(req, res, path, type, size) {
  const range = playbackRange(req.headers.range, size);
  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('Content-Type', type);
  if (range === null) {
    res.writeHead(416, { 'Content-Range': 'bytes */' + size }).end();
    return;
  }
  if (range) res.setHeader('Content-Range', 'bytes ' + range.start + '-' + range.end + '/' + size);
  res.writeHead(range ? 206 : 200, {
    'Content-Length': range ? range.end - range.start + 1 : size,
  });
  if (req.method === 'HEAD' || !size) res.end();
  else await pipeline(createReadStream(path, range), res);
}
