const CHINA_TIME_OFFSET = 8 * 60 * 60 * 1000;

function timestampOf(value) {
  if (value === null || value === undefined || value === "") return NaN;
  const timestamp = new Date(value).getTime();
  return Number.isFinite(timestamp) ? timestamp : NaN;
}

function chinaDateKey(timestamp) {
  return new Date(timestamp + CHINA_TIME_OFFSET).toISOString().slice(0, 10);
}

function selectLatestArrivalDay(products, now = new Date()) {
  const today = chinaDateKey(timestampOf(now));
  let latestDay = "";
  const datedProducts = [];

  (Array.isArray(products) ? products : []).forEach((product) => {
    const createdAt = timestampOf(product.createdAt);
    // Older records may have no creation time; use their update time only then.
    const timestamp = Number.isFinite(createdAt) ? createdAt : timestampOf(product.updatedAt);
    if (!Number.isFinite(timestamp)) return;

    const day = chinaDateKey(timestamp);
    if (day > today) return;
    if (day > latestDay) latestDay = day;
    datedProducts.push({ product, timestamp, day });
  });

  return {
    dateKey: latestDay,
    isToday: latestDay === today,
    products: datedProducts
      .filter((item) => item.day === latestDay)
      .sort((left, right) => right.timestamp - left.timestamp)
      .map((item) => item.product)
  };
}

// 商品首页按最近一次导入/上架时间分组。当天有上架商品时展示当天全部商品，
// 没有则回退到最近一个有上架商品的日期。
function selectLatestListingDay(products, now = new Date()) {
  const today = chinaDateKey(timestampOf(now));
  let latestDay = "";
  const datedProducts = [];
  (Array.isArray(products) ? products : []).forEach((product) => {
    const timestamp = timestampOf(product.updatedAt) || timestampOf(product.createdAt);
    if (!Number.isFinite(timestamp)) return;
    const day = chinaDateKey(timestamp);
    if (day > today) return;
    if (day > latestDay) latestDay = day;
    datedProducts.push({ product, timestamp, day });
  });
  const latestItems = datedProducts
    .filter((item) => item.day === latestDay)
    .sort((left, right) => right.timestamp - left.timestamp);
  const displayItems = latestItems.slice();
  if (displayItems.length < 20) {
    datedProducts
      .filter((item) => item.day !== latestDay)
      .sort((left, right) => right.timestamp - left.timestamp)
      .some((item) => {
        displayItems.push(item);
        return displayItems.length >= 20;
      });
    displayItems.sort((left, right) => right.timestamp - left.timestamp);
  }
  return {
    dateKey: latestDay,
    isToday: latestDay === today,
    products: displayItems.map((item) => item.product)
  };
}

module.exports = { selectLatestArrivalDay, selectLatestListingDay };
