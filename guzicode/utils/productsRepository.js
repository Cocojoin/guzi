const PRODUCTS_COLLECTION = "products";
const { appendSoldBatch, settleSoldBatches, settleSpecificSoldBatch } = require("./consignmentRate");
const dataAccessService = require("./dataAccessService");

const FULL_LIST_CACHE_TTL = 60 * 1000;
const PRODUCT_LIST_CACHE_TTL = 30 * 1000;
const IP_SUMMARY_CACHE_TTL = 30 * 1000;
const IP_SUMMARY_FIELDS = {
  ip: true,
  role: true,
  status: true,
  totalQuantity: true,
  soldCount: true,
  settledCount: true
};
const PRODUCT_LIST_FIELDS = {
  _id: true,
  id: true,
  title: true,
  ownerUserId: true,
  owner: true,
  role: true,
  series: true,
  ip: true,
  type: true,
  customType: true,
  price: true,
  quality: true,
  status: true,
  totalQuantity: true,
  soldCount: true,
  settledCount: true,
  // 商品管理列表需要依据售出批次与结算记录判定“已售出”，不能只靠可能滞后的库存汇总字段。
  soldBatches: true,
  createdAt: true,
  updatedAt: true
};

let fullListCache = null;
let fullListCacheAt = 0;
let fullListRequest = null;
let productListCache = null;
let productListCacheAt = 0;
let productListRequest = null;
let productListGeneration = 0;
let ipSummaryCache = null;
let ipSummaryCacheAt = 0;
let ipSummaryRequest = null;
let ipSummaryGeneration = 0;

function cloneProducts(items) {
  return Array.isArray(items) ? items.map((item) => ({ ...item })) : [];
}

function isUsingDefaultListQuery(options = {}) {
  return !options.where
    && !options.limit
    && (options.orderByField || "updatedAt") === "updatedAt"
    && (options.orderByDirection || "desc") === "desc";
}

function getCachedFullList() {
  if (!Array.isArray(fullListCache)) {
    return null;
  }
  if (Date.now() - fullListCacheAt > FULL_LIST_CACHE_TTL) {
    return null;
  }
  return cloneProducts(fullListCache);
}

function setCachedFullList(items) {
  fullListCache = cloneProducts(items);
  fullListCacheAt = Date.now();
}

function invalidateIpSummaryCache() {
  ipSummaryCache = null;
  ipSummaryCacheAt = 0;
  ipSummaryRequest = null;
  ipSummaryGeneration += 1;
}

function invalidateFullListCache() {
  fullListCache = null;
  fullListCacheAt = 0;
  fullListRequest = null;
  productListCache = null;
  productListCacheAt = 0;
  productListRequest = null;
  productListGeneration += 1;
  invalidateIpSummaryCache();
}

function upsertCachedProducts(items) {
  if (!Array.isArray(items) || !items.length) return;
  invalidateIpSummaryCache();
  const upsert = (source, project = (item) => item) => {
    const cacheMap = new Map(source.map((item) => [String(item._id || item.id || ""), item]));
    items.forEach((item) => {
      const key = String(item && (item._id || item.id) || "");
      if (!key) return;
      cacheMap.set(key, { ...(cacheMap.get(key) || {}), ...project(item) });
    });
    return Array.from(cacheMap.values());
  };

  if (Array.isArray(fullListCache)) {
    fullListCache = upsert(fullListCache);
    fullListCacheAt = Date.now();
  }
  if (Array.isArray(productListCache)) {
    productListCache = upsert(productListCache, (item) => {
      const projected = {};
      Object.keys(PRODUCT_LIST_FIELDS).forEach((key) => {
        if (Object.prototype.hasOwnProperty.call(item || {}, key)) projected[key] = item[key];
      });
      return projected;
    });
    productListCacheAt = Date.now();
  }
}

