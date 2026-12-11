const session = require("./session");
const runtimeConfig = require("./runtimeConfig");
const localApi = require("./localApi");

let redirectingExpiredAdminSession = false;

function redirectExpiredAdminSession(error) {
  const code = String((error && error.code) || "");
  if (!["ADMIN_SESSION_EXPIRED", "AUTH_MISMATCH"].includes(code)) {
    return false;
  }
  if (redirectingExpiredAdminSession) return true;
  const currentSession = session.getSession();
  if (!currentSession || currentSession.role !== "admin") return false;
  session.clearSession();
  redirectingExpiredAdminSession = true;
  wx.reLaunch({
    url: "/auth/pages/entry/entry",
    complete: () => {
      wx.showToast({ title: "登录已过期，请重新登录", icon: "none" });
      setTimeout(() => { redirectingExpiredAdminSession = false; }, 1000);
    }
  });
  return true;
}

function extractErrorMessage(error, fallback = "数据服务调用失败") {
  const message = String((error && (error.errMsg || error.message)) || "").trim();
  if (!message) {
    return fallback;
  }
  if (/FunctionName parameter could not be found|function not found|does not exist/i.test(message)) {
    return "云函数未部署，请先上传 dataAccess 云函数";
  }
  if (Number(error && error.errCode) === -501000 || /errCode:\s*-501000/i.test(message)) {
    return "数据服务暂时不可用，请更新云函数后重试";
  }
  if (/permission|auth|denied/i.test(message)) {
    return "暂无数据权限，请重新登录后重试";
  }
  if (/network|timeout|fail/i.test(message)) {
    return "网络异常，请稍后重试";
  }
  return fallback;
}

async function invoke(action, data = {}) {
  if (runtimeConfig.mode === "local") return localApi.request("/data", { action, ...data });
  try {
    const currentSession = session.getSession();
    const adminSessionToken = currentSession && currentSession.role === "admin"
      ? currentSession.adminSessionToken
      : "";
    const res = await wx.cloud.callFunction({
      name: "dataAccess",
      data: {
        action,
        ...(adminSessionToken ? { adminSessionToken } : {}),
        ...data
      }
    });
    const result = res && res.result ? res.result : null;
    if (!result || result.ok !== true) {
      const error = new Error(result && result.message ? result.message : "数据服务调用失败");
      error.code = result && result.code ? result.code : "DATA_FUNCTION_FAILED";
      error.sessionRedirected = redirectExpiredAdminSession(error);
      throw error;
    }
    return result;
  } catch (error) {
    if (!error.userMessage) {
      error.userMessage = extractErrorMessage(error);
    }
    throw error;
  }
}

async function fetchAll(collectionName, options = {}) {
  const items = [];
  let offset = 0;
  let result;
  do {
    result = await invoke("fetchAll", {
      collectionName,
      where: options.where || null,
      orderByField: options.orderByField || "",
      orderByDirection: options.orderByDirection || "desc",
      limit: Number.isInteger(options.limit) && options.limit > 0 ? options.limit : 0,
      fields: options.fields && typeof options.fields === "object" ? options.fields : null,
      paginated: true,
      pageSize: Number.isInteger(options.pageSize) && options.pageSize > 0
        ? Math.min(options.pageSize, 100)
        : 100,
      offset
    });
    const page = Array.isArray(result.items) ? result.items : [];
    if (result.hasMore === true && (!page.length || result.nextOffset !== offset + page.length)) {
      throw new Error("数据分页异常，请刷新后重试");
    }
    items.push(...page);
    offset += page.length;
  } while (result.hasMore === true);
  if (collectionName === "products" && !options.where) {
    console.info("[dataAccess] products fetched", {
      count: items.length,
      requesterRole: result.requesterRole || "unknown"
    });
  }
  return resolveProductImages(collectionName, items);
}

