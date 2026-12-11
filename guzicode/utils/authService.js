const session = require("./session");
const runtimeConfig = require("./runtimeConfig");
const localApi = require("./localApi");

function extractErrorMessage(error, fallback = "操作失败，请稍后重试") {
  const message = String((error && (error.errMsg || error.message)) || "").trim();
  if (!message) {
    return fallback;
  }
  if (/FunctionName parameter could not be found|function not found|does not exist/i.test(message)) {
    return "云函数未部署，请先上传 auth 云函数";
  }
  if (/permission|auth|denied/i.test(message)) {
    return "暂无操作权限，请联系管理员";
  }
  if (/network|timeout|fail/i.test(message)) {
    return "网络异常，请稍后重试";
  }
  return message;
}

async function invokeAuth(action, data = {}) {
  if (runtimeConfig.mode === "local") return localApi.request("/auth", { action, ...data });
  try {
    const currentSession = session.getSession();
    const adminSessionToken = currentSession && currentSession.role === "admin"
      ? currentSession.adminSessionToken
      : "";
    const res = await wx.cloud.callFunction({
      name: "auth",
      data: {
        action,
        ...(adminSessionToken ? { adminSessionToken } : {}),
        ...data
      }
    });
    const result = res && res.result ? res.result : null;
    if (!result || result.ok !== true) {
      const error = new Error(result && result.message ? result.message : "认证服务调用失败");
      error.code = result && result.code ? result.code : "AUTH_FUNCTION_FAILED";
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

async function login(account, password) {
  const result = await invokeAuth("login", { account, password });
  return {
    ...result.user,
    adminSessionToken: result.adminSessionToken || "",
    adminSessionExpiresAt: result.adminSessionExpiresAt || ""
  };
}

async function wechatLogin() {
  const result = await invokeAuth("wechatLogin");
  return {
    user: result.user,
    isNewUser: result.isNewUser === true,
    needsProfile: result.needsProfile === true
  };
}

async function register(account, password) {
  const result = await invokeAuth("register", { account, password });
  return result.user;
}

async function updateProfile(userId, nickname, avatarUrl) {
  const result = await invokeAuth("updateProfile", { userId, nickname, avatarUrl });
  return result.user;
}

async function changePassword(userId, oldPassword, newPassword) {
  await invokeAuth("changePassword", { userId, oldPassword, newPassword });
}

async function setPassword(userId, newPassword) {
  await invokeAuth("setPassword", { userId, newPassword });
}

async function adminResetPassword(requesterUserId, targetUserId, nextPassword = "123456") {
  await invokeAuth("adminResetPassword", {
    requesterUserId,
    targetUserId,
    nextPassword
  });
}

async function adminLogout() {
  await invokeAuth("adminLogout");
}

module.exports = {
  adminLogout,
  adminResetPassword,
  changePassword,
  login,
  register,
  setPassword,
  updateProfile,
  wechatLogin
};