function removeCachedProductsByDocIds(docIds) {
  if (!Array.isArray(docIds) || !docIds.length) return;
  invalidateIpSummaryCache();
  const deletedSet = new Set(docIds.map((item) => String(item || "").trim()).filter(Boolean));
  if (Array.isArray(fullListCache)) {
    fullListCache = fullListCache.filter((item) => !deletedSet.has(String(item._id || "").trim()));
    fullListCacheAt = Date.now();
  }
  if (Array.isArray(productListCache)) {
    productListCache = productListCache.filter((item) => !deletedSet.has(String(item._id || "").trim()));
    productListCacheAt = Date.now();
  }
}

async function getProductListProducts(options = {}) {
  const forceRefresh = options.forceRefresh === true;
  if (!forceRefresh && Array.isArray(productListCache) && Date.now() - productListCacheAt <= PRODUCT_LIST_CACHE_TTL) {
    return cloneProducts(productListCache);
  }
  if (!forceRefresh && productListRequest) return cloneProducts(await productListRequest);

  // 列表必须经云函数在服务端做字段投影和分页。
  // 禁止客户端 where({}) 扫描整个 products 集合，否则大表会在 SDK 层超时。
  const generation = productListGeneration;
  const request = dataAccessService.fetchAll(PRODUCTS_COLLECTION, {
    orderByField: "",
    orderByDirection: "desc",
    fields: PRODUCT_LIST_FIELDS,
    forceRefresh: true
  });
  if (!forceRefresh) productListRequest = request;
  try {
    const items = await request;
    if (generation === productListGeneration) {
      productListCache = cloneProducts(items);
      productListCacheAt = Date.now();
    }
    return items;
  } finally {
    if (productListRequest === request) productListRequest = null;
  }
}

function projectIpSummaryProducts(items) {
  return (Array.isArray(items) ? items : []).map((item) => ({
    ip: item.ip,
    role: item.role,
    status: item.status,
    totalQuantity: item.totalQuantity,
    soldCount: item.soldCount,
    settledCount: item.settledCount
  }));
}

// IP summaries don't need images, sales history, or purchase records. Reuse
// the homepage/list cache when it is warm; otherwise fetch only these fields.
async function getIpSummaryProducts(options = {}) {
  const forceRefresh = options.forceRefresh === true;
  if (forceRefresh) invalidateIpSummaryCache();
  if (!forceRefresh && Array.isArray(ipSummaryCache) && Date.now() - ipSummaryCacheAt <= IP_SUMMARY_CACHE_TTL) {
    return cloneProducts(ipSummaryCache);
  }

  const hasFreshFullList = Array.isArray(fullListCache)
    && Date.now() - fullListCacheAt <= FULL_LIST_CACHE_TTL;
  const hasFreshProductList = Array.isArray(productListCache)
    && Date.now() - productListCacheAt <= PRODUCT_LIST_CACHE_TTL;
  if (!forceRefresh && (hasFreshFullList || hasFreshProductList)) {
    const source = hasFreshFullList ? fullListCache : productListCache;
    ipSummaryCache = projectIpSummaryProducts(source);
    ipSummaryCacheAt = Date.now();
    return cloneProducts(ipSummaryCache);
  }
  if (!forceRefresh && ipSummaryRequest) return cloneProducts(await ipSummaryRequest);

  const generation = ipSummaryGeneration;
  const request = dataAccessService.fetchAll(PRODUCTS_COLLECTION, {
    orderByField: "",
    pageSize: 100,
    fields: IP_SUMMARY_FIELDS
  }).then(projectIpSummaryProducts);
  if (!forceRefresh) ipSummaryRequest = request;
  try {
    const items = await request;
    if (generation === ipSummaryGeneration) {
      ipSummaryCache = cloneProducts(items);
      ipSummaryCacheAt = Date.now();
    }
    return items;
  } finally {
    if (ipSummaryRequest === request) ipSummaryRequest = null;
  }
}

