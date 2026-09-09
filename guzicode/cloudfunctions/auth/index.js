const cloud = require("wx-server-sdk");
const crypto = require("crypto");

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });

const db = cloud.database();
const command = db.command;
const USERS_COLLECTION = "users";
const RETIRED_USER_IDS_COLLECTION = "retired_user_ids";
const ADMIN_SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;

function normalizePasswordInput(password) {
  return String(password == null ? "" : password);
}

function hashPassword(password) {
  return normalizePasswordInput(password);
}

function verifyPassword(plainPassword, storedPassword) {
  const plain = normalizePasswordInput(plainPassword);
  const stored = normalizePasswordInput(storedPassword);
  return !!stored && stored === plain;
}

function hashSessionToken(token) {
  return crypto.createHash("sha256").update(String(token || "")).digest("hex");
}

async function issueAdminSession(user) {
  const token = crypto.randomBytes(32).toString("hex");
  const expiresAt = new Date(Date.now() + ADMIN_SESSION_TTL_MS);
  const updateData = {
    adminSessionTokenHash: hashSessionToken(token),
    adminSessionExpiresAt: expiresAt,
    lastLoginAt: new Date(),
    updatedAt: new Date(),
    openid: command.remove(),
    _openid: command.remove()
  };
  await db.collection(USERS_COLLECTION).doc(user._id).update({ data: updateData });
  return { token, expiresAt, updateData };
}

function ok(extra = {}) {
  return { ok: true, ...extra };
}

function fail(code, message) {
  return { ok: false, code, message };
}

async function getUserByAccount(account) {
  const res = await db.collection(USERS_COLLECTION).where({ account }).limit(1).get();
  return (res.data || [])[0] || null;
}

async function getUserByPublicId(publicId) {
  const normalizedPublicId = String(publicId || "").trim();
  if (!normalizedPublicId) {
    return null;
  }
  const res = await db.collection(USERS_COLLECTION).where({ publicId: normalizedPublicId }).limit(1).get();
  return (res.data || [])[0] || null;
}

async function isPublicIdRetired(publicId) {
  const normalizedPublicId = String(publicId || "").trim();
  if (!normalizedPublicId) return false;
  const res = await db.collection(RETIRED_USER_IDS_COLLECTION).where({ publicId: normalizedPublicId }).limit(1).get();
  return (res.data || []).length > 0;
}

async function generatePublicId() {
  for (let attempt = 0; attempt < 30; attempt += 1) {
    const candidate = String(crypto.randomInt(10000000, 100000000));
    if (!await getUserByPublicId(candidate) && !await isPublicIdRetired(candidate)) {
      return candidate;
    }
  }
  throw new Error("PUBLIC_ID_GENERATION_EXHAUSTED");
}

async function ensurePublicId(user) {
  if (!user || user.publicId) {
    return user;
  }
  const publicId = await generatePublicId();
  await db.collection(USERS_COLLECTION).doc(user._id).update({
    data: { publicId, updatedAt: new Date() }
  });
  return { ...user, publicId };
}

function normalizeNicknameKey(nickname) {
  const normalizedNickname = String(nickname || "").trim();
  if (!normalizedNickname) {
    return "";
  }
  return normalizedNickname.toLowerCase();
}

async function getUserByNicknameKey(nickname) {
  const nicknameKey = normalizeNicknameKey(nickname);
  if (!nicknameKey) {
    return null;
  }
  const res = await db.collection(USERS_COLLECTION).where({ nicknameKey }).limit(1).get();
  return (res.data || [])[0] || null;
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
  const legacyRes = await db.collection(USERS_COLLECTION).where({ _openid: openid }).limit(1).get();
  return (legacyRes.data || [])[0] || null;
}

async function getUserById(userId) {
  if (!userId) {
    return null;
  }
  const res = await db.collection(USERS_COLLECTION).doc(userId).get();
  return res.data || null;
}

async function queryAllUsers(whereBuilder = null) {
  const list = [];
  const pageSize = 100;
  let skip = 0;

  while (true) {
    let query = db.collection(USERS_COLLECTION);
    if (typeof whereBuilder === "function") {
      query = whereBuilder(query);
    }
    const res = await query.skip(skip).limit(pageSize).get();
    const rows = res.data || [];
    list.push(...rows);
    if (rows.length < pageSize) {
      break;
    }
    skip += pageSize;
  }

  return list;
}

