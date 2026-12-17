// Public gallery ledger (v46). Reuses the shared image folder from share.mjs.
//   POST /api/works   body JSON { name, author, image } -> { id, url }
//   GET  /api/works   -> [ { id, name, author, image, createdAt } ]
// The public gallery shows pictures only; no editable pot geometry is stored here.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const ALPHA = 'abcdefghijklmnopqrstuvwxyz234567';
const MAX_ITEMS = 100;        // keep the newest 100 public works in the ledger
const MAX_NAME = 24;
const MAX_AUTHOR = 24;
const MAX_BODY = 64 * 1024;

const newId = () => Array.from(crypto.randomBytes(8), (b) => ALPHA[b % 32]).join('');

export function createWorksHandler({ dir = path.resolve('server/shared'), base = process.env.PUBLIC_BASE || '' } = {}) {
  fs.mkdirSync(dir, { recursive: true });
  const ledger = path.join(dir, 'works.json');
  const hits = new Map(); // ip -> upload timestamps (simple rate limit)

  const read = () => { try { return JSON.parse(fs.readFileSync(ledger, 'utf8')) || []; } catch { return []; } };
  const write = (arr) => { fs.writeFileSync(ledger, JSON.stringify(arr.slice(0, MAX_ITEMS))); };
  const json = (res, code, obj) => { res.statusCode = code; res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(obj)); };

  // Only accept an image that points to a real shared photo stored in this dir.
  const ownedImage = (url) => {
    if (typeof url !== 'string' || !/^https?:\/\//.test(url)) return null;
    const id = url.split('/').pop().split('?')[0].replace(/\.(jpg|png)$/, '');
    if (!/^[a-z2-7]{10}$/.test(id)) return null;
    const found = ['jpg', 'png'].map((e) => path.join(dir, `${id}.${e}`)).find((p) => fs.existsSync(p));
    return found ? url : null;
  };

  return function worksHandler(req, res, next) {
    const url = new URL(req.url, 'http://x');

    if (req.method === 'POST' && url.pathname === '/api/works') {
      const ip = req.socket.remoteAddress || '?', now = Date.now();
      const list = (hits.get(ip) || []).filter((t) => now - t < 600000);
      if (list.length >= 20) return json(res, 429, { error: 'rate' });
      list.push(now); hits.set(ip, list);

      const parts = []; let size = 0, dead = false;
      req.on('data', (c) => {
        size += c.length;
        if (size > MAX_BODY) { dead = true; json(res, 413, { error: 'too-large' }); req.destroy(); return; }
        parts.push(c);
      });
      req.on('end', () => {
        if (dead) return;
        let body;
        try { body = JSON.parse(Buffer.concat(parts).toString('utf8')); } catch { return json(res, 400, { error: 'bad-json' }); }
        const image = ownedImage(body && body.image);
        if (!image) return json(res, 400, { error: 'bad-image' });
        const name = String((body && body.name) || '').trim().slice(0, MAX_NAME) || 'Untitled';
        const author = String((body && body.author) || '').trim().slice(0, MAX_AUTHOR);
        const arr = read();
        const id = newId();
        arr.unshift({ id, name, author, image, createdAt: Date.now() });
        write(arr);
        json(res, 200, { id, url: image });
      });
      req.on('error', () => {});
      return;
    }

    if (req.method === 'GET' && url.pathname === '/api/works') {
      const arr = read().map((w) => ({ id: w.id, name: w.name, author: w.author, image: w.image, createdAt: w.createdAt }));
      return json(res, 200, arr);
    }

    // Unpublish: remove a public work from the ledger by its ledger id.
    if (req.method === 'DELETE' && /^\/api\/works\/[a-z2-7]{6,12}$/.test(url.pathname)) {
      const id = url.pathname.split('/').pop();
      const arr = read();
      const idx = arr.findIndex((x) => x.id === id);
      if (idx < 0) return json(res, 404, { error: 'not-found' });
      arr.splice(idx, 1); write(arr);
      return json(res, 200, { ok: true });
    }

    next();
  };
}