// Statistics need sales history and a cover image, but not purchase records,
// external links, remarks, or other detail-page-only fields.
async function getStatsProducts() {
  return dataAccessService.fetchAll(PRODUCTS_COLLECTION, {
    // 云函数会按实际字节数截断每页，客户端可以用较大的请求上限
    // 减少大量小分页造成的网络往返。
    pageSize: 100,
    fields: {
      _id: true,
      id: true,
      ownerUserId: true,
      owner: true,
      userNickname: true,
      userAvatar: true,
      ip: true,
      ipName: true,
      role: true,
      series: true,
      type: true,
      customType: true,
      price: true,
      status: true,
      totalQuantity: true,
      soldCount: true,
      settledCount: true,
      soldBatches: true,
      images: true,
      image: true,
      imageUrl: true,
      coverImage: true,
      createdAt: true,
      updatedAt: true
    }
  });
}

async function getProductCoverByDocId(docId) {
  const normalizedDocId = String(docId || "").trim();
  if (!normalizedDocId) return "";
  const items = await dataAccessService.fetchAll(PRODUCTS_COLLECTION, {
    where: { _id: normalizedDocId },
    limit: 1,
    fields: {
      _id: true,
      images: true,
      coverImage: true,
      image: true,
      imageUrl: true
    }
  });
  const product = items[0] || {};
  const images = product.images;
  return Array.isArray(images)
    ? String(images[0] || product.coverImage || product.image || product.imageUrl || "")
    : String(images || product.coverImage || product.image || product.imageUrl || "");
}

async function getProductCoversByDocIds(docIds) {
  const normalizedDocIds = Array.isArray(docIds)
    ? [...new Set(docIds.map((item) => String(item || "").trim()).filter(Boolean))]
    : [];
  if (!normalizedDocIds.length) return new Map();

  const products = await dataAccessService.fetchAll(PRODUCTS_COLLECTION, {
    where: { _id: normalizedDocIds },
    limit: normalizedDocIds.length,
    fields: {
      _id: true,
      images: true,
      coverImage: true,
      image: true,
      imageUrl: true
    }
  });
  return new Map((products || []).map((product) => {
    const images = product.images;
    const cover = Array.isArray(images)
      ? images[0] || product.coverImage || product.image || product.imageUrl || ""
      : images || product.coverImage || product.image || product.imageUrl || "";
    return [String(product._id || ""), String(cover || "")];
  }));
}

async function getAllProducts(options = {}) {
  const normalizedOptions = {
    where: options.where || null,
    orderByField: options.orderByField || "updatedAt",
    orderByDirection: options.orderByDirection || "desc",
    limit: Number.isInteger(options.limit) && options.limit > 0 ? options.limit : 0,
    forceRefresh: options.forceRefresh === true
  };

  const useCache = isUsingDefaultListQuery(normalizedOptions);
  if (useCache && !normalizedOptions.forceRefresh) {
    const cached = getCachedFullList();
    if (cached) {
      return cached;
    }
    if (fullListRequest) {
      return cloneProducts(await fullListRequest);
    }
  }

  const request = dataAccessService.fetchAll(PRODUCTS_COLLECTION, normalizedOptions);
  if (useCache) {
    fullListRequest = request;
  }

  try {
    let items = await request;
    // 兼容旧商品记录缺少 updatedAt 的环境：云数据库对缺少排序字段的
    // 文档可能不返回。有序查询为空时再做一次无序兼容查询，由页面统一排序。
    if (!items.length && normalizedOptions.orderByField) {
      items = await dataAccessService.fetchAll(PRODUCTS_COLLECTION, {
        ...normalizedOptions,
        orderByField: ""
      });
    }
    if (useCache) {
      setCachedFullList(items);
    }
    return cloneProducts(items);
  } finally {
    if (useCache) {
      fullListRequest = null;
    }
  }
}