async function findUserByNicknameConflict(nickname, options = {}) {
  const nicknameKey = normalizeNicknameKey(nickname);
  if (!nicknameKey) {
    return null;
  }

  const exactMatch = await db.collection(USERS_COLLECTION).where({ nicknameKey }).limit(1).get();
  const exactUser = (exactMatch.data || [])[0] || null;
  if (exactUser && exactUser._id !== options.excludeUserId) {
    return exactUser;
  }

  // Transitional fallback for legacy rows that do not have nicknameKey backfilled yet.
  const legacyUsers = await queryAllUsers((query) => query.where({ nicknameKey: command.exists(false) }));
  const legacyMatch = legacyUsers.find((item) => {
    if (!item || item._id === options.excludeUserId) {
      return false;
    }
    return normalizeNicknameKey(item.nickname) === nicknameKey;
  });
  if (legacyMatch) {
    return legacyMatch;
  }

  const nullKeyUsers = await queryAllUsers((query) => query.where({ nicknameKey: null }));
  const nullKeyMatch = nullKeyUsers.find((item) => {
    if (!item || item._id === options.excludeUserId) {
      return false;
    }
    return normalizeNicknameKey(item.nickname) === nicknameKey;
  });
  return nullKeyMatch || null;
}

function sanitizeUser(user, options = {}) {
  if (!user) {
    return null;
  }
  const sanitized = {
    _id: user._id,
    publicId: user.publicId || "",
    account: user.account,
    role: user.role,
    nickname: user.nickname || "",
    status: user.status || "active",
    isAgentEnabled: !!user.isAgentEnabled,
    profileCompleted: user.profileCompleted !== false,
    hasPassword: user.passwordSet !== false && !!user.password,
    isWechatBound: user.role === "admin" ? false : !!(user.openid || user._openid)
  };
  if (options.includeProfile === true) {
    sanitized.avatarUrl = user.avatarUrl || "";
    sanitized.contactWechat = user.contactWechat || "";
    sanitized.contactMobile = user.contactMobile || "";
    sanitized.platformRate = user.platformRate == null ? null : Number(user.platformRate);
    sanitized.commissionRate = user.commissionRate == null ? null : Number(user.commissionRate);
    sanitized.lastLoginAt = user.lastLoginAt || null;
    sanitized.createdAt = user.createdAt || null;
    sanitized.updatedAt = user.updatedAt || null;
  }
  if (options.includePassword === true) {
    sanitized.password = user.password || "";
  }
  return sanitized;
}

async function requireRequester(openid) {
  if (!openid) {
    return null;
  }
  return getUserByOpenId(openid);
}

async function requireAdmin(adminSessionToken) {
  const tokenHash = hashSessionToken(adminSessionToken);
  if (!adminSessionToken || !tokenHash) {
    return fail("AUTH_MISMATCH", "管理员登录态已失效，请重新登录");
  }
  const res = await db.collection(USERS_COLLECTION).where({
    role: "admin",
    adminSessionTokenHash: tokenHash
  }).limit(1).get();
  const requester = (res.data || [])[0] || null;
  if (!requester) {
    return fail("AUTH_MISMATCH", "管理员登录态已失效，请重新登录");
  }
  if (requester.role !== "admin") {
    return fail("FORBIDDEN", "仅管理员可执行此操作");
  }
  const expiresAt = new Date(requester.adminSessionExpiresAt || 0).getTime();
  if (!expiresAt || expiresAt <= Date.now()) {
    return fail("ADMIN_SESSION_EXPIRED", "管理员登录态已过期，请重新登录");
  }
  return requester;
}

function validateNickname(value) {
  const nickname = String(value || "").trim();
  if (!nickname) {
    return "请输入昵称";
  }
  if (!/^[\u4e00-\u9fa5A-Za-z0-9]+$/.test(nickname)) {
    return "昵称仅支持中文、英文或数字";
  }
  if (nickname.length > 12) {
    return "昵称不能超过12个字";
  }
  return "";
}

