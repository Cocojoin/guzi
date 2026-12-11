const cloud = require("wx-server-sdk");
const crypto = require("crypto");

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });

const db = cloud.database();
const command = db.command;
const USERS_COLLECTION = "users";

const PRODUCTS_COLLECTION = "products";
const SETTLEMENT_RECORDS_COLLECTION = "settlement_records";
const MATERIAL_EXPENSES_COLLECTION = "material_expenses";
const LOGISTICS_EXPENSES_COLLECTION = "logistics_expenses";
const TECH_SERVICE_EXPENSES_COLLECTION = "tech_service_expenses";
const OTHER_EXPENSES_COLLECTION = "other_expenses";
const OPERATION_LOGS_COLLECTION = "admin_operation_logs";
const IP_GROUPS_COLLECTION = "ip_groups";
const SHOP_CHANNELS_COLLECTION = "shop_channels";

// Older released clients request the complete products collection in one call.
// Keep that response small enough for CloudBase's 1 MiB limit while retaining
// every field used by the public list, search, and product-card views.
const LEGACY_PUBLIC_PRODUCT_FIELDS = {
  _id: true,
  id: true,
  title: true,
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
  images: true,
  image: true,
  imageUrl: true,
  coverImage: true,
  createdAt: true,
  updatedAt: true
};

// Released admin clients still request the whole products collection without
// pagination or a field projection. Keep the legacy response compatible with
// statistics and inventory operations, while excluding large detail-only
// fields that can push callFunction over its response/time limits.
const LEGACY_MANAGED_PRODUCT_FIELDS = {
  _id: true,
  id: true,
  ownerUserId: true,
  owner: true,
  userNickname: true,
  userAvatar: true,
  title: true,
  role: true,
  series: true,
  ip: true,
  ipName: true,
  type: true,
  customType: true,
  price: true,
  quality: true,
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
};

const LEGACY_RESPONSE_BYTE_BUDGET = 800 * 1024;

function compactLegacyProductItems(items) {
  const compactItems = (Array.isArray(items) ? items : []).map((item) => {
    const legacyCover = item.coverImage || item.image || item.imageUrl || "";
    const images = Array.isArray(item.images)
      ? item.images.slice(0, 1)
      : (item.images ? [item.images] : []);
    return {
      ...item,
      images: images.length ? images : (legacyCover ? [legacyCover] : [])
    };
  });

  let responseBytes = Buffer.byteLength(JSON.stringify({
    ok: true,
    items: compactItems,
    requesterRole: "normal_user"
  }), "utf8");
  if (responseBytes <= LEGACY_RESPONSE_BYTE_BUDGET) {
    return compactItems;
  }

  // Preserve every product. Remove the largest covers first only when their
  // combined payload would push an older one-shot response over the limit.
  const imageCandidates = compactItems
    .map((item, index) => ({
      index,
      bytes: Buffer.byteLength(JSON.stringify(item.images || []), "utf8")
    }))
    // Normal cloud:// and https:// cover URLs are small and useful. Only
    // discard abnormal embedded/base64 image payloads from legacy records.
    .filter((item) => item.bytes > 8 * 1024)
    .sort((left, right) => right.bytes - left.bytes);

  for (const candidate of imageCandidates) {
    compactItems[candidate.index].images = [];
    responseBytes -= Math.max(0, candidate.bytes - 2);
    if (responseBytes <= LEGACY_RESPONSE_BYTE_BUDGET) break;
  }
  return compactItems;
}

function normalizeRateFraction(rawRate) {
  const numeric = Number(rawRate);
  if (!Number.isFinite(numeric) || numeric < 0) return 0;
  return numeric > 1 ? numeric / 100 : numeric;
}