async function getHomeProducts() {
  const [summaryPage, latestPage] = await Promise.all([
    dataAccessService.fetchPage(PRODUCTS_COLLECTION, { pageSize: 100, fields: IP_SUMMARY_FIELDS }),
    dataAccessService.fetchPage(PRODUCTS_COLLECTION, {
      pageSize: 100,
      orderByField: "updatedAt",
      orderByDirection: "desc",
      fields: {
        _id: true, id: true, title: true, role: true, series: true, ip: true,
        type: true, customType: true, price: true, quality: true, status: true,
        totalQuantity: true, soldCount: true, settledCount: true, images: true,
        image: true, imageUrl: true, coverImage: true, createdAt: true, updatedAt: true
      }
    })
  ]);
  return { summaries: summaryPage.items, products: latestPage.items };
}

async function getProductsByIds(ids, options = {}) {
  const list = Array.isArray(ids)
    ? ids.map((item) => String(item || "").trim()).filter(Boolean)
    : [];

  if (!list.length) {
    return [];
  }

  const cacheEnabled = options.forceRefresh !== true;
  if (cacheEnabled) {
    const cached = getCachedFullList();
    if (cached) {
      const cacheMap = new Map();
      cached.forEach((item) => {
        const businessId = String(item.id || "").trim();
        const docId = String(item._id || "").trim();
        if (businessId) {
          cacheMap.set(businessId, item);
        }
        if (docId) {
          cacheMap.set(docId, item);
        }
      });
      return list.map((id) => cacheMap.get(id)).filter(Boolean);
    }
  }

  // 按业务 ID 查询已选商品，避免批量操作页为少量商品扫描并传输整个集合。
  const items = await dataAccessService.fetchAll(PRODUCTS_COLLECTION, {
    where: { id: list },
    orderByField: "",
    orderByDirection: "desc"
  });
  const itemMap = new Map();
  items.forEach((item) => {
    const businessId = String(item.id || "").trim();
    const docId = String(item._id || "").trim();
    if (businessId) {
      itemMap.set(businessId, item);
    }
    if (docId) {
      itemMap.set(docId, item);
    }
  });
  const missingIds = list.filter((id) => !itemMap.has(id));
  if (missingIds.length) {
    const docs = await Promise.all(missingIds.map((docId) => dataAccessService.getDocById(PRODUCTS_COLLECTION, docId).catch(() => null)));
    docs.filter(Boolean).forEach((item) => {
      const businessId = String(item.id || "").trim();
      const docId = String(item._id || "").trim();
      if (businessId) itemMap.set(businessId, item);
      if (docId) itemMap.set(docId, item);
    });
  }
  return list.map((id) => itemMap.get(id)).filter(Boolean);
}

async function getProductById(id, options = {}) {
  const normalizedId = String(id || "").trim();
  if (!normalizedId) {
    return null;
  }

  const cacheEnabled = options.forceRefresh !== true;
  if (cacheEnabled) {
    const cached = getCachedFullList();
    if (cached) {
      const matched = cached.find((item) => {
        const businessId = String(item.id || "").trim();
        const docId = String(item._id || "").trim();
        return businessId === normalizedId || docId === normalizedId;
      }) || null;
      if (matched) return matched;
    }
  }

  const documentItem = await dataAccessService.getDocById(PRODUCTS_COLLECTION, normalizedId).catch(() => null);
  if (documentItem) return documentItem;

  const list = await getProductsByIds([normalizedId], options);
  return list[0] || null;
}

function getRemainingCount(product) {
  const totalQuantity = Math.max(0, Number(product.totalQuantity || 0));
  const settledCount = Math.min(totalQuantity, Math.max(0, Number(product.settledCount || 0)));
  const soldCount = Math.min(
    Math.max(0, totalQuantity - settledCount),
    Math.max(0, Number(product.soldCount || 0))
  );
  return Math.max(0, totalQuantity - soldCount - settledCount);
}