// 首屏只需要一页数据时不要为了得到结果把整个集合分页拉完。
async function fetchPage(collectionName, options = {}) {
  const result = await invoke("fetchAll", {
    collectionName,
    where: options.where || null,
    orderByField: options.orderByField || "",
    orderByDirection: options.orderByDirection || "desc",
    limit: Number.isInteger(options.limit) && options.limit > 0 ? options.limit : 0,
    fields: options.fields && typeof options.fields === "object" ? options.fields : null,
    paginated: true,
    pageSize: Number.isInteger(options.pageSize) && options.pageSize > 0 ? Math.min(options.pageSize, 100) : 30,
    offset: Number.isInteger(options.offset) && options.offset >= 0 ? options.offset : 0
  });
  const items = Array.isArray(result.items) ? result.items : [];
  return {
    items: await resolveProductImages(collectionName, items),
    hasMore: result.hasMore === true,
    nextOffset: Number.isInteger(result.nextOffset) ? result.nextOffset : 0
  };
}

async function fetchCopyProducts(options = {}) {
  const result = await invoke("fetchCopyProducts", {
    collectionName: "products",
    offset: Number.isInteger(options.offset) ? options.offset : 0,
    pageSize: Number.isInteger(options.pageSize) ? options.pageSize : 20,
    keyword: String(options.keyword || "").trim()
  });
  const payload = Array.isArray(result) ? { items: result } : (result || {});
  return {
    items: Array.isArray(payload.items) ? payload.items : [],
    hasMore: payload.hasMore === true,
    nextOffset: Number.isInteger(payload.nextOffset) ? payload.nextOffset : 0,
    total: Number.isInteger(payload.total) ? payload.total : 0
  };
}

async function resolveProductImages(collectionName, items) {
  if (runtimeConfig.mode === "local" || collectionName !== "products" || !Array.isArray(items) || !items.length || !wx.cloud) return items;
  const cloudIds = [...new Set(items.flatMap((item) => {
    const images = Array.isArray(item.images) ? item.images : [];
    return images.filter((image) => typeof image === "string" && image.startsWith("cloud://"));
  }))].slice(0, 100);
  if (!cloudIds.length) return items;
  const tempUrlMap = {};
  try {
    const batches = [];
    for (let i = 0; i < cloudIds.length; i += 50) batches.push(cloudIds.slice(i, i + 50));
    const results = await Promise.all(batches.map((fileList) => wx.cloud.getTempFileURL({ fileList })));
    results.forEach((result) => {
      (result.fileList || []).forEach((file) => {
        if (file.status === 0 && file.tempFileURL) tempUrlMap[file.fileID] = file.tempFileURL;
      });
    });
  } catch (error) {
    console.warn("线上图片暂时无法读取，继续展示本地商品数据", error);
    return items;
  }
  return items.map((item) => ({
    ...item,
    images: Array.isArray(item.images) ? item.images.map((image) => tempUrlMap[image] || image) : item.images,
    coverImage: tempUrlMap[item.coverImage] || item.coverImage,
    image: tempUrlMap[item.image] || item.image,
    imageUrl: tempUrlMap[item.imageUrl] || item.imageUrl
  }));
}

async function bulkUpdateDocs(collectionName, updates) {
  const result = await invoke("bulkUpdateDocs", {
    collectionName,
    updates: Array.isArray(updates) ? updates : []
  });
  return result.items || [];
}

async function getDocById(collectionName, docId) {
  const result = await invoke("getDocById", {
    collectionName,
    docId
  });
  const items = await resolveProductImages(collectionName, result.item ? [result.item] : []);
  return items[0] || null;
}

async function addDoc(collectionName, data) {
  const result = await invoke("addDoc", {
    collectionName,
    data
  });
  return result.item || null;
}

async function updateDocById(collectionName, docId, data) {
  const result = await invoke("updateDocById", {
    collectionName,
    docId,
    data
  });
  return result.item || null;
}

async function removeDocById(collectionName, docId) {
  const result = await invoke("removeDocById", {
    collectionName,
    docId
  });
  return result.removed === true;
}

module.exports = {
  addDoc,
  bulkUpdateDocs,
  fetchAll,
  fetchPage,
  fetchCopyProducts,
  getDocById,
  removeDocById,
  updateDocById
};