function validateAccount(value, options = {}) {
  const account = String(value || "").trim();
  if (!account) {
    return "请输入账号";
  }

  if (options.allowAdmin === true && account === "admin") {
    return "";
  }

  if (!/^[A-Za-z\d]{6,20}$/.test(account)) {
    return "账号需为6-20位字母或数字";
  }

  return "";
}

async function handleLogin({ account, password }, openid) {
  const normalizedAccount = String(account || "").trim();
  const accountError = validateAccount(normalizedAccount, { allowAdmin: true });
  if (accountError) {
    return fail("INVALID_ACCOUNT", accountError);
  }

  let user = await getUserByAccount(normalizedAccount);
  if (!user) {
    return fail("ACCOUNT_NOT_FOUND", "账号不存在，请先注册");
  }
  if (user.status === "disabled") {
    return fail("ACCOUNT_DISABLED", "账号已被禁用，请联系管理员");
  }
  if (user.passwordSet === false || !user.password) {
    return fail("PASSWORD_NOT_SET", "该账号暂未设置密码，请使用微信登录");
  }
  
  if (!verifyPassword(password, user.password)) {
    return fail("PASSWORD_INCORRECT", "密码错误，请重新输入");
  }

  if (user.role === "admin") {
    const adminSession = await issueAdminSession(user);
    return ok({
      user: sanitizeUser({
        ...user,
        ...adminSession.updateData,
        openid: "",
        _openid: ""
      }),
      adminSessionToken: adminSession.token,
      adminSessionExpiresAt: adminSession.expiresAt
    });
  }

  if (openid && user.openid !== openid) {
    const boundUser = await getUserByOpenId(openid);
    if (boundUser && boundUser._id !== user._id) {
      return fail("WECHAT_ALREADY_BOUND", "当前微信已绑定其他账号");
    }
  }

  user = await ensurePublicId(user);
  const nextData = {
    lastLoginAt: new Date(),
    updatedAt: new Date()
  };
  if (openid && user.openid !== openid) {
    nextData.openid = openid;
  }

  await db.collection(USERS_COLLECTION).doc(user._id).update({ data: nextData });
  return ok({ user: sanitizeUser({ ...user, ...nextData }) });
}

async function handleWechatLogin(_, openid) {
  if (!openid) {
    return fail("WECHAT_IDENTITY_MISSING", "微信身份获取失败，请稍后重试");
  }

  let existingUser = await getUserByOpenId(openid);
  if (existingUser) {
    if (existingUser.role === "admin") {
      return fail("ADMIN_WECHAT_NOT_SUPPORTED", "管理员账号不支持微信登录或微信绑定");
    }
    if (existingUser.status === "disabled") {
      return fail("ACCOUNT_DISABLED", "账号已被禁用，请联系管理员");
    }

    existingUser = await ensurePublicId(existingUser);
    const nextData = {
      openid,
      lastLoginAt: new Date(),
      updatedAt: new Date()
    };
    await db.collection(USERS_COLLECTION).doc(existingUser._id).update({ data: nextData });
    const isLegacyWechatUser = /^wx[0-9a-f]{18}$/.test(String(existingUser.account || ""))
      && existingUser.profileCompleted == null;
    return ok({
      user: sanitizeUser({ ...existingUser, ...nextData }),
      isNewUser: false,
      needsProfile: existingUser.profileCompleted === false || isLegacyWechatUser
    });
  }

  const identityHash = crypto.createHash("sha256").update(openid).digest("hex");
  const publicId = await generatePublicId();
  const account = `gz${publicId}`;
  const accountConflict = await getUserByAccount(account);
  if (accountConflict) {
    return fail("WECHAT_ACCOUNT_CONFLICT", "微信账号初始化失败，请稍后重试");
  }

  let nickname = "";
  for (let offset = 0; offset <= 24; offset += 6) {
    const candidate = `微信用户${identityHash.slice(offset, offset + 6)}`;
    if (!await findUserByNicknameConflict(candidate)) {
      nickname = candidate;
      break;
    }
  }
  if (!nickname) {
    return fail("WECHAT_NICKNAME_CONFLICT", "微信账号初始化失败，请稍后重试");
  }

  const now = new Date();
  const userData = {
    publicId,
    account,
    nickname,
    nicknameKey: normalizeNicknameKey(nickname),
    password: "",
    passwordSet: false,
    role: "normal_user",
    isAgentEnabled: false,
    platformRate: null,
    commissionRate: null,
    contactWechat: "",
    contactMobile: "",
    avatarUrl: "",
    status: "active",
    profileCompleted: false,
    lastLoginAt: now,
    openid,
    createdAt: now,
    updatedAt: now
  };
  const res = await db.collection(USERS_COLLECTION).add({ data: userData });

  return ok({
    user: sanitizeUser({ _id: res._id, ...userData }),
    isNewUser: true,
    needsProfile: true
  });
}