function resolveInventoryStatus(product, preferredStatus) {
  const totalQuantity = Math.max(0, Number(product.totalQuantity || 0));
  const settledCount = Math.min(totalQuantity, Math.max(0, Number(product.settledCount || 0)));
  const soldCount = Math.min(
    Math.max(0, totalQuantity - settledCount),
    Math.max(0, Number(product.soldCount || 0))
  );
  const remainingCount = Math.max(0, totalQuantity - soldCount - settledCount);
  if (remainingCount <= 0 && totalQuantity > 0) {
    return soldCount > 0 ? "sold" : (settledCount > 0 ? "settled" : preferredStatus);
  }
  return preferredStatus === "down" ? "down" : "up";
}

async function createProduct(payload) {
  const now = new Date().toISOString();
  const record = {
    id: payload.id,
    ownerUserId: payload.ownerUserId || "",
    role: payload.role,
    series: payload.series,
    ip: payload.ip,
    owner: payload.owner,
    type: payload.type || "小卡",
    customType: payload.customType || "",
    price: payload.price,
    quality: payload.quality,
    status: payload.status,
    totalQuantity: payload.totalQuantity,
    soldCount: payload.soldCount || 0,
    settledCount: payload.settledCount || 0,
    soldBatches: Array.isArray(payload.soldBatches) ? payload.soldBatches : [],
    listedDays: payload.listedDays || 0,
    purchaseRecord: payload.purchaseRecord,
    images: payload.images || [],
    links: payload.links || [],
    remark: payload.remark || "",
    createdAt: now,
    updatedAt: now
  };

  const result = await dataAccessService.addDoc(PRODUCTS_COLLECTION, record);
  const created = {
    ...record,
    _id: result && result._id
  };
  upsertCachedProducts([created]);
  return created;
}

function buildUpdatedProduct(current, updater) {
  const next = typeof updater === "function" ? updater(current) : { ...current, ...updater };
  const { _id, _openid, ...rest } = next;
  const payload = {
    ...rest,
    updatedAt: new Date()
  };
  return {
    current,
    payload,
    next: {
      ...current,
      ...payload
    }
  };
}

async function recordProductSale(id, quantity, rateFraction, overrides = {}) {
  const qty = Math.max(0, Number(quantity || 0));
  if (!qty) {
    return getProductById(id);
  }

  return updateProduct(id, (current) => {
    const sellQty = Math.min(qty, getRemainingCount(current));
    if (!sellQty) return current;
    const soldCount = Number(current.soldCount || 0) + sellQty;
    const totalQuantity = Number(current.totalQuantity || 0);
    const saleAmount = Math.max(
      0,
      Number(
        overrides && overrides.saleAmount != null
          ? overrides.saleAmount
          : Number(current.price || 0) * sellQty
      )
    );

    const nextStatus = resolveInventoryStatus({ ...current, soldCount }, current.status);

    return {
        ...current,
        ...overrides,
        soldCount,
        status: nextStatus,
        soldBatches: appendSoldBatch(current, sellQty, rateFraction, new Date(), saleAmount)
      };
    });
}

