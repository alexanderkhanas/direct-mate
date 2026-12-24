import { join, resolve, sep } from 'path';

/**
 * Image types people may upload, each with the extension the file is saved under. The extension comes from the type,
 * never from the file's own name: `/uploads` is served on the admin's origin, so a saved `.html` would run there as a
 * page.
 */
export const IMAGE_EXTENSIONS: Record<string, string> = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/jpg': '.jpg',
  'image/webp': '.webp',
};

/** Headers on every `/uploads` file (`main.ts`): served as the type its extension says, and never run as a page. */
export function setUploadHeaders(res: { setHeader(name: string, value: string): unknown }): void {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Security-Policy', 'sandbox');
}

/**
 * Files the API serves at `/uploads/…` (`main.ts`). In production this
 * folder is a named Docker volume, so it survives deploys.
 */
export function uploadsRoot(): string {
  return resolve(process.cwd(), 'uploads');
}

/** The file behind an `/uploads/…` URL, or null for any other URL or a path that escapes the folder. */
export function uploadPath(url: string): string | null {
  if (!url.startsWith('/uploads/')) return null;
  const file = resolve(join(process.cwd(), url));
  return file.startsWith(uploadsRoot() + sep) ? file : null;
}
