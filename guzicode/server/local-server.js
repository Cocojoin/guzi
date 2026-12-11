const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { DatabaseSync } = require("node:sqlite");

const root = path.resolve(__dirname, "local-data");
fs.mkdirSync(root, { recursive: true });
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
function save(collection, item) { const copy = { ...item }; delete copy._id; db.prepare("INSERT OR REPLACE INTO records(collection,id,data) VALUES(?,?,?)").run(collection, item._id, JSON.stringify(copy)); return item; }
function currentUser(req) { const token = String(req.headers.authorization || "").replace(/^Bearer\s+/i, ""); if (!token) return null; const row = db.prepare("SELECT user_id FROM sessions WHERE token=? AND expires_at>? ").get(token, Date.now()); return row ? rows("users").find(u => u._id === row.user_id) || null : null; }
function resultUser(user) { if (!user) return null; const copy = { ...user }; delete copy.password; delete copy.passwordHash; return copy; }

async function handle(req, res) {
  const url = new URL(req.url, "http://127.0.0.1");
  if (req.method === "OPTIONS") return json(res, 204, {});
  if (url.pathname === "/health") return json(res, 200, { ok: true, mode: "local", database: "guzi-test.sqlite" });
  const body = await readBody(req);
  if (url.pathname === "/api/import-snapshot" && req.method === "POST") {
    const snapshot = body;
    const mapping = { users: "users", products: "products", settlementRecords: "settlement_records", materialExpenses: "material_expenses", logisticsExpenses: "logistics_expenses", operationLogs: "admin_operation_logs", techServiceExpenses: "tech_service_expenses", otherExpenses: "other_expenses", ipGroups: "ip_groups", shopChannels: "shop_channels", retiredUserIds: "retired_user_ids" };
    const insert = db.prepare("INSERT OR REPLACE INTO records(collection,id,data) VALUES(?,?,?)");
    let total = 0;
    for (const [key, collection] of Object.entries(mapping)) for (const raw of (Array.isArray(snapshot[key]) ? snapshot[key] : [])) { const item = { ...raw }; const recordId = String(item._id || item.id || `${collection}-${total + 1}`); delete item._id; insert.run(collection, recordId, JSON.stringify(item)); total += 1; }
    return json(res, 200, { ok: true, imported: total, message: "已导入本地测试数据库，未修改线上数据" });
  }
  if (url.pathname === "/api/files" && req.method === "GET") return json(res, 200, { ok: true });
  if (url.pathname !== "/api/auth" && url.pathname !== "/api/data") return json(res, 404, { ok: false, message: "本地测试服务路径不存在" });
  if (url.pathname === "/api/auth") {
    const action = String(body.action || "");
    let user;
    if (action === "login") {
      user = rows("users").find(u => u.account === body.account && String(u.password || "") === String(body.password || ""));
      if (body.account === "localtest" && body.password === "localtest") {
        // A previous local DB may contain localtest with an old password.
        // Keep the data record but make the documented test credential work.
        user = user || rows("users").find(u => u.account === "localtest");
        if (!user) user = { _id: id(), account: "localtest", nickname: "本地测试管理员", role: "admin", status: "active", createdAt: now(), updatedAt: now() };
        user = { ...user, password: "localtest", role: user.role || "admin", status: "active", updatedAt: now() };
        save("users", user);
      }
      if (!user) return json(res, 401, { ok: false, code: "LOGIN_FAILED", message: "账号或密码错误" });
    }
    else if (action === "register") { if (rows("users").some(u => u.account === body.account)) return json(res, 409, { ok: false, code: "ACCOUNT_EXISTS", message: "账号已存在" }); user = { _id: id(), account: String(body.account || ""), password: String(body.password || ""), nickname: String(body.account || ""), role: "normal_user", status: "active", createdAt: now(), updatedAt: now() }; save("users", user); }
    else if (action === "wechatLogin") { user = rows("users").find(u => u.account === "local-test"); if (!user) { user = { _id: id(), account: "local-test", password: "local-test", nickname: "本地测试用户", role: "admin", status: "active", createdAt: now(), updatedAt: now() }; save("users", user); } }
    else if (["getUserById", "updateProfile", "changePassword", "setPassword", "adminResetPassword", "adminUpdateUserProfile", "adminToggleConsignPermission", "adminUnbindWechat"].includes(action)) { user = currentUser(req); if (action === "getUserById") user = rows("users").find(u => u._id === body.userId); if (!user) return json(res, 401, { ok: false, code: "AUTH_MISMATCH", message: "本地登录已失效" }); if (action === "updateProfile" || action === "adminUpdateUserProfile") { user = { ...user, nickname: body.nickname ?? user.nickname, contactWechat: body.contactWechat ?? user.contactWechat, platformRate: body.platformRate ?? user.platformRate, updatedAt: now() }; save("users", user); } if (["changePassword", "setPassword", "adminResetPassword"].includes(action)) { user = { ...user, password: body.newPassword || body.nextPassword, updatedAt: now() }; save("users", user); } }
    else if (action === "listUsers") return json(res, 200, { ok: true, users: rows("users").map(resultUser) });
    else if (action === "listConsignmentUsers") return json(res, 200, { ok: true, users: rows("users").filter(u => u.role === "consignment_user").map(resultUser) });
    else if (action === "adminLogout") return json(res, 200, { ok: true });
    else return json(res, 400, { ok: false, code: "UNKNOWN_ACTION", message: "未知认证操作" });
    const token = crypto.randomBytes(24).toString("hex"); db.prepare("INSERT OR REPLACE INTO sessions VALUES(?,?,?)").run(token, user._id, Date.now() + 30 * 86400000);
    return json(res, 200, { ok: true, user: resultUser(user), adminSessionToken: token, token, needsProfile: false, isNewUser: false });
  }
  const requester = currentUser(req); const action = String(body.action || ""); const collection = String(body.collectionName || "");
  if (!collections.has(collection)) return json(res, 400, { ok: false, code: "COLLECTION_NOT_FOUND", message: "数据集合不存在" });
  if (!requester && !(["fetchAll", "getDocById"].includes(action) && collection === "products")) return json(res, 401, { ok: false, code: "AUTH_MISMATCH", message: "本地登录已失效" });
  if (action === "fetchAll") return json(res, 200, { ok: true, items: rows(collection), hasMore: false, requesterRole: requester && requester.role });
  if (action === "getDocById") return json(res, 200, { ok: true, item: rows(collection).find(x => x._id === body.docId) || null });
  if (action === "addDoc") { const item = { _id: id(), ...body.data, createdAt: body.data.createdAt || now(), updatedAt: now() }; save(collection, item); return json(res, 200, { ok: true, item }); }
  if (action === "updateDocById") { const old = rows(collection).find(x => x._id === body.docId); if (!old) return json(res, 404, { ok: false, message: "记录不存在" }); const item = { ...old, ...body.data, _id: old._id, updatedAt: now() }; save(collection, item); return json(res, 200, { ok: true, item }); }
  if (action === "bulkUpdateDocs") { const items = (body.updates || []).map(x => { const old = rows(collection).find(y => y._id === x.docId) || { _id: x.docId }; const item = { ...old, ...x.data, _id: x.docId, updatedAt: now() }; save(collection, item); return item; }); return json(res, 200, { ok: true, items }); }
  if (action === "removeDocById") { db.prepare("DELETE FROM records WHERE collection=? AND id=?").run(collection, body.docId); return json(res, 200, { ok: true, removed: true }); }
  return json(res, 400, { ok: false, code: "UNKNOWN_ACTION", message: "未知数据操作" });
}
http.createServer((req, res) => handle(req, res).catch(err => json(res, 500, { ok: false, message: err.message }))).listen(Number(process.env.LOCAL_API_PORT || 8788), "127.0.0.1", () => console.log("Local test API: http://127.0.0.1:8788"));