async function fillLegacyPendingBatches(items) {
  const products = Array.isArray(items) ? items : [];
  const missing = products.filter((item) => (
    Math.max(0, Number(item && item.soldCount || 0)) > 0
    && (!Array.isArray(item && item.soldBatches) || !item.soldBatches.length)
  ));
  if (!missing.length) return products;

  // Old released statistics clients ignore products without soldBatches.
  // Resolve the owner's current rate and synthesize one reconciled batch so
  // their existing calculation can include legacy soldCount-only records.
  const users = await queryAll(USERS_COLLECTION, {
    fields: {
      _id: true,
      nickname: true,
      account: true,
      commissionRate: true,
      platformRate: true,
      rate: true
    }
  });
  const usersById = new Map();
  const usersByOwner = new Map();
  users.forEach((user) => {
    const id = String(user && user._id || "").trim();
    const nickname = String(user && user.nickname || "").trim();
    const account = String(user && user.account || "").trim();
    if (id) usersById.set(id, user);
    if (nickname) usersByOwner.set(nickname, user);
    if (account) usersByOwner.set(account, user);
  });

  return products.map((product) => {
    const soldCount = Math.max(0, Number(product && product.soldCount || 0));
    if (!soldCount || (Array.isArray(product.soldBatches) && product.soldBatches.length)) return product;
    const settledCount = Math.max(0, Number(product && product.settledCount || 0));
    const ownerUserId = String(product && product.ownerUserId || "").trim();
    const owner = String(product && product.owner || "").trim();
    const user = (ownerUserId && usersById.get(ownerUserId)) || usersByOwner.get(owner) || null;
    const rateFraction = normalizeRateFraction(user && (user.commissionRate ?? user.platformRate ?? user.rate));
    const qty = soldCount + settledCount;
    const price = Math.max(0, Number(product && product.price || 0));
    return {
      ...product,
      soldBatches: [{
        qty,
        settledQty: settledCount,
        price,
        saleAmount: price * qty,
        rateFraction,
        soldAt: product.updatedAt || product.createdAt || null
      }]
    };
  });
}

function ok(extra = {}) {
  return { ok: true, ...extra };
}

function fail(code, message) {
  return { ok: false, code, message };
}

function isCollectionNotFoundError(error) {
  const raw = String((error && (error.errMsg || error.message || error)) || "").toLowerCase();
  const code = Number(error && error.errCode);
  return code === -502005
    || raw.includes("collection not exists")
    || raw.includes("collection does not exist")
    || raw.includes("database collection not exists")
    || raw.includes("db or table not exist")
    || raw.includes("resourcenotfound")
    || raw.includes("resource not found");
}

function normalizeWritePayload(input) {
  if (input instanceof Date) {
    return input.toISOString();
  }
  if (Array.isArray(input)) {
    return input.map((item) => normalizeWritePayload(item));
  }
  if (!input || typeof input !== "object") {
    return input;
  }

  const result = {};
  Object.keys(input).forEach((key) => {
    const value = input[key];
    if (value === undefined) {
      return;
    }
    result[key] = normalizeWritePayload(value);
  });
  return result;
}

function extractServerErrorMessage(error) {
  const raw = String((error && (error.errMsg || error.message || error)) || "").trim();
  if (!raw) {
    return "数据服务异常，请稍后重试";
  }
  if (/duplicate/i.test(raw)) {
    return "数据重复，请刷新后重试";
  }
  if (/permission|auth|denied/i.test(raw)) {
    return "暂无数据操作权限，请重新登录后重试";
  }
  if (isCollectionNotFoundError(error)) {
    return "数据集合尚未创建";
  }
  if (/timeout|network/i.test(raw)) {
    return "数据服务请求超时，请稍后重试";
  }
  return raw.slice(0, 120);
}

function isPublicProductRead(action, collectionName) {
  return collectionName === PRODUCTS_COLLECTION && (action === "fetchAll" || action === "getDocById");
}

const COPY_PRODUCT_FIELDS = {
  _id: true, id: true, title: true, ip: true, role: true, series: true,
  type: true, customType: true, totalQuantity: true, price: true,
  quality: true, purchaseRecord: true, images: true, coverImage: true,
  image: true, imageUrl: true
};