async function bulkRecordProductSales(sales, resolveRateFraction) {
  const normalizedSales = Array.isArray(sales)
    ? sales.map((item) => ({
      id: String(item && item.id || "").trim(),
      qty: Math.max(0, Number(item && item.qty || 0)),
      price: Number(item && item.price || 0),
      buyerRemark: String(item && item.buyerRemark || "").trim().slice(0, 100),
      saleAmount: item && item.saleAmount != null && item.saleAmount !== ""
        ? Math.max(0, Number(item.saleAmount || 0))
        : null
    })).filter((item) => item.id && item.qty > 0)
    : [];

  if (!normalizedSales.length) {
    return [];
  }

  const products = await getProductsByIds(normalizedSales.map((item) => item.id), { forceRefresh: true });
  const productMap = new Map(products.map((item) => [String(item.id || "").trim(), item]));
  const updates = [];
  const syncPairs = [];

  for (const sale of normalizedSales) {
    const product = productMap.get(sale.id);
    if (!product || !product._id) {
      continue;
    }

    const remaining = Math.max(
      0,
      Number(product.totalQuantity || 0)
        - Number(product.soldCount || 0)
        - Number(product.settledCount || 0)
    );
    const qty = Math.max(0, Math.min(sale.qty, remaining));
    if (!qty) {
      continue;
    }

    const rateFraction = typeof resolveRateFraction === "function"
      ? await resolveRateFraction(product)
      : 0;
    const next = buildUpdatedProduct(product, (current) => {
      const soldCount = Number(current.soldCount || 0) + qty;
      const fallbackSaleAmount = (Number.isFinite(sale.price) && sale.price > 0 ? sale.price : Number(current.price || 0)) * qty;
      const saleAmount = Math.max(0, Number(sale.saleAmount != null ? sale.saleAmount : fallbackSaleAmount));
      const nextStatus = resolveInventoryStatus({ ...current, soldCount }, current.status);

      const soldBatches = appendSoldBatch(current, qty, rateFraction, new Date(), saleAmount);
      if (soldBatches.length && sale.buyerRemark) {
        soldBatches[soldBatches.length - 1] = {
          ...soldBatches[soldBatches.length - 1],
          buyerRemark: sale.buyerRemark
        };
      }
      return {
        ...current,
        price: Number.isFinite(sale.price) && sale.price > 0 ? sale.price : current.price,
        soldCount,
        status: nextStatus,
        soldBatches
      };
    });

    updates.push({
      docId: product._id,
      data: next.payload
    });
    syncPairs.push({
      previous: product,
      next: next.next
    });
  }

  if (!updates.length) {
    return [];
  }

  const updated = await dataAccessService.bulkUpdateDocs(PRODUCTS_COLLECTION, updates);
  const nextProducts = syncPairs.map((item) => item.next);
  upsertCachedProducts(updated.length ? updated : nextProducts);

  return updated.length ? updated : nextProducts;
}

async function applySettlementToProduct(id, quantity, fallbackRateFraction) {
  const qty = Math.max(0, Number(quantity || 0));
  if (!qty) {
    return getProductById(id);
  }

  return updateProduct(id, (current) => {
    const totalQuantity = Math.max(0, Number(current.totalQuantity || 0));
    const soldCount = Number(current.soldCount || 0);
    const settledCount = Math.min(totalQuantity, Math.max(0, Number(current.settledCount || 0)));
    const settleQty = Math.min(qty, Math.max(0, soldCount), Math.max(0, totalQuantity - settledCount));
    const nextSold = Math.max(0, soldCount - settleQty);
    const nextSettled = settledCount + settleQty;
    const nextStatus = resolveInventoryStatus({ ...current, soldCount: nextSold, settledCount: nextSettled }, current.status);

    return {
      ...current,
      soldCount: nextSold,
      settledCount: nextSettled,
      soldBatches: settleSoldBatches(current, settleQty, fallbackRateFraction),
      status: nextStatus
    };
  });
}

