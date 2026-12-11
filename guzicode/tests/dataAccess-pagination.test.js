const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

function setup(rows, requester = null, missing = false) {
  const responses = [];
  const db = {
    command: { in: values => ({ values }), or: conditions => ({ conditions }) },
    RegExp: ({ regexp, options }) => new RegExp(regexp, options),
    collection(name) {
      let where = {}, fields, offset = 0, size = 100;
      const orders = [];
      const query = {
        where(value) { where = value; return query; },
        field(value) { fields = value; return query; },
        orderBy(key, direction) { orders.push([key, direction]); return query; },
        skip(value) { offset = value; return query; },
        limit(value) { size = value; return query; },
        async get() {
          if (name === 'users') return { data: requester ? [requester] : [] };
          if (missing) throw { errCode: -502005 };
          const matches = (row, condition) => condition && condition.conditions
            ? condition.conditions.some(item => matches(row, item))
            : Object.entries(condition || {}).every(([key, value]) => value instanceof RegExp
              ? value.test(String(row[key] || ''))
              : value && value.values ? value.values.includes(row[key]) : row[key] === value);
          let data = rows.filter(row => matches(row, where));
          data = data.slice().sort((a, b) => {
            for (const [key, direction] of orders) {
              if (a[key] !== b[key]) return (a[key] < b[key] ? -1 : 1) * (direction === 'asc' ? 1 : -1);
            }
            return 0;
          }).slice(offset, offset + size);
          if (fields) data = data.map(row => Object.fromEntries(Object.keys(fields).filter(key => key in row).map(key => [key, row[key]])));
          return { data };
        }
      };
      return query;
    }
  };
  const cloud = { init() {}, database: () => db, getWXContext: () => ({ OPENID: requester ? 'test' : '' }) };
  const server = { exports: {} };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../cloudfunctions/dataAccess/index.js'), 'utf8'), {
    exports: server.exports, require: name => name === 'wx-server-sdk' ? cloud : require(name), Buffer, console
  });
  const client = { exports: {} };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../utils/dataAccessService.js'), 'utf8'), {
    module: client, require: () => ({ getSession: () => null }), console,
    wx: { cloud: { async callFunction({ data }) {
      const result = await server.exports.main(data);
      responses.push(result);
      assert.ok(Buffer.byteLength(JSON.stringify(result)) < 1048576);
      return { result };
    } } }
  });
  return { fetchAll: client.exports.fetchAll, main: server.exports.main, responses };
}

const products = count => Array.from({ length: count }, (_, i) => ({
  _id: String(i).padStart(5, '0'), status: 'up', ip: '测试', updatedAt: '2026-09-23', images: ['图'.repeat(4000)]
}));

test('large UTF-8 dataset spans byte-bounded responses without omissions', async () => {
  const rows = products(251);
  const { fetchAll, responses } = setup(rows);
  const result = await fetchAll('products', { orderByField: 'updatedAt' });
  assert.equal(JSON.stringify(result), JSON.stringify(rows));
  assert.ok(responses.length > 3);
  assert.ok(responses[0].items.length < 100);
});

test('limit applies across pages, with fields and filters retained', async () => {
  const { fetchAll, responses } = setup(products(251));
  const result = await fetchAll('products', { limit: 125, where: { ip: '测试' }, fields: { _id: true } });
  assert.equal(result.length, 125);
  assert.equal(responses.length, 2);
  assert.equal(JSON.stringify(result[0]), '{"_id":"00000"}');
});

test('empty, missing collection and exact page boundary terminate', async () => {
  for (const [rows, missing, count] of [[[], false, 0], [products(100), false, 100], [[], true, 0]]) {
    const { fetchAll } = setup(rows, null, missing);
    const result = await fetchAll('products', { fields: { _id: true } });
    assert.equal(result.length, count);
  }
});

test('public visibility and authenticated access remain enforced on every page', async () => {
  const rows = products(201);
  rows[150].status = 'down';
  assert.equal((await setup(rows).fetchAll('products', { fields: { _id: true } })).length, 200);
  assert.equal((await setup(rows, { role: 'admin' }).fetchAll('products', { fields: { _id: true } })).length, 201);
  await assert.rejects(setup(rows).fetchAll('settlement_records'));
});

test('oversized individual record fails explicitly instead of silently dropping it', async () => {
  const rows = [{ _id: 'big', status: 'up', images: ['大'.repeat(300000)] }];
  await assert.rejects(setup(rows).fetchAll('products'), error => error.code === 'RECORD_TOO_LARGE');
});

test('legacy clients still receive complete small results', async () => {
  const rows = products(3);
  const { main } = setup(rows);
  const result = await main({ action: 'fetchAll', collectionName: 'products' });
  assert.equal(result.items.length, rows.length);
  assert.equal(result.items[0]._id, rows[0]._id);
  assert.equal(result.items[0].images.length, 1);
  assert.equal(result.hasMore, undefined);
});