async function handleFetchCopyProducts(options, requester) {
  if (options.collectionName !== PRODUCTS_COLLECTION || !canManageProducts(requester)) {
    return fail("FORBIDDEN", "暂无商品读取权限");
  }
  const offset = Number.isSafeInteger(options.offset) && options.offset >= 0 ? options.offset : 0;
  const pageSize = Number.isInteger(options.pageSize) && options.pageSize > 0
    ? Math.min(options.pageSize, 30) : 20;
  const keyword = String(options.keyword || "").trim().slice(0, 60);
  let query = db.collection(PRODUCTS_COLLECTION);
  if (keyword) {
    const escaped = keyword.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const regexp = db.RegExp({ regexp: escaped, options: "i" });
    query = query.where(command.or([
      { id: regexp }, { _id: regexp }, { title: regexp }, { ip: regexp },
      { role: regexp }, { series: regexp }, { type: regexp }, { customType: regexp }
    ]));
  }
  const result = await query.field(COPY_PRODUCT_FIELDS).orderBy("_id", "asc")
    .skip(offset).limit(pageSize + 1).get();
  const rows = Array.isArray(result.data) ? result.data : [];
  const items = rows.slice(0, pageSize).map((item) => {
    const image = Array.isArray(item.images) ? item.images[0] : item.images;
    const cover = image || item.coverImage || item.image || item.imageUrl || "";
    return {
      _id: item._id, id: item.id, title: item.title, ip: item.ip,
      role: item.role, series: item.series, type: item.type,
      customType: item.customType, totalQuantity: item.totalQuantity,
      price: item.price, quality: item.quality,
      purchaseRecord: item.purchaseRecord,
      images: typeof cover === "string" && !cover.startsWith("data:image/") ? [cover] : []
    };
  });
  return ok({ items, hasMore: rows.length > pageSize, nextOffset: offset + items.length });
}

async function getUserByOpenId(openid) {
  if (!openid) {
    return null;
  }
  const res = await db.collection(USERS_COLLECTION).where({ openid }).limit(1).get();
  const currentUser = (res.data || [])[0] || null;
  if (currentUser) {
    return currentUser;
  }

  // 兼容早期由小程序端直接创建的 users 记录。此类记录通常只有
  // 云数据库自动写入的 `_openid`，没有后来登录云函数维护的 `openid`。
  const legacyRes = await db.collection(USERS_COLLECTION).where({ _openid: openid }).limit(1).get();
  return (legacyRes.data || [])[0] || null;
}

function hashSessionToken(token) {
  return crypto.createHash("sha256").update(String(token || "")).digest("hex");
}

async function getAdminBySessionToken(adminSessionToken) {
  if (!adminSessionToken) return null;
  const tokenHash = hashSessionToken(adminSessionToken);
  const res = await db.collection(USERS_COLLECTION).where({
    role: "admin",
    adminSessionTokenHash: tokenHash
  }).limit(1).get();
  const admin = (res.data || [])[0] || null;
  if (!admin) return null;
  const expiresAt = new Date(admin.adminSessionExpiresAt || 0).getTime();
  return expiresAt > Date.now() ? admin : null;
}

function isAdmin(user) {
  return !!(user && user.role === "admin");
}

function canManageProducts(user) {
  return !!(user && (user.role === "admin" || user.role === "consignment_user" || user.isAgentEnabled));
}

function isExpenseCollection(collectionName) {
  return [
    MATERIAL_EXPENSES_COLLECTION,
    LOGISTICS_EXPENSES_COLLECTION,
    TECH_SERVICE_EXPENSES_COLLECTION,
    OTHER_EXPENSES_COLLECTION
  ].includes(collectionName);
}

function normalizeWhere(where) {
  if (!where || typeof where !== "object" || Array.isArray(where)) {
    return null;
  }
  const normalized = {};
  Object.keys(where).forEach((key) => {
    const value = where[key];
    if (value === undefined) {
      return;
    }
    if (Array.isArray(value)) {
      normalized[key] = command.in(value);
      return;
    }
    normalized[key] = value;
  });
  return normalized;
}

function normalizeFields(fields) {
  if (!fields || typeof fields !== "object" || Array.isArray(fields)) return null;
  const normalized = {};
  Object.keys(fields).forEach((key) => {
    if (/^[A-Za-z0-9_.]+$/.test(key) && fields[key] === true) normalized[key] = true;
  });
  return Object.keys(normalized).length ? normalized : null;
}

