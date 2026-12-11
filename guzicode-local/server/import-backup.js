// Import a JSON backup produced by the mini-program into the local-only SQLite database.
const fs = require("node:fs");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const input = process.argv[2];
if (!input) { console.error("用法: node server/import-backup.js /path/to/backup.json"); process.exit(1); }
const root = path.resolve(__dirname, "local-data"); fs.mkdirSync(root, { recursive: true });
const db = new DatabaseSync(path.join(root, "guzi-test.sqlite"));
db.exec("CREATE TABLE IF NOT EXISTS records (collection TEXT NOT NULL, id TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY(collection,id));");
const snapshot = JSON.parse(fs.readFileSync(path.resolve(input), "utf8"));
const mapping = { users: "users", products: "products", settlementRecords: "settlement_records", materialExpenses: "material_expenses", logisticsExpenses: "logistics_expenses", operationLogs: "admin_operation_logs", techServiceExpenses: "tech_service_expenses", otherExpenses: "other_expenses", ipGroups: "ip_groups", shopChannels: "shop_channels", retiredUserIds: "retired_user_ids" };
const insert = db.prepare("INSERT OR REPLACE INTO records(collection,id,data) VALUES(?,?,?)");
let total = 0;
for (const [key, collection] of Object.entries(mapping)) for (const raw of (Array.isArray(snapshot[key]) ? snapshot[key] : [])) { const item = { ...raw }; const recordId = String(item._id || item.id || `${collection}-${total + 1}`); delete item._id; insert.run(collection, recordId, JSON.stringify(item)); total += 1; }
console.log(`已导入 ${total} 条本地测试数据。线上数据库未被访问或修改。`);
