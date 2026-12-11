const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { DatabaseSync } = require("node:sqlite");

const root = path.resolve(__dirname, "local-data");
fs.mkdirSync(root, { recursive: true });
const imageRoot = path.join(root, "images");
fs.mkdirSync(imageRoot, { recursive: true });
const db = new DatabaseSync(path.join(root, "guzi-test.sqlite"));
db.exec(`CREATE TABLE IF NOT EXISTS records (collection TEXT NOT NULL, id TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY(collection,id));`);
db.exec(`CREATE TABLE IF NOT EXISTS sessions (token TEXT PRIMARY KEY, user_id TEXT NOT NULL, expires_at INTEGER NOT NULL);`);

const collections = new Set([
  "users", "products", "settlement_records", "material_expenses", "logistics_expenses",
  "tech_service_expenses", "other_expenses", "admin_operation_logs", "ip_groups",
  "shop_channels", "retired_user_ids"
]);
const json = (res, status, body) => { res.writeHead(status, { "content-type": "application/json; charset=utf-8", "access-control-allow-origin": "*" }); res.end(JSON.stringify(body)); };
const readBody = (req) => new Promise((resolve, reject) => { let raw = ""; req.on("data", c => { raw += c; }); req.on("end", () => { try { resolve(raw ? JSON.parse(raw) : {}); } catch (e) { reject(e); } }); req.on("error", reject); });
const id = () => crypto.randomUUID();
const now = () => new Date().toISOString();
function rows(collection) { return db.prepare("SELECT id,data FROM records WHERE collection=?").all(collection).map(row => ({ _id: row.id, ...JSON.parse(row.data) })); }
function rowById(collection, docId) {
  const record = db.prepare("SELECT id,data FROM records WHERE collection=? AND id=?").get(collection, String(docId || ""));
  return record ? { _id: record.id, ...JSON.parse(record.data) } : null;
}
function jsonPath(field) {
  return "$" + String(field).split(".").map(part => `."${part.replace(/\\/g, "\\\\").replace(/\"/g, "\\\"")}"`).join("");
}
function fetchCollectionPage(collection, options = {}) {
  const where = options.where && typeof options.where === "object" ? options.where : {};
  const conditions = ["collection=?"];
  const params = [collection];
  Object.entries(where).forEach(([field, value]) => {
    if (value === undefined) return;
    if (field === "_id") {
      if (Array.isArray(value)) {
        if (!value.length) {
          conditions.push("0=1");
          return;
        }
        conditions.push(`id IN (${value.map(() => "?").join(",")})`);
        params.push(...value.map(String));
        return;
      }
      conditions.push("id=?");
      params.push(String(value));
      return;
    }
    if (Array.isArray(value)) {
      if (!value.length) {
        conditions.push("0=1");
        return;
      }
      conditions.push("json_extract(data, ?) IN (SELECT value FROM json_each(?))");
      params.push(jsonPath(field), JSON.stringify(value));
      return;
    }
    conditions.push("json_extract(data, ?) IS json_extract(?, '$')");
    params.push(jsonPath(field), JSON.stringify(value));
  });

  const orderByField = String(options.orderByField || "").trim();
  const direction = String(options.orderByDirection || "desc").toLowerCase() === "asc" ? "ASC" : "DESC";
  const orderSql = orderByField
    ? `json_extract(data, ?) ${direction}, rowid ASC`
    : "rowid ASC";
  if (orderByField) params.push(jsonPath(orderByField));

  const offset = Math.max(0, Number(options.offset) || 0);
  const pageSize = Math.min(500, Math.max(1, Number(options.pageSize) || 500));
  const totalLimit = Number(options.limit) > 0 ? Math.floor(Number(options.limit)) : 0;
  const remaining = totalLimit ? Math.max(0, totalLimit - offset) : pageSize;
  const take = Math.min(pageSize, remaining || (totalLimit ? 1 : pageSize));
  const queryParams = [...params, take + 1, offset];
  const selected = db.prepare(`SELECT id,data FROM records WHERE ${conditions.join(" AND ")} ORDER BY ${orderSql} LIMIT ? OFFSET ?`).all(...queryParams);
  const hasMore = selected.length > take && (!totalLimit || offset + take < totalLimit);
  const pageRecords = selected.slice(0, take);
  const fields = options.fields && typeof options.fields === "object"
    ? Object.keys(options.fields).filter(field => options.fields[field] === true && field !== "_id")
    : null;
  const items = pageRecords.map(record => {
    const data = JSON.parse(record.data);
    if (!fields) return { _id: record.id, ...data };
    const projected = { _id: record.id };
    fields.forEach(field => {
      const value = field.split(".").reduce((current, key) => current == null ? undefined : current[key], data);
      if (value !== undefined) projected[field] = value;
    });
    return projected;
  });
  return { items, hasMore, nextOffset: offset + items.length };
}
function save(collection, item) { const copy = { ...item }; delete copy._id; db.prepare("INSERT OR REPLACE INTO records(collection,id,data) VALUES(?,?,?)").run(collection, item._id, JSON.stringify(copy)); return item; }
function currentUser(req) { const token = String(req.headers.authorization || "").replace(/^Bearer\s+/i, ""); if (!token) return null; const sessionRow = db.prepare("SELECT user_id FROM sessions WHERE token=? AND expires_at>? ").get(token, Date.now()); return sessionRow ? rowById("users", sessionRow.user_id) : null; }
function resultUser(user) { if (!user) return null; const copy = { ...user }; delete copy.password; delete copy.passwordHash; return copy; }

