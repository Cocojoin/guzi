const assert = require("node:assert/strict");
const { test } = require("node:test");

const { buildDatabasePendingSettlementItems } = require("../utils/settlementPresentation");

test("builds pending settlement items for legacy products with soldCount only", () => {
  const items = buildDatabasePendingSettlementItems({
    _id: "product-1",
    id: "A00001",
    price: 100,
    soldCount: 2,
    settledCount: 0,
    soldBatches: []
  }, [], 0.1);

  assert.equal(items.length, 1);
  assert.equal(items[0].soldQty, 2);
  assert.equal(items[0].payableAmount, 180);
});

test("normalizes legacy batch quantity names and subtracts recorded settlements", () => {
  const items = buildDatabasePendingSettlementItems({
    _id: "product-2",
    id: "A00002",
    price: 50,
    soldCount: 2,
    settledCount: 1,
    soldBatches: [{ quantity: 3, settledQuantity: 0, price: 50, rate: 10 }]
  }, [{
    settlementItems: [{ productId: "A00002", quantity: 1 }]
  }], 0.1);

  assert.equal(items.length, 1);
  assert.equal(items[0].soldQty, 2);
  assert.equal(items[0].payableAmount, 90);
});
