import http from 'http';
import fs from 'fs';
import path from 'path';
import dns from 'dns';
import { pathToFileURL } from 'url';

// Use public DNS for local Windows SRV lookups so ISP DNS never refuses mongodb+srv://
dns.setServers(['8.8.8.8', '1.1.1.1']);

// Load .env.local for local dev (ALWAYS isolated to bookly_dev_db!)
const envPath = path.resolve(process.cwd(), '.env.local');
if (fs.existsSync(envPath)) {
  const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    const val = trimmed.slice(eq + 1).trim().replace(/^["']|["']$/g, '');
    if (key && !process.env[key]) {
      process.env[key] = val;
    }
  }
}

if (process.env.MONGODB_DB !== 'bookly_dev_db') {
  console.error(
    `SAFETY ABORT: Local dev API server requires MONGODB_DB=bookly_dev_db (got "${process.env.MONGODB_DB}").`
  );
  process.exit(1);
}

const PORT = Number(process.env.DEV_API_PORT || 3001);
const API_DIR = path.resolve(process.cwd(), 'api');

function enhanceRes(res) {
  res.status = (code) => {
    res.statusCode = code;
    return res;
  };
  res.json = (obj) => {
    if (!res.getHeader('Content-Type')) {
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
    }
    res.end(JSON.stringify(obj));
    return res;
  };
  return res;
}

const server = http.createServer(async (req, res) => {
  enhanceRes(res);
  const urlObj = new URL(req.url, `http://localhost:${PORT}`);
  const pathname = urlObj.pathname;

  if (!pathname.startsWith('/api/')) {
    return res.status(404).json({ ok: false, error: 'Not found' });
  }

  const routeName = pathname.replace(/^\/api\//, '').replace(/\/$/, '');
  const handlerFile = path.join(API_DIR, `${routeName}.js`);

  if (!fs.existsSync(handlerFile) || routeName.startsWith('_')) {
    return res.status(404).json({ ok: false, error: `API route /api/${routeName} not found` });
  }

  // Read request body
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const rawBody = Buffer.concat(chunks).toString('utf8');
  req.body = rawBody;
  req.query = Object.fromEntries(urlObj.searchParams.entries());

  try {
    const mod = await import(`${pathToFileURL(handlerFile).href}?t=${Date.now()}`);
    await mod.default(req, res);
  } catch (err) {
    console.error(`[DEV API ERROR] ${req.method} ${pathname}:`, err);
    if (!res.writableEnded) {
      res.status(500).json({ ok: false, error: err.message || 'Internal server error' });
    }
  }
});

server.listen(PORT, () => {
  console.log(`Bookly Local Dev API Server running on http://localhost:${PORT} (DB: ${process.env.MONGODB_DB})`);
});
