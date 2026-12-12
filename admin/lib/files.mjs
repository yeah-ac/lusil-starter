import { rmSync, existsSync, readFileSync, renameSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export function readJson(filePath, fallback) {
  if (!existsSync(filePath)) return fallback;
  const text = readFileSync(filePath, 'utf-8').trim();
  return text ? JSON.parse(text) : fallback;
}

/** Same formatting as the build scripts (2-space, no trailing newline), written atomically. */
export function writeJsonAtomic(filePath, value, { pretty = true } = {}) {
  mkdirSync(dirname(filePath), { recursive: true });
  const tmp = `${filePath}.tmp-${process.pid}`;
  try {
    writeFileSync(tmp, pretty ? JSON.stringify(value, null, 2) : JSON.stringify(value));
    renameSync(tmp, filePath);
  } finally {
    rmSync(tmp, { force: true });
  }
}

export function deepEqual(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

export const IMAGE_EXTENSIONS = ['.jpg', '.jpeg', '.png'];
export const IMPORT_EXTENSIONS = [...IMAGE_EXTENSIONS, '.heic', '.heif'];
export const SEGMENT_PATTERN = /^[a-zA-Z0-9_-]+$/;

export function stripExtension(name) {
  return name.replace(/\.(jpg|jpeg|png)$/i, '');
}

export function debounce(fn, wait) {
  let timer = null;
  const debounced = (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      fn(...args);
    }, wait);
  };
  debounced.flush = (...args) => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
      fn(...args);
    }
  };
  return debounced;
}
