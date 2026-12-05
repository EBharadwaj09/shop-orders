// Shop Order Manager: each shop owner logs in and tracks their own orders.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const openDb = require('./db');
const { hashPassword, checkPassword } = require('./auth');

const STATUSES = ['pending', 'paid', 'delivered'];
const WEEK = 7 * 24 * 60 * 60 * 1000;

function createApp(dbFile = path.join(__dirname, 'shop.db')) {
  const db = openDb(dbFile);

  const send = (res, status, body, headers = {}) => {
    res.writeHead(status, { 'Content-Type': 'application/json', ...headers });
    res.end(JSON.stringify(body));
  };

  async function readBody(req) {
    // Requiring JSON blocks plain cross-site form posts.
    if (!req.headers['content-type']?.startsWith('application/json')) throw new Error('JSON only');
    let text = '';
    for await (const chunk of req) {
      text += chunk;
      if (text.length > 10000) throw new Error('Body too large');
    }
    return JSON.parse(text) ?? {};
  }

  const isText = (v) => typeof v === 'string' && v.trim().length > 0 && v.length <= 100;
  const readToken = (req) => req.headers.cookie?.match(/(?:^|; )session=([a-f0-9]+)/)?.[1] ?? '';
  const cookie = (token, maxAge) => `session=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAge}${process.env.NODE_ENV === 'production' ? '; Secure' : ''}`;

  function startSession(res, status, userId) {
    const token = crypto.randomBytes(32).toString('hex');
    db.prepare('INSERT INTO sessions VALUES (?, ?, ?)').run(token, userId, Date.now() + WEEK);
    send(res, status, { ok: true }, { 'Set-Cookie': cookie(token, WEEK / 1000) });
  }

  return http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://localhost');
      const route = `${req.method} ${url.pathname}`;

      if (route === 'GET /') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        return res.end(fs.readFileSync(path.join(__dirname, 'public', 'index.html')));
      }

      if (route === 'POST /api/register') {
        const { username, password } = await readBody(req);
        if (!isText(username) || typeof password !== 'string' || password.length < 8) {
          return send(res, 400, { error: 'Username and a password of 8+ characters are required' });
        }
        if (db.prepare('SELECT 1 FROM users WHERE username = ?').get(username.trim())) {
          return send(res, 409, { error: 'Username already taken' });
        }
        const salt = crypto.randomBytes(16).toString('hex');
        const { lastInsertRowid } = db.prepare('INSERT INTO users (username, salt, hash) VALUES (?, ?, ?)')
          .run(username.trim(), salt, hashPassword(password, salt));
        return startSession(res, 201, lastInsertRowid);
      }

      if (route === 'POST /api/login') {
        const { username, password } = await readBody(req);
        const user = db.prepare('SELECT * FROM users WHERE username = ?').get(String(username).trim());
        if (!user || !checkPassword(String(password), user.salt, user.hash)) {
          return send(res, 401, { error: 'Wrong username or password' });
        }
        return startSession(res, 200, user.id);
      }

      // Everything below needs a logged-in user.
      const session = db.prepare('SELECT user_id FROM sessions WHERE token = ? AND expires > ?')
        .get(readToken(req), Date.now());
      if (!session) return send(res, 401, { error: 'Please log in' });
      const userId = session.user_id;

      if (route === 'POST /api/logout') {
        db.prepare('DELETE FROM sessions WHERE token = ?').run(readToken(req));
        return send(res, 200, { ok: true }, { 'Set-Cookie': cookie('', 0) });
      }

      if (route === 'GET /api/orders') {
        const search = `%${url.searchParams.get('search') ?? ''}%`;
        const orders = db.prepare(
          'SELECT id, customer, item, amount, status FROM orders WHERE user_id = ? AND (customer LIKE ? OR item LIKE ?) ORDER BY id DESC'
        ).all(userId, search, search);
        const summary = db.prepare(
          "SELECT COUNT(*) AS count, COALESCE(SUM(amount), 0) AS total, COALESCE(SUM(CASE WHEN status = 'pending' THEN amount END), 0) AS pending FROM orders WHERE user_id = ?"
        ).get(userId);
        return send(res, 200, { orders, summary });
      }

      if (route === 'POST /api/orders') {
        const { customer, item, amount } = await readBody(req);
        if (!isText(customer) || !isText(item) || !Number.isFinite(amount) || amount <= 0) {
          return send(res, 400, { error: 'Customer, item and a positive amount are required' });
        }
        const { lastInsertRowid } = db.prepare('INSERT INTO orders (user_id, customer, item, amount) VALUES (?, ?, ?, ?)')
          .run(userId, customer.trim(), item.trim(), amount);
        return send(res, 201, { id: Number(lastInsertRowid) });
      }

      const id = url.pathname.match(/^\/api\/orders\/(\d+)$/)?.[1];
      if (id && req.method === 'PATCH') {
        const { status } = await readBody(req);
        if (!STATUSES.includes(status)) return send(res, 400, { error: 'Invalid status' });
        // "AND user_id = ?" stops one user from editing another user's order.
        const { changes } = db.prepare('UPDATE orders SET status = ? WHERE id = ? AND user_id = ?').run(status, id, userId);
        return changes ? send(res, 200, { ok: true }) : send(res, 404, { error: 'Order not found' });
      }
      if (id && req.method === 'DELETE') {
        const { changes } = db.prepare('DELETE FROM orders WHERE id = ? AND user_id = ?').run(id, userId);
        return changes ? send(res, 200, { ok: true }) : send(res, 404, { error: 'Order not found' });
      }

      send(res, 404, { error: 'Not found' });
    } catch {
      send(res, 400, { error: 'Bad request' });
    }
  }).on('close', () => db.close());
}

if (require.main === module) {
  // Hosting services set PORT; on your own PC the app stays private on port 3002.
  const port = process.env.PORT || 3002;
  createApp().listen(port, process.env.PORT ? '0.0.0.0' : '127.0.0.1', () => console.log('Running on port ' + port));
}
module.exports = createApp;