async function handleRegister({ account, password }, openid) {
  const normalizedAccount = String(account || "").trim();
  const normalizedPassword = String(password || "");
  if (!normalizedAccount || !normalizedPassword) {
    return fail("INVALID_PARAMS", "账号或密码不能为空");
  }

  const accountError = validateAccount(normalizedAccount);
  if (accountError) {
    return fail("INVALID_ACCOUNT", accountError);
  }

  const existing = await getUserByAccount(normalizedAccount);
  if (existing) {
    return fail("ACCOUNT_EXISTS", "账号已存在，请更换账号");
  }
  if (openid) {
    const boundUser = await getUserByOpenId(openid);
    if (boundUser) {
      return fail("WECHAT_ALREADY_BOUND", "当前微信已绑定其他账号");
    }
  }

  const initialNickname = normalizedAccount;
  const initialNicknameKey = normalizeNicknameKey(initialNickname);
  const existingNicknameUser = await findUserByNicknameConflict(initialNickname);
  if (existingNicknameUser) {
    return fail("DEFAULT_NICKNAME_EXISTS", "该账号会作为初始昵称，已被占用，请更换账号");
  }

  const now = new Date();
  const publicId = await generatePublicId();
  const res = await db.collection(USERS_COLLECTION).add({
    data: {
      publicId,
      account: normalizedAccount,
      nickname: initialNickname,
      nicknameKey: initialNicknameKey,
      password: hashPassword(normalizedPassword),
      passwordSet: true,
      role: "normal_user",
      isAgentEnabled: false,
      platformRate: null,
      commissionRate: null,
      contactWechat: "",
      contactMobile: "",
      avatarUrl: "",
      status: "active",
      profileCompleted: false,
      lastLoginAt: null,
      openid: openid || "",
      createdAt: now,
      updatedAt: now
    }
  });

  return ok({
    user: {
      _id: res._id,
      publicId,
      account: normalizedAccount,
      role: "normal_user",
      nickname: initialNickname,
      status: "active",
      isAgentEnabled: false
    }
  });
}

async function handleUpdateProfile({ userId, nickname, avatarUrl }, openid) {
  const normalizedUserId = String(userId || "").trim();
  const user = await getUserById(normalizedUserId);
  if (!user) {
    return fail("USER_NOT_FOUND", "用户不存在");
  }
  if (!openid || user.openid !== openid) {
    return fail("AUTH_MISMATCH", "登录态已失效，请重新登录");
  }

  const nicknameError = validateNickname(nickname);
  if (nicknameError) {
    return fail("INVALID_NICKNAME", nicknameError);
  }

  const normalizedNickname = String(nickname || "").trim();
  const existingNicknameUser = await findUserByNicknameConflict(normalizedNickname, { excludeUserId: user._id });
  if (existingNicknameUser) {
    return fail("NICKNAME_EXISTS", "昵称已存在，请更换一个");
  }
  const nicknameKey = normalizeNicknameKey(normalizedNickname) || null;

  const nextAvatarUrl = String(avatarUrl || "").trim();
  await db.collection(USERS_COLLECTION).doc(user._id).update({
    data: {
      nickname: normalizedNickname,
      nicknameKey,
      avatarUrl: nextAvatarUrl,
      profileCompleted: true,
      updatedAt: new Date()
    }
  });

  return ok({
    user: sanitizeUser({
      ...user,
      nickname: normalizedNickname,
      nicknameKey,
      avatarUrl: nextAvatarUrl,
      profileCompleted: true
    }, { includeProfile: true })
  });
}

