const SESSION_KEYS = {
  userId: "currentUserId",
  account: "currentUserAccount",
  role: "currentUserRole",
  profilePending: "currentUserProfilePending",
  adminSessionToken: "currentAdminSessionToken",
  adminSessionExpiresAt: "currentAdminSessionExpiresAt"
};

function normalizeExpiresAt(value) {
  if (!value) return "";
  if (typeof value === "string" || typeof value === "number") return value;
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "object") {
    return value.$date || value.date || value.iso || value.value
      || (value._seconds ? Number(value._seconds) * 1000 : "");
  }
  return "";
}

function setSession({ userId, account, role, profilePending = false, adminSessionToken = "", adminSessionExpiresAt = "" }) {
  wx.setStorageSync(SESSION_KEYS.userId, userId);
  wx.setStorageSync(SESSION_KEYS.account, account);
  wx.setStorageSync(SESSION_KEYS.role, role);
  if (profilePending) {
    wx.setStorageSync(SESSION_KEYS.profilePending, true);
  } else {
    wx.removeStorageSync(SESSION_KEYS.profilePending);
  }
  if (role === "admin" && adminSessionToken) {
    wx.setStorageSync(SESSION_KEYS.adminSessionToken, adminSessionToken);
    wx.setStorageSync(SESSION_KEYS.adminSessionExpiresAt, normalizeExpiresAt(adminSessionExpiresAt));
  } else {
    wx.removeStorageSync(SESSION_KEYS.adminSessionToken);
    wx.removeStorageSync(SESSION_KEYS.adminSessionExpiresAt);
  }
}

function getSession() {
  const userId = wx.getStorageSync(SESSION_KEYS.userId);
  const account = wx.getStorageSync(SESSION_KEYS.account);
  const role = wx.getStorageSync(SESSION_KEYS.role);

  if (!userId || !account || !role) {
    return null;
  }

  const adminSessionToken = role === "admin" ? wx.getStorageSync(SESSION_KEYS.adminSessionToken) : "";
  const storedAdminSessionExpiresAt = role === "admin" ? wx.getStorageSync(SESSION_KEYS.adminSessionExpiresAt) : "";
  const adminSessionExpiresAt = normalizeExpiresAt(storedAdminSessionExpiresAt);
  if (role === "admin" && adminSessionExpiresAt) {
    const expiresAt = new Date(adminSessionExpiresAt).getTime();
    if (!Number.isNaN(expiresAt) && expiresAt <= Date.now()) {
      clearSession();
      return null;
    }
  }

  return {
    userId,
    account,
    role,
    adminSessionToken,
    adminSessionExpiresAt,
    legacyAdminSession: role === "admin" && !adminSessionToken,
    profilePending: wx.getStorageSync(SESSION_KEYS.profilePending) === true
  };
}

function clearSession() {
  wx.removeStorageSync(SESSION_KEYS.userId);
  wx.removeStorageSync(SESSION_KEYS.account);
  wx.removeStorageSync(SESSION_KEYS.role);
  wx.removeStorageSync(SESSION_KEYS.profilePending);
  wx.removeStorageSync(SESSION_KEYS.adminSessionToken);
  wx.removeStorageSync(SESSION_KEYS.adminSessionExpiresAt);
}

function getHomePathByRole(role) {
  if (role === "admin") {
    return "/admin/pages/stats/stats";
  }
  return "/user/pages/goods/list/list";
}

module.exports = {
  SESSION_KEYS,
  setSession,
  getSession,
  clearSession,
  getHomePathByRole
};