async function queryAll(collectionName, options = {}) {
  const result = [];
  const pageSize = 100;
  const limit = Number.isInteger(options.limit) && options.limit > 0 ? options.limit : 0;
  let skip = 0;
  const normalizedWhere = normalizeWhere(options.where);
  const normalizedFields = normalizeFields(options.fields);
  const orderByField = String(options.orderByField || "").trim();
  const orderByDirection = options.orderByDirection === "asc" ? "asc" : "desc";

  try {
    while (true) {
      let query = db.collection(collectionName);
      if (normalizedWhere) {
        query = query.where(normalizedWhere);
      }
      if (normalizedFields) {
        query = query.field(normalizedFields);
      }
      if (orderByField) {
        query = query.orderBy(orderByField, orderByDirection);
      }
      const currentLimit = limit ? Math.min(pageSize, Math.max(limit - result.length, 0)) : pageSize;
      if (!currentLimit) {
        break;
      }
      const res = await query.skip(skip).limit(currentLimit).get();
      const rows = res.data || [];
      result.push(...rows);
      if (rows.length < currentLimit || (limit && result.length >= limit)) {
        break;
      }
      skip += pageSize;
    }
  } catch (error) {
    if (isCollectionNotFoundError(error)) {
      console.warn(`collection ${collectionName} does not exist; returning an empty list`);
      return [];
    }
    throw error;
  }

  return result;
}

// Leave room for the CloudBase response envelope below its 1 MiB limit.
const PAGE_BYTE_BUDGET = 700 * 1024;

async function queryPage(collectionName, options = {}) {
  const offset = Number.isSafeInteger(options.offset) && options.offset >= 0 ? options.offset : 0;
  const size = Number.isInteger(options.pageSize) && options.pageSize > 0
    ? Math.min(options.pageSize, 100) : 100;
  const limit = Number.isInteger(options.limit) && options.limit > 0 ? options.limit : 0;
  const count = limit ? Math.min(size, Math.max(0, limit - offset)) : size;
  if (!count) return { items: [], hasMore: false, nextOffset: offset };
  let query = db.collection(collectionName);
  const where = normalizeWhere(options.where);
  const fields = normalizeFields(options.fields);
  if (where) query = query.where(where);
  if (fields) query = query.field(fields);
  const order = String(options.orderByField || "").trim();
  if (order) query = query.orderBy(order, options.orderByDirection === "asc" ? "asc" : "desc");
  // Tie-break equal timestamps and give unordered queries a stable order.
  if (order !== "_id") query = query.orderBy("_id", "asc");
  let rows;
  try {
    const result = await query.skip(offset).limit(count).get();
    rows = result.data || [];
  } catch (error) {
    if (!isCollectionNotFoundError(error)) throw error;
    rows = [];
  }
  const items = [];
  let bytes = 2;
  for (const row of rows) {
    const rowBytes = Buffer.byteLength(JSON.stringify(row), "utf8") + 1;
    if (bytes + rowBytes > PAGE_BYTE_BUDGET) {
      if (!items.length) {
        const error = new Error("单条记录过大，请缩小查询字段或移除记录中的超大内嵌数据");
        error.code = "RECORD_TOO_LARGE";
        throw error;
      }
      break;
    }
    items.push(row);
    bytes += rowBytes;
  }
  const nextOffset = offset + items.length;
  return {
    items,
    nextOffset,
    hasMore: (!limit || nextOffset < limit) && (items.length < rows.length || rows.length === count)
  };
}

async function getDoc(collectionName, docId) {
  if (!docId) {
    return null;
  }
  try {
    const res = await db.collection(collectionName).doc(docId).get();
    return res.data || null;
  } catch (error) {
    if (isCollectionNotFoundError(error)) return null;
    throw error;
  }
}

async function requireRequester(openid) {
  const user = await getUserByOpenId(openid);
  if (!user) {
    return fail("AUTH_MISMATCH", "登录态已失效，请重新登录");
  }
  return user;
}