async function handleGetUserById({ userId, adminSessionToken }, openid) {
  const normalizedUserId = String(userId || "").trim();
  let targetUser = await getUserById(normalizedUserId);
  if (!targetUser) {
    return ok({ user: null });
  }

  const requester = await requireRequester(openid);
  const isSelf = !!requester && requester._id === targetUser._id;
  const admin = await requireAdmin(adminSessionToken);
  const isAdmin = !!admin && admin.ok !== false;

  if (!isSelf && !isAdmin) {
    return fail("FORBIDDEN", "暂无操作权限，请联系管理员");
  }

  targetUser = await ensurePublicId(targetUser);

  return ok({
    user: sanitizeUser(targetUser, { includeProfile: true })
  });
}

async function handleListConsignmentUsers({ adminSessionToken } = {}) {
  const admin = await requireAdmin(adminSessionToken);
  if (admin && admin.ok === false) {
    return admin;
  }

  const command = db.command;
  const rows = await queryAllUsers((query) => query.where(
    command.and([
      command.or([
        { role: "consignment_user" },
        { isAgentEnabled: true }
      ]),
      {
        status: command.neq("disabled")
      }
    ])
  ));

  return ok({
    users: rows
      .filter((item) => item.profileCompleted !== false)
      .map((item) => sanitizeUser(item, { includeProfile: true }))
      .map((item) => ({
        ...item,
        nickname: String(item.nickname || "").trim() || String(item.account || "").trim()
      }))
      .filter((item) => item.nickname)
  });
}

async function handleListUsers({ includePassword, includeIncomplete, adminSessionToken } = {}) {
  const admin = await requireAdmin(adminSessionToken);
  if (admin && admin.ok === false) {
    return admin;
  }

  const rows = await queryAllUsers();
  const rowsWithPublicId = await Promise.all(rows.map((item) => ensurePublicId(item)));
  return ok({
    users: rowsWithPublicId
      .filter((item) => item.role !== "admin")
      .filter((item) => includeIncomplete === true || item.profileCompleted !== false)
      .map((item) => sanitizeUser(item, {
        includeProfile: true,
        includePassword: includePassword === true
      }))
  });
}

async function handleAdminUpdateUserProfile({ userId, nickname, contactWechat, platformRate, adminSessionToken }) {
  const admin = await requireAdmin(adminSessionToken);
  if (admin && admin.ok === false) {
    return admin;
  }

  const normalizedUserId = String(userId || "").trim();
  const targetUser = await getUserById(normalizedUserId);
  if (!targetUser) {
    return fail("USER_NOT_FOUND", "用户不存在");
  }

  const nicknameError = validateNickname(nickname);
  if (nicknameError) {
    return fail("INVALID_NICKNAME", nicknameError);
  }

  const normalizedNickname = String(nickname || "").trim();
  const existingNicknameUser = await findUserByNicknameConflict(normalizedNickname, { excludeUserId: targetUser._id });
  if (existingNicknameUser) {
    return fail("NICKNAME_EXISTS", "昵称已存在，请更换一个");
  }
  const nicknameKey = normalizeNicknameKey(normalizedNickname) || null;

  const normalizedContactWechat = String(contactWechat || "").trim();
  const updateData = {
    nickname: normalizedNickname,
    nicknameKey,
    contactWechat: normalizedContactWechat,
    updatedAt: new Date()
  };

  if (targetUser.role === "consignment_user" || targetUser.isAgentEnabled) {
    const parsedRate = platformRate == null || platformRate === "" ? null : Number(platformRate);
    if (parsedRate != null && (!Number.isFinite(parsedRate) || parsedRate < 0 || parsedRate > 1)) {
      return fail("INVALID_PLATFORM_RATE", "抽成比例不合法");
    }
    updateData.platformRate = parsedRate;
  }

  await db.collection(USERS_COLLECTION).doc(targetUser._id).update({ data: updateData });
  return ok({
    user: sanitizeUser({
      ...targetUser,
      ...updateData
    }, { includeProfile: true })
  });
}