async function repairSettlementToProduct(id, quantity, batchIndex, fallbackRateFraction) {
  const qty = Math.max(0, Number(quantity || 0));
  const normalizedBatchIndex = Number(batchIndex);
  if (!qty || !Number.isInteger(normalizedBatchIndex) || normalizedBatchIndex < 0) {
    return { updated: false, product: await getProductById(id, { forceRefresh: true }) };
  }

  const current = await getProductById(id, { forceRefresh: true });
  if (!current || !current._id) {
    return { updated: false, product: null };
  }

  const batches = Array.isArray(current.soldBatches) ? current.soldBatches : [];
  const currentBatch = batches[normalizedBatchIndex];
  const unsettledQty = currentBatch
    ? Math.max(0, Number(currentBatch.qty || 0) - Number(currentBatch.settledQty || 0))
    : 0;
  const pendingQty = Math.max(0, Number(current.soldCount || 0));
  const settleQty = Math.min(qty, unsettledQty, pendingQty);

  if (!settleQty) {
    return { updated: false, product: current };
  }

  const product = await updateProduct(id, (latest) => {
    const totalQuantity = Math.max(0, Number(latest.totalQuantity || 0));
    const soldCount = Number(latest.soldCount || 0);
    const settledCount = Math.min(totalQuantity, Math.max(0, Number(latest.settledCount || 0)));
    const effectiveSettleQty = Math.min(settleQty, Math.max(0, totalQuantity - settledCount));
    const nextSold = Math.max(0, soldCount - effectiveSettleQty);
    const nextSettled = settledCount + effectiveSettleQty;
    const nextStatus = resolveInventoryStatus({ ...latest, soldCount: nextSold, settledCount: nextSettled }, latest.status);

    return {
      ...latest,
      soldCount: nextSold,
      settledCount: nextSettled,
      soldBatches: settleSpecificSoldBatch(latest, normalizedBatchIndex, effectiveSettleQty, fallbackRateFraction),
      status: nextStatus
    };
  });

  return {
    updated: !!product,
    product
  };
}

async function updateProduct(id, updater) {
  const current = await getProductById(id, { forceRefresh: true });
  if (!current || !current._id) {
    return null;
  }

  const updated = buildUpdatedProduct(current, updater);
  await dataAccessService.updateDocById(PRODUCTS_COLLECTION, current._id, updated.payload);
  upsertCachedProducts([updated.next]);
  return updated.next;
}

async function bulkUpdateProducts(items) {
  const list = Array.isArray(items) ? items : [];
  if (!list.length) {
    return [];
  }

  const products = await getProductsByIds(list.map((item) => item.id), { forceRefresh: true });
  const productMap = new Map(products.map((item) => [String(item.id || "").trim(), item]));
  const updates = [];
  const syncPairs = [];

  list.forEach((item) => {
    const current = productMap.get(String(item && item.id || "").trim());
    if (!current || !current._id) {
      return;
    }
    const updated = buildUpdatedProduct(current, item.data || {});
    updates.push({
      docId: current._id,
      data: updated.payload
    });
    syncPairs.push({
      previous: current,
      next: updated.next
    });
  });

  if (!updates.length) {
    return [];
  }

  const result = await dataAccessService.bulkUpdateDocs(PRODUCTS_COLLECTION, updates);
  const nextProducts = syncPairs.map((item) => item.next);
  upsertCachedProducts(result.length ? result : nextProducts);
  return result.length ? result : nextProducts;
}

async function deleteProducts(ids) {
  const records = await getProductsByIds(ids, { forceRefresh: true });
  if (!records.length) {
    return 0;
  }

  await Promise.all(records.map((item) => dataAccessService.removeDocById(PRODUCTS_COLLECTION, item._id)));
  removeCachedProductsByDocIds(records.map((item) => item._id));
  return records.length;
}

async function bulkUpdateStatus(ids, status) {
  const list = Array.isArray(ids) ? ids.filter(Boolean) : [];
  if (!list.length) {
    return [];
  }

  return bulkUpdateProducts(list.map((id) => ({
    id,
    data: { status }
  })));
}

