const test = require('node:test');
const assert = require('node:assert');
const createApp = require('../server');

test('login, orders, and users cannot touch each other\'s data', async (t) => {
  const server = createApp(':memory:').listen(0);
  t.after(() => server.close());
  const base = `http://localhost:${server.address().port}`;
  const call = (url, method = 'GET', body, cookie = '') => fetch(base + url, {
    method, headers: { cookie, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body),
  });
  const register = async (username) => {
    const res = await call('/api/register', 'POST', { username, password: 'test-pass-123' });
    assert.equal(res.status, 201);
    return res.headers.get('set-cookie').split(';')[0];
  };

  assert.equal((await call('/')).status, 200);
  assert.equal((await call('/api/orders')).status, 401);
  const owner = await register('owner');
  const other = await register('other');
  assert.equal((await call('/api/register', 'POST', { username: 'owner', password: 'test-pass-123' })).status, 409);
  assert.equal((await call('/api/login', 'POST', { username: 'owner', password: 'wrong-pass' })).status, 401);
  assert.equal((await call('/api/orders', 'POST', { customer: 'A', item: 'Pen', amount: -1 }, owner)).status, 400);

  const { id } = await (await call('/api/orders', 'POST', { customer: 'Asha', item: 'Pen', amount: 50 }, owner)).json();
  assert.equal((await call(`/api/orders/${id}`, 'PATCH', { status: 'paid' }, other)).status, 404);
  assert.equal((await call(`/api/orders/${id}`, 'DELETE', undefined, other)).status, 404);
  assert.equal((await call(`/api/orders/${id}`, 'PATCH', { status: 'paid' }, owner)).status, 200);

  const { orders, summary } = await (await call('/api/orders?search=ash', 'GET', undefined, owner)).json();
  assert.equal(orders[0].status, 'paid');
  assert.deepEqual({ ...summary }, { count: 1, total: 50, pending: 0 });

  await call('/api/logout', 'POST', {}, owner);
  assert.equal((await call('/api/orders', 'GET', undefined, owner)).status, 401);
});
