# 本地测试服

本地模式与线上云开发隔离。线上项目保持 `utils/runtimeConfig.js` 的 `mode: "cloud"`；只在测试项目副本中改为 `mode: "local"`。

## 启动

```bash
cd guzicode
npm run local:server
```

本地数据库会自动创建在 `server/local-data/guzi-test.sqlite`。该目录不应上传到仓库。

开发者工具中打开本地测试项目后，勾选“不校验合法域名、web-view 业务域名、TLS 版本以及 HTTPS 证书”。默认 API 地址是 `http://127.0.0.1:8788/api`。

## 数据安全

本地服务没有生产云环境凭据，也没有“本地写回线上”的接口。线上数据只能通过导出文件后导入本地数据库；导入前应先复制本地 sqlite 文件做备份。

导入现有备份文件：

```bash
node server/import-backup.js /绝对路径/谷圈星社数据备份_日期.json
```

导入前请先复制 `server/local-data/guzi-test.sqlite` 作为本地回滚备份。