function canReadCollection(collectionName, requester, where = null) {
  if (collectionName === PRODUCTS_COLLECTION) {
    return !!requester;
  }
  if (collectionName === SHOP_CHANNELS_COLLECTION) {
    return !!requester;
  }
  if (collectionName === SETTLEMENT_RECORDS_COLLECTION) {
    return isAdmin(requester) || !!(where && String(where.userId || "").trim() === String(requester._id || "").trim());
  }
  if (collectionName === IP_GROUPS_COLLECTION) {
    return canManageProducts(requester);
  }
  if (isExpenseCollection(collectionName) || collectionName === OPERATION_LOGS_COLLECTION) {
    return isAdmin(requester);
  }
  return false;
}

function canWriteCollection(collectionName, requester) {
  if (collectionName === PRODUCTS_COLLECTION) {
    return canManageProducts(requester);
  }
  if (collectionName === SHOP_CHANNELS_COLLECTION) {
    return isAdmin(requester);
  }
  if (collectionName === SETTLEMENT_RECORDS_COLLECTION) {
    return isAdmin(requester);
  }
  if (isExpenseCollection(collectionName) || collectionName === OPERATION_LOGS_COLLECTION || collectionName === IP_GROUPS_COLLECTION) {
    return isAdmin(requester);
  }
  return false;
}

async function handleFetchAll(options, requester) {
  const { collectionName, where } = options;
  const publicRead = !requester && collectionName === PRODUCTS_COLLECTION;
  const legacyConsumerProductRead = collectionName === PRODUCTS_COLLECTION
    && options.paginated !== true
    && !options.fields
    && (!requester || !canManageProducts(requester));
  const legacyManagedProductRead = collectionName === PRODUCTS_COLLECTION
    && options.paginated !== true
    && !options.fields
    && canManageProducts(requester);
  if (!publicRead && !canReadCollection(collectionName, requester, where)) {
    return fail("FORBIDDEN", "暂无数据读取权限");
  }
  const queryOptions = {
    ...options,
    where: (publicRead || legacyConsumerProductRead) ? { ...(where || {}), status: "up" } : where,
    fields: legacyConsumerProductRead
      ? LEGACY_PUBLIC_PRODUCT_FIELDS
      : (legacyManagedProductRead ? LEGACY_MANAGED_PRODUCT_FIELDS : options.fields)
  };
  // Keep the old response contract until the updated mini-program is released.
  let result;
  if (options.paginated === true) {
    result = await queryPage(collectionName, queryOptions);
  } else {
    let items = await queryAll(collectionName, queryOptions);
    if (legacyManagedProductRead) {
      items = await fillLegacyPendingBatches(items);
    }
    result = {
      items: (legacyConsumerProductRead || legacyManagedProductRead)
        ? compactLegacyProductItems(items)
        : items
    };
  }
  return ok({ ...result, requesterRole: publicRead ? "public" : requester.role || "unknown" });
}

async function handleGetDocById({ collectionName, docId }, requester) {
  const item = await getDoc(collectionName, String(docId || "").trim());
  if (!item) {
    return ok({ item: null });
  }

  if (!requester && collectionName === PRODUCTS_COLLECTION) {
    return ok({ item: item.status === "up" ? item : null });
  }

  if (collectionName === SETTLEMENT_RECORDS_COLLECTION) {
    if (!isAdmin(requester) && String(item.userId || "").trim() !== String(requester._id || "").trim()) {
      return fail("FORBIDDEN", "暂无数据读取权限");
    }
    return ok({ item });
  }

  if (!canReadCollection(collectionName, requester, null)) {
    return fail("FORBIDDEN", "暂无数据读取权限");
  }
  return ok({ item });
}

async function handleAddDoc({ collectionName, data }, requester) {
  if (!canWriteCollection(collectionName, requester)) {
    return fail("FORBIDDEN", "暂无数据写入权限");
  }
  const payload = normalizeWritePayload(data && typeof data === "object" ? data : {});
  const res = await db.collection(collectionName).add({ data: payload });
  return ok({
    item: {
      ...payload,
      _id: res._id
    }
  });
}

