import fs from 'node:fs';
import path from 'node:path';
import type { Hono } from 'hono';

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

function resolvePublicDir(): string {
  const fromModule = path.resolve(import.meta.dirname, '../../public');
  if (fs.existsSync(fromModule)) {
    return fromModule;
  }
  return path.resolve(process.cwd(), 'public');
}

export function registerPwaRoutes(app: Hono): void {
  const publicDir = resolvePublicDir();

  const servePublicFile = (
    relativePath: string,
    cacheControl = 'public, max-age=3600'
  ) => {
    const safePath = path.resolve(publicDir, relativePath);
    if (!safePath.startsWith(publicDir + path.sep) && safePath !== publicDir) {
      return null;
    }
    if (!fs.existsSync(safePath) || !fs.statSync(safePath).isFile()) {
      return null;
    }
    const ext = path.extname(safePath).toLowerCase();
    const contentType = MIME_TYPES[ext] ?? 'application/octet-stream';
    const body = fs.readFileSync(safePath);

    return new Response(body, {
      status: 200,
      headers: {
        'Content-Type': contentType,
        'Cache-Control': cacheControl,
      },
    });
  };

  app.get('/', () => {
    return (
      servePublicFile('index.html', 'no-cache') ??
      new Response('Jarvis PWA not found', { status: 404 })
    );
  });

  app.get('/styles.css', () => {
    return (
      servePublicFile('styles.css', 'no-cache') ??
      new Response('Not found', { status: 404 })
    );
  });

  app.get('/app.js', () => {
    return (
      servePublicFile('app.js', 'no-cache') ??
      new Response('Not found', { status: 404 })
    );
  });

  app.get('/manifest.webmanifest', () => {
    return (
      servePublicFile('manifest.webmanifest', 'no-cache') ??
      new Response('Not found', { status: 404 })
    );
  });

  app.get('/sw.js', () => {
    const res = servePublicFile('sw.js', 'no-cache');
    if (!res) return new Response('Not found', { status: 404 });
    res.headers.set('Service-Worker-Allowed', '/');
    return res;
  });

  app.get('/icons/:filename', (c) => {
    const filename = c.req.param('filename');
    if (!/^[a-zA-Z0-9._-]+$/.test(filename)) {
      return c.text('Invalid icon filename', 400);
    }
    return (
      servePublicFile(`icons/${filename}`, 'public, max-age=86400') ??
      c.text('Not found', 404)
    );
  });
}
