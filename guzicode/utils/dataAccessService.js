const session = require("./session");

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
  if (/permission|auth|denied/i.test(message)) {
    return "暂无数据权限，请重新登录后重试";
  }
  if (/network|timeout|fail/i.test(message)) {
    return "网络异常，请稍后重试";
  }
  return fallback;
}

async function invoke(action, data = {}) {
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
  const result = await invoke("fetchAll", {
    collectionName,
    where: options.where || null,
    orderByField: options.orderByField || "",
    orderByDirection: options.orderByDirection || "desc",
    limit: Number.isInteger(options.limit) && options.limit > 0 ? options.limit : 0,
    fields: options.fields && typeof options.fields === "object" ? options.fields : null
  });
  const items = Array.isArray(result.items) ? result.items : [];
  if (collectionName === "products" && !options.where) {
    console.info("[dataAccess] products fetched", {
      count: items.length,
      requesterRole: result.requesterRole || "unknown"
    });
  }
  return items;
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
  return result.item || null;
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
  getDocById,
  removeDocById,
  updateDocById
};