async function handleUpdateDocById({ collectionName, docId, data }, requester) {
  if (!canWriteCollection(collectionName, requester)) {
    return fail("FORBIDDEN", "暂无数据写入权限");
  }
  const normalizedDocId = String(docId || "").trim();
  if (!normalizedDocId) {
    return fail("INVALID_PARAMS", "缺少文档 ID");
  }
  const current = await getDoc(collectionName, normalizedDocId);
  if (!current) {
    return ok({ item: null });
  }
  const payload = normalizeWritePayload(data && typeof data === "object" ? data : {});
  await db.collection(collectionName).doc(normalizedDocId).update({ data: payload });
  return ok({
    item: {
      ...current,
      ...payload,
      _id: normalizedDocId
    }
  });
}

async function handleBulkUpdateDocs({ collectionName, updates }, requester) {
  if (!canWriteCollection(collectionName, requester)) {
    return fail("FORBIDDEN", "暂无数据写入权限");
  }

  const list = Array.isArray(updates) ? updates : [];
  if (!list.length) {
    return ok({ items: [] });
  }

  const results = await Promise.all(list.map(async (updateItem) => {
    const normalizedDocId = String(updateItem && updateItem.docId || "").trim();
    if (!normalizedDocId) {
      return null;
    }

    const current = await getDoc(collectionName, normalizedDocId);
    if (!current) {
      return null;
    }

    const payload = updateItem && updateItem.data && typeof updateItem.data === "object"
      ? normalizeWritePayload(updateItem.data)
      : {};

    await db.collection(collectionName).doc(normalizedDocId).update({ data: payload });
    return {
      ...current,
      ...payload,
      _id: normalizedDocId
    };
  }));

  return ok({ items: results.filter(Boolean) });
}

async function handleRemoveDocById({ collectionName, docId }, requester) {
  if (!canWriteCollection(collectionName, requester)) {
    return fail("FORBIDDEN", "暂无数据删除权限");
  }
  const normalizedDocId = String(docId || "").trim();
  if (!normalizedDocId) {
    return fail("INVALID_PARAMS", "缺少文档 ID");
  }
  await db.collection(collectionName).doc(normalizedDocId).remove();
  return ok({ removed: true });
}

exports.main = async (event) => {
  const { OPENID } = cloud.getWXContext();
  const action = String((event && event.action) || "").trim();
  const collectionName = String((event && event.collectionName) || "").trim();

  try {
    let requester = null;
    const adminSessionToken = String((event && event.adminSessionToken) || "").trim();

    if (adminSessionToken) {
      requester = await getAdminBySessionToken(adminSessionToken);
      if (!requester) {
        return fail("ADMIN_SESSION_EXPIRED", "管理员登录态已失效，请重新登录");
      }
    } else if (OPENID) {
      const currentUser = await getUserByOpenId(OPENID);
      if (currentUser) {
        requester = currentUser;
      } else if (!isPublicProductRead(action, collectionName)) {
        return fail("AUTH_MISMATCH", "登录态已失效，请重新登录");
      }
    } else if (!isPublicProductRead(action, collectionName)) {
      return fail("AUTH_MISMATCH", "登录态已失效，请重新登录");
    }

    if (action === "fetchAll") {
      return await handleFetchAll(event, requester);
    }
    if (action === "fetchCopyProducts") {
      return await handleFetchCopyProducts(event, requester);
    }
    if (action === "getDocById") {
      return await handleGetDocById(event, requester);
    }
    if (action === "addDoc") {
      return await handleAddDoc(event, requester);
    }
    if (action === "updateDocById") {
      return await handleUpdateDocById(event, requester);
    }
    if (action === "bulkUpdateDocs") {
      return await handleBulkUpdateDocs(event, requester);
    }
    if (action === "removeDocById") {
      return await handleRemoveDocById(event, requester);
    }

    return fail("UNKNOWN_ACTION", "未知数据操作");
  } catch (error) {
    console.error("dataAccess cloud function error:", error);
    if (isCollectionNotFoundError(error)) {
      return fail("COLLECTION_NOT_FOUND", "数据集合尚未创建");
    }
    return fail(error.code === "RECORD_TOO_LARGE" ? error.code : "INTERNAL_ERROR", extractServerErrorMessage(error));
  }
};