async function handleAdminToggleConsignPermission({ userId, enabled, adminSessionToken }) {
  const admin = await requireAdmin(adminSessionToken);
  if (admin && admin.ok === false) {
    return admin;
  }

  const normalizedUserId = String(userId || "").trim();
  const targetUser = await getUserById(normalizedUserId);
  if (!targetUser) {
    return fail("USER_NOT_FOUND", "用户不存在");
  }

  await db.collection(USERS_COLLECTION).doc(targetUser._id).update({
    data: {
      isAgentEnabled: !!enabled,
      updatedAt: new Date()
    }
  });

  return ok({
    user: sanitizeUser({
      ...targetUser,
      isAgentEnabled: !!enabled,
      updatedAt: new Date()
    }, { includeProfile: true })
  });
}

async function handleAdminDeleteUsers({ userIds, adminSessionToken }) {
  const admin = await requireAdmin(adminSessionToken);
  if (admin && admin.ok === false) {
    return admin;
  }

  const ids = Array.isArray(userIds)
    ? userIds.map((item) => String(item || "").trim()).filter(Boolean)
    : [];

  if (!ids.length) {
    return fail("INVALID_PARAMS", "请选择要删除的用户");
  }

  const targets = await Promise.all(ids.map((id) => getUserById(id)));
  const validTargets = await Promise.all(
    targets.filter(Boolean).filter((item) => item.role !== "admin").map((item) => ensurePublicId(item))
  );
  const now = new Date();
  await Promise.all(validTargets
    .filter((item) => item.publicId)
    .map((item) => db.collection(RETIRED_USER_IDS_COLLECTION).add({
      data: {
        publicId: item.publicId,
        originalUserId: item._id,
        retiredAt: now
      }
    })));
  await Promise.all(validTargets.map((item) => db.collection(USERS_COLLECTION).doc(item._id).remove()));

  return ok({
    deletedUserIds: validTargets.map((item) => item._id)
  });
}

async function handleChangePassword({ userId, oldPassword, newPassword }, openid) {
  const user = await getUserById(String(userId || "").trim());
  if (!user) {
    return fail("USER_NOT_FOUND", "用户不存在");
  }
  if (!openid || user.openid !== openid) {
    return fail("AUTH_MISMATCH", "登录态已失效，请重新登录");
  }
  if (user.passwordSet === false || !user.password) {
    return fail("PASSWORD_NOT_SET", "当前账号尚未设置密码");
  }
  
  if (!verifyPassword(oldPassword, user.password)) {
    return fail("PASSWORD_INCORRECT", "原密码错误，请重新输入");
  }

  const normalizedNewPassword = String(newPassword || "");
  if (!/^(?=.*[A-Za-z])(?=.*\d)[A-Za-z\d]{6,20}$/.test(normalizedNewPassword)) {
    return fail("INVALID_PASSWORD", "密码需为6-20位，且包含字母和数字");
  }

  await db.collection(USERS_COLLECTION).doc(user._id).update({
    data: {
      password: hashPassword(normalizedNewPassword),
      passwordSet: true,
      updatedAt: new Date()
    }
  });

  return ok();
}

async function handleSetPassword({ userId, newPassword }, openid) {
  const user = await getUserById(String(userId || "").trim());
  if (!user) {
    return fail("USER_NOT_FOUND", "用户不存在");
  }
  if (!openid || user.openid !== openid) {
    return fail("AUTH_MISMATCH", "登录态已失效，请重新登录");
  }
  if (user.passwordSet !== false && user.password) {
    return fail("PASSWORD_ALREADY_SET", "当前账号已设置密码，请使用修改密码");
  }
  const normalizedPassword = String(newPassword || "");
  if (!/^(?=.*[A-Za-z])(?=.*\d)[A-Za-z\d]{6,20}$/.test(normalizedPassword)) {
    return fail("INVALID_PASSWORD", "密码需为6-20位，且包含字母和数字");
  }
  await db.collection(USERS_COLLECTION).doc(user._id).update({
    data: {
      password: hashPassword(normalizedPassword),
      passwordSet: true,
      updatedAt: new Date()
    }
  });
  return ok();
}

async function handleAdminResetPassword({ targetUserId, nextPassword, adminSessionToken }) {
  const requester = await requireAdmin(adminSessionToken);
  if (requester && requester.ok === false) {
    return requester;
  }

  const target = await getUserById(String(targetUserId || "").trim());
  if (!target) {
    return fail("TARGET_NOT_FOUND", "目标用户不存在");
  }

  await db.collection(USERS_COLLECTION).doc(target._id).update({
    data: {
      password: hashPassword(String(nextPassword || "123456")),
      passwordSet: true,
      updatedAt: new Date()
    }
  });

  return ok();
}