// Keep the local server usable immediately after a fresh checkout.  The local
// database is intentionally separate from the cloud database, so seed the
// documented administrator account when it does not exist yet.
if (!rows("users").some(u => u.account === "admin")) {
  save("users", {
    _id: id(),
    account: "admin",
    password: "cc19980905",
    nickname: "系统管理员",
    role: "admin",
    status: "active",
    createdAt: now(),
    updatedAt: now()
  });
}

async function handle(req, res) {
  const url = new URL(req.url, "http://127.0.0.1");
  if (req.method === "OPTIONS") return json(res, 204, {});
  if (url.pathname === "/health") return json(res, 200, { ok: true, mode: "local", database: "guzi-test.sqlite" });
  if (url.pathname.startsWith("/api/files/") && req.method === "GET") {
    const filename = path.basename(decodeURIComponent(url.pathname.slice("/api/files/")));
    const filePath = path.join(imageRoot, filename);
    if (!fs.existsSync(filePath)) return json(res, 404, { ok: false, message: "本地图片不存在" });
    res.writeHead(200, { "content-type": filename.endsWith(".png") ? "image/png" : "image/jpeg", "cache-control": "public, max-age=31536000" });
    return fs.createReadStream(filePath).pipe(res);
  }
  if (url.pathname === "/api/files" && req.method === "POST") {
    const filename = `${crypto.randomUUID()}.jpg`;
    const filePath = path.join(imageRoot, filename);
    const body = await readBody(req);
    if (!body.data) return json(res, 400, { ok: false, message: "缺少图片数据" });
    fs.writeFileSync(filePath, Buffer.from(String(body.data), "base64"));
    return json(res, 200, { ok: true, url: `http://192.168.1.12:${process.env.LOCAL_API_PORT || 8788}/api/files/${filename}` });
  }
  if (url.pathname !== "/api/auth" && url.pathname !== "/api/data") return json(res, 404, { ok: false, message: "本地测试服务路径不存在" });
  const body = await readBody(req);
  if (url.pathname === "/api/auth") {
    const action = String(body.action || "");
    let user;
    if (action === "login") {
      user = rows("users").find(u => u.account === body.account && String(u.password || "") === String(body.password || ""));
      const localTestAccount = String(body.account || "").toLowerCase();
      const localTestPassword = String(body.password || "");
      if (localTestAccount === "localtest" && localTestPassword === "localtest") {
        user = user || rows("users").find(u => u.account === "localtest");
        if (!user) user = { _id: id(), account: "localtest", nickname: "本地测试管理员", role: "admin", status: "active", createdAt: now(), updatedAt: now() };
        user = { ...user, password: "localtest", role: "admin", status: "active", updatedAt: now() };
        save("users", user);
      }
      if (!user && localTestAccount === "local-test" && localTestPassword === "local-test") {
        user = { _id: id(), account: "local-test", password: "local-test", nickname: "本地测试管理员", role: "admin", status: "active", createdAt: now(), updatedAt: now() };
        save("users", user);
      }
      if (!user) return json(res, 401, { ok: false, code: "LOGIN_FAILED", message: "账号或密码错误" });
    }
    else if (action === "register") { if (rows("users").some(u => u.account === body.account)) return json(res, 409, { ok: false, code: "ACCOUNT_EXISTS", message: "账号已存在" }); user = { _id: id(), account: String(body.account || ""), password: String(body.password || ""), nickname: String(body.account || ""), role: "normal_user", status: "active", createdAt: now(), updatedAt: now() }; save("users", user); }
    else if (action === "wechatLogin") { user = rows("users").find(u => u.account === "local-test"); if (!user) { user = { _id: id(), account: "local-test", password: "local-test", nickname: "本地测试用户", role: "admin", status: "active", createdAt: now(), updatedAt: now() }; save("users", user); } }
    else if (["getUserById", "updateProfile", "changePassword", "setPassword", "adminResetPassword", "adminUpdateUserProfile", "adminToggleConsignPermission", "adminUnbindWechat"].includes(action)) {
      user = currentUser(req);
      if (action === "getUserById") user = rows("users").find(u => u._id === body.userId);
      if (!user) return json(res, 401, { ok: false, code: "AUTH_MISMATCH", message: "本地登录已失效" });
      if (["adminUpdateUserProfile", "adminToggleConsignPermission", "adminUnbindWechat"].includes(action) && user.role !== "admin") {
        return json(res, 403, { ok: false, code: "FORBIDDEN", message: "暂无操作权限" });
      }
      if (action === "adminToggleConsignPermission") {
        const target = rows("users").find(u => u._id === body.userId);
        if (!target) return json(res, 404, { ok: false, code: "USER_NOT_FOUND", message: "用户不存在" });
        const updated = { ...target, isAgentEnabled: body.enabled === true, updatedAt: now() };
        save("users", updated);
        return json(res, 200, { ok: true, user: resultUser(updated) });
      }
      if (action === "updateProfile" || action === "adminUpdateUserProfile") {
        const target = action === "adminUpdateUserProfile" ? rows("users").find(u => u._id === body.userId) : user;
        if (!target) return json(res, 404, { ok: false, code: "USER_NOT_FOUND", message: "用户不存在" });
        user = { ...target, nickname: body.nickname ?? target.nickname, contactWechat: body.contactWechat ?? target.contactWechat, platformRate: body.platformRate ?? target.platformRate, updatedAt: now() };
        save("users", user);
      }
      if (["changePassword", "setPassword", "adminResetPassword"].includes(action)) {
        user = { ...user, password: body.newPassword || body.nextPassword, updatedAt: now() };
        save("users", user);
      }
    }
    else if (action === "listUsers") return json(res, 200, { ok: true, users: rows("users").map(resultUser) });
    else if (action === "listConsignmentUsers") return json(res, 200, { ok: true, users: rows("users").filter(u => u.status !== "disabled" && (u.role === "consignment_user" || u.isAgentEnabled === true)).map(resultUser) });
    else if (action === "adminLogout") return json(res, 200, { ok: true });
    else return json(res, 400, { ok: false, code: "UNKNOWN_ACTION", message: "未知认证操作" });
    const token = crypto.randomBytes(24).toString("hex"); db.prepare("INSERT OR REPLACE INTO sessions VALUES(?,?,?)").run(token, user._id, Date.now() + 30 * 86400000);
    return json(res, 200, { ok: true, user: resultUser(user), adminSessionToken: token, token, needsProfile: false, isNewUser: false });
  }
  const requester = currentUser(req); const action = String(body.action || ""); const collection = String(body.collectionName || "");
  if (!collections.has(collection)) return json(res, 400, { ok: false, code: "COLLECTION_NOT_FOUND", message: "数据集合不存在" });
  if (!requester && !(["fetchAll", "getDocById", "fetchCopyProducts"].includes(action) && collection === "products")) return json(res, 401, { ok: false, code: "AUTH_MISMATCH", message: "本地登录已失效" });
  if (action === "fetchCopyProducts" && collection === "products") {
    const keyword = String(body.keyword || "").trim().toLowerCase();
    const offset = Math.max(0, Number(body.offset || 0));
    const pageSize = Math.min(30, Math.max(1, Number(body.pageSize || 20)));
    const searchFields = ["id", "title", "ip", "role", "series", "type", "customType"];
    const conditions = ["collection='products'"];
    const params = [];
    if (keyword) {
      const clauses = ["LOWER(COALESCE(CAST(json_extract(data, ?) AS TEXT), '')) LIKE ?", "LOWER(id) LIKE ?"];
      params.push(jsonPath("id"), `%${keyword}%`, `%${keyword}%`);
      searchFields.slice(1).forEach(field => {
        clauses.push("LOWER(COALESCE(CAST(json_extract(data, ?) AS TEXT), '')) LIKE ?");
        params.push(jsonPath(field), `%${keyword}%`);
      });
      conditions.push(`(${clauses.join(" OR ")})`);
    }
    const whereSql = conditions.join(" AND ");
    const total = db.prepare(`SELECT COUNT(*) AS total FROM records WHERE ${whereSql}`).get(...params).total;
    const pageRows = db.prepare(`SELECT id,data FROM records WHERE ${whereSql} ORDER BY rowid ASC LIMIT ? OFFSET ?`).all(...params, pageSize, offset);
    const pageItems = pageRows.map(record => {
      const item = JSON.parse(record.data);
      return {
        _id: record.id,
        id: item.id,
        ip: item.ip,
        role: item.role,
        series: item.series,
        type: item.type,
        customType: item.customType,
        totalQuantity: item.totalQuantity,
        price: item.price,
        quality: item.quality,
        purchaseRecord: item.purchaseRecord,
        updatedAt: item.updatedAt
      };
    });
    return json(res, 200, {
      ok: true,
      items: pageItems,
      hasMore: offset + pageItems.length < total,
      nextOffset: offset + pageItems.length,
      total,
      requesterRole: requester && requester.role
    });
  }
  if (action === "fetchAll") {
    const page = fetchCollectionPage(collection, body);
    return json(res, 200, {
      ok: true,
      ...page,
      requesterRole: requester && requester.role
    });
  }
  if (action === "getDocById") return json(res, 200, { ok: true, item: rowById(collection, body.docId) });
  if (action === "addDoc") { const item = { _id: id(), ...body.data, createdAt: body.data.createdAt || now(), updatedAt: now() }; save(collection, item); return json(res, 200, { ok: true, item }); }
  if (action === "updateDocById") { const old = rowById(collection, body.docId); if (!old) return json(res, 404, { ok: false, message: "记录不存在" }); const item = { ...old, ...body.data, _id: old._id, updatedAt: now() }; save(collection, item); return json(res, 200, { ok: true, item }); }
  if (action === "bulkUpdateDocs") { const items = (body.updates || []).map(x => { const old = rowById(collection, x.docId) || { _id: x.docId }; const item = { ...old, ...x.data, _id: x.docId, updatedAt: now() }; save(collection, item); return item; }); return json(res, 200, { ok: true, items }); }
  if (action === "removeDocById") { db.prepare("DELETE FROM records WHERE collection=? AND id=?").run(collection, body.docId); return json(res, 200, { ok: true, removed: true }); }
  return json(res, 400, { ok: false, code: "UNKNOWN_ACTION", message: "未知数据操作" });
}
http.createServer((req, res) => handle(req, res).catch(err => json(res, 500, { ok: false, message: err.message }))).listen(Number(process.env.LOCAL_API_PORT || 8788), "0.0.0.0", () => console.log("Local test API: http://0.0.0.0:8788"));