async function restoreSoldProduct(id) {
  return updateProduct(id, (product) => {
    const soldCount = Math.max(0, Number(product.soldCount || 0) - 1);
    const soldBatches = Array.isArray(product.soldBatches) ? [...product.soldBatches] : [];
    for (let index = soldBatches.length - 1; index >= 0; index -= 1) {
      const batch = soldBatches[index];
      const unsettledQty = Math.max(0, Number(batch && batch.qty || 0) - Number(batch && batch.settledQty || 0));
      if (!unsettledQty) {
        continue;
      }
      const nextQty = Math.max(0, Number(batch.qty || 0) - 1);
      if (!nextQty) {
        soldBatches.splice(index, 1);
      } else {
        const currentQty = Math.max(1, Number(batch.qty || 0));
        const unitSaleAmount = Math.max(0, Number(batch.saleAmount || 0)) / currentQty;
        soldBatches[index] = {
          ...batch,
          qty: nextQty,
          saleAmount: Math.max(0, Number(batch.saleAmount || 0) - unitSaleAmount)
        };
      }
      break;
    }
    const nextProduct = {
      ...product,
      soldCount,
      soldBatches
    };
    return { ...nextProduct, status: resolveInventoryStatus(nextProduct, product.status) };
  });
}

async function restorePendingSaleBatch(id, batchIndex, quantity, effectiveSettledQuantity = 0) {
  const normalizedBatchIndex = Number(batchIndex);
  const requestedQty = Math.max(0, Number(quantity || 0));
  if (!Number.isInteger(normalizedBatchIndex) || normalizedBatchIndex < 0 || !requestedQty) {
    return getProductById(id, { forceRefresh: true });
  }

  return updateProduct(id, (product) => {
    const soldBatches = Array.isArray(product.soldBatches) ? [...product.soldBatches] : [];
    const batch = soldBatches[normalizedBatchIndex];
    if (!batch) throw new Error("对应的售出批次已不存在，请刷新页面后重试");

    const batchQty = Math.max(0, Number(batch.qty || 0));
    const settledQty = Math.min(batchQty, Math.max(
      0,
      Number(batch.settledQty || 0),
      Number(effectiveSettledQuantity || 0)
    ));
    const unsettledQty = Math.max(0, batchQty - settledQty);
    const restoreQty = Math.min(requestedQty, unsettledQty);
    if (!restoreQty) throw new Error("该批次已结算或已撤销，不能重复删除");

    const nextBatchQty = batchQty - restoreQty;
    if (nextBatchQty <= 0) {
      soldBatches.splice(normalizedBatchIndex, 1);
    } else {
      const unitSaleAmount = batchQty > 0 ? Math.max(0, Number(batch.saleAmount || 0)) / batchQty : 0;
      soldBatches[normalizedBatchIndex] = {
        ...batch,
        qty: nextBatchQty,
        settledQty: Math.min(settledQty, nextBatchQty),
        saleAmount: Math.max(0, Number(batch.saleAmount || 0) - unitSaleAmount * restoreQty)
      };
    }

    const soldCount = Math.max(0, Number(product.soldCount || 0) - restoreQty);
    const nextProduct = {
      ...product,
      soldCount,
      soldBatches
    };
    return { ...nextProduct, status: resolveInventoryStatus(nextProduct, product.status) };
  });
}

async function buildNewProductId() {
  const products = await getAllProducts({
    forceRefresh: true
  });
  const maxValue = products.reduce((max, item) => {
    const value = Number(String(item.id || "").replace(/\D/g, ""));
    return Number.isFinite(value) ? Math.max(max, value) : max;
  }, 0);
  return `A${String(maxValue + 1).padStart(5, "0")}`;
}

module.exports = {
  applySettlementToProduct,
  buildNewProductId,
  bulkRecordProductSales,
  bulkUpdateProducts,
  bulkUpdateStatus,
  createProduct,
  deleteProducts,
  getAllProducts,
  getHomeProducts,
  getIpSummaryProducts,
  getProductListProducts,
  getProductCoversByDocIds,
  getStatsProducts,
  getProductCoverByDocId,
  getProductById,
  getProductsByIds,
  getRemainingCount,
  invalidateFullListCache,
  repairSettlementToProduct,
  recordProductSale,
  restorePendingSaleBatch,
  restoreSoldProduct,
  updateProduct
};