test('copy picker searches one page at a time and requires product management access', async () => {
  const rows = [
    { _id: '001', id: 'P-1', title: '王杰希吧唧', ip: '全职高手', images: ['cloud://cover-1'], price: 8 },
    { _id: '002', id: 'P-2', title: '王杰希小卡', ip: '全职高手', images: ['cloud://cover-2'], price: 10 },
    { _id: '003', id: 'P-3', title: '张佳乐吧唧', ip: '全职高手', images: ['cloud://cover-3'], price: 9 }
  ];
  const { main } = setup(rows, { role: 'admin' });
  const first = await main({ action: 'fetchCopyProducts', collectionName: 'products', keyword: '王杰希', pageSize: 1 });
  assert.equal(first.ok, true);
  assert.equal(first.items.length, 1);
  assert.equal(first.items[0].images[0], 'cloud://cover-1');
  assert.equal(first.hasMore, true);
  const second = await main({ action: 'fetchCopyProducts', collectionName: 'products', keyword: '王杰希', pageSize: 1, offset: 1 });
  assert.equal(second.items[0].id, 'P-2');
  assert.equal(second.hasMore, false);
  assert.equal((await setup(rows, { role: 'normal_user' }).main({ action: 'fetchCopyProducts', collectionName: 'products' })).code, 'FORBIDDEN');
});

test('legacy consumer product reads omit large private detail fields', async () => {
  const rows = products(120).map(row => ({
    ...row,
    soldBatches: [{ note: '批次'.repeat(3000) }],
    purchaseRecord: { raw: '记录'.repeat(3000) },
    remark: '备注'.repeat(3000)
  }));
  for (const requester of [null, { role: 'normal_user' }]) {
    const { main } = setup(rows, requester);
    const result = await main({ action: 'fetchAll', collectionName: 'products' });
    assert.equal(result.ok, true);
    assert.equal(result.items.length, rows.length);
    assert.equal(result.items[0].soldBatches, undefined);
    assert.equal(result.items[0].purchaseRecord, undefined);
    assert.ok(result.items.every(item => Array.isArray(item.images) && item.images.length <= 1));
    assert.ok(Buffer.byteLength(JSON.stringify(result)) < 1048576);
  }
});

test('legacy cover fields are normalized into the images array', async () => {
  const rows = [{
    _id: 'legacy-cover',
    status: 'up',
    ip: '测试',
    imageUrl: 'cloud://example/products/cover.jpg'
  }];
  const { main } = setup(rows);
  const result = await main({ action: 'fetchAll', collectionName: 'products' });
  assert.equal(result.items[0].images[0], rows[0].imageUrl);
});

test('legacy managed product reads project detail-only payloads before returning', async () => {
  const rows = products(120).map(row => ({
    ...row,
    ownerUserId: 'owner-1',
    soldBatches: [{ quantity: 1, saleAmount: 20 }],
    oversizedPurchasePayload: '购买记录'.repeat(8000)
  }));
  const { main } = setup(rows, { role: 'admin' });
  const result = await main({
    action: 'fetchAll',
    collectionName: 'products',
    orderByField: 'updatedAt'
  });
  assert.equal(result.ok, true);
  assert.equal(result.items.length, rows.length);
  assert.equal(result.items[0].ownerUserId, 'owner-1');
  assert.equal(result.items[0].soldBatches.length, 1);
  assert.equal(result.items[0].oversizedPurchasePayload, undefined);
  assert.ok(Buffer.byteLength(JSON.stringify(result)) < 1048576);
});

test('legacy managed reads synthesize batches for soldCount-only products', async () => {
  const rows = [{
    _id: 'legacy-sold',
    id: 'A00999',
    ownerUserId: 'admin-1',
    price: 100,
    totalQuantity: 5,
    soldCount: 2,
    settledCount: 1,
    soldBatches: [],
    updatedAt: '2026-09-23'
  }];
  const { main } = setup(rows, { _id: 'admin-1', role: 'admin', commissionRate: 10 });
  const result = await main({ action: 'fetchAll', collectionName: 'products' });
  assert.equal(result.ok, true);
  assert.equal(result.items[0].soldBatches.length, 1);
  assert.equal(result.items[0].soldBatches[0].qty, 3);
  assert.equal(result.items[0].soldBatches[0].settledQty, 1);
  assert.equal(result.items[0].soldBatches[0].rateFraction, 0.1);
});

test('agent-enabled normal users receive managed product ownership fields', async () => {
  const rows = [{
    _id: 'agent-product',
    ownerUserId: 'agent-1',
    owner: '寄售用户',
    status: 'down',
    soldCount: 0
  }];
  const requester = {
    _id: 'agent-1',
    role: 'normal_user',
    isAgentEnabled: true,
    nickname: '寄售用户'
  };
  const { main } = setup(rows, requester);
  const result = await main({ action: 'fetchAll', collectionName: 'products' });
  assert.equal(result.ok, true);
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].ownerUserId, 'agent-1');
  assert.equal(result.items[0].status, 'down');
});