async function handleAdminUnbindWechat({ userId, reason, adminSessionToken }) {
  const admin = await requireAdmin(adminSessionToken);
  if (admin && admin.ok === false) {
    return admin;
  }

  const targetUser = await getUserById(String(userId || "").trim());
  if (!targetUser) {
    return fail("USER_NOT_FOUND", "用户不存在");
  }
  if (targetUser.role === "admin") {
    return fail("ADMIN_WECHAT_NOT_SUPPORTED", "管理员账号不支持微信绑定操作");
  }
  if (!(targetUser.openid || targetUser._openid)) {
    return fail("WECHAT_NOT_BOUND", "当前用户未绑定微信");
  }
  if (targetUser.passwordSet === false || !targetUser.password) {
    return fail("PASSWORD_NOT_SET", "该用户尚未设置登录密码，解绑后将无法登录");
  }

  const normalizedReason = String(reason || "").trim();
  if (!normalizedReason) {
    return fail("UNBIND_REASON_REQUIRED", "请输入解除绑定原因");
  }
  if (normalizedReason.length > 100) {
    return fail("UNBIND_REASON_TOO_LONG", "解除绑定原因不能超过100字");
  }

  const nextAuthVersion = Number(targetUser.authVersion || 0) + 1;
  const updatedAt = new Date();
  await db.collection(USERS_COLLECTION).doc(targetUser._id).update({
    data: {
      openid: command.remove(),
      _openid: command.remove(),
      authVersion: nextAuthVersion,
      updatedAt
    }
  });

  return ok({
    user: sanitizeUser({
      ...targetUser,
      openid: "",
      _openid: "",
      authVersion: nextAuthVersion,
      updatedAt
    }, { includeProfile: true })
  });
}

async function handleAdminLogout({ adminSessionToken }) {
  const admin = await requireAdmin(adminSessionToken);
  if (admin && admin.ok === false) {
    return admin;
  }
  await db.collection(USERS_COLLECTION).doc(admin._id).update({
    data: {
      adminSessionTokenHash: command.remove(),
      adminSessionExpiresAt: command.remove(),
      updatedAt: new Date()
    }
  });
  return ok();
}

exports.main = async (event) => {
  const { OPENID } = cloud.getWXContext();
  const action = String(event && event.action || "").trim();

  try {
    if (action === "login") {
      return await handleLogin(event, OPENID);
    }
    if (action === "wechatLogin") {
      return await handleWechatLogin(event, OPENID);
    }
    if (action === "register") {
      return await handleRegister(event, OPENID);
    }
    if (action === "updateProfile") {
      return await handleUpdateProfile(event, OPENID);
    }
    if (action === "getUserById") {
      return await handleGetUserById(event, OPENID);
    }
    if (action === "listConsignmentUsers") {
      return await handleListConsignmentUsers(event, OPENID);
    }
    if (action === "listUsers") {
      return await handleListUsers(event, OPENID);
    }
    if (action === "adminUpdateUserProfile") {
      return await handleAdminUpdateUserProfile(event, OPENID);
    }
    if (action === "adminToggleConsignPermission") {
      return await handleAdminToggleConsignPermission(event, OPENID);
    }
    if (action === "adminDeleteUsers") {
      return await handleAdminDeleteUsers(event, OPENID);
    }
    if (action === "changePassword") {
      return await handleChangePassword(event, OPENID);
    }
    if (action === "setPassword") {
      return await handleSetPassword(event, OPENID);
    }
    if (action === "adminResetPassword") {
      return await handleAdminResetPassword(event, OPENID);
    }
    if (action === "adminUnbindWechat") {
      return await handleAdminUnbindWechat(event);
    }
    if (action === "adminLogout") {
      return await handleAdminLogout(event);
    }
    return fail("UNKNOWN_ACTION", "未知认证操作");
  } catch (error) {
    console.error("auth cloud function error:", error);
    return fail("INTERNAL_ERROR", "认证服务异常，请稍后重试");
  }
};
