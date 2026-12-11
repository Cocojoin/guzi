const test = require("node:test");
const assert = require("node:assert/strict");
const { selectLatestArrivalDay } = require("../utils/newArrivals");

const now = new Date("2026-12-10T12:00:00+08:00");

test("today's arrivals include every product from today, including after the eighth", () => {
  const products = Array.from({ length: 12 }, (_, index) => ({
    id: `today-${index}`,
    createdAt: `2026-12-10T${String(index).padStart(2, "0")}:00:00+08:00`
  }));
  products.push({ id: "yesterday", createdAt: "2026-12-09T23:59:00+08:00" });

  const result = selectLatestArrivalDay(products, now);
  assert.equal(result.dateKey, "2026-12-10");
  assert.equal(result.isToday, true);
  assert.equal(result.products.length, 12);
  assert.equal(result.products[0].id, "today-11");
});

test("when today has no arrivals, show the entire latest prior day", () => {
  const products = [
    { id: "older-edited-today", createdAt: "2026-12-08T16:00:00+08:00", updatedAt: "2026-12-10T09:00:00+08:00" },
    { id: "last-day-a", createdAt: "2026-12-09T10:00:00+08:00" },
    { id: "last-day-b", createdAt: "2026-12-09T18:00:00+08:00" }
  ];

  const result = selectLatestArrivalDay(products, now);
  assert.equal(result.dateKey, "2026-12-09");
  assert.equal(result.isToday, false);
  assert.deepEqual(result.products.map((item) => item.id), ["last-day-b", "last-day-a"]);
});

test("day boundaries follow China time and older records can use updatedAt", () => {
  const result = selectLatestArrivalDay([
    { id: "before-midnight", createdAt: "2026-12-09T15:59:00Z" },
    { id: "after-midnight", createdAt: "2026-12-09T16:01:00Z" },
    { id: "legacy", updatedAt: "2026-12-09T16:30:00Z" }
  ], new Date("2026-12-09T17:00:00Z"));

  assert.equal(result.dateKey, "2026-12-10");
  assert.deepEqual(result.products.map((item) => item.id), ["legacy", "after-midnight"]);
});
