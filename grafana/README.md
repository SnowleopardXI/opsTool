# Maintain Tool POST 审计看板

看板文件：`dashboards/maintain-tool-post-audit.json`

## 导入

1. 在 Grafana 中先创建 PostgreSQL data source，连接到 maintainTool 当前使用的审计数据库。
2. 建议为 Grafana 使用独立只读数据库账号，只授予
   `maintain_tool_operation_logs` 的 `SELECT` 权限。
3. 进入 **Dashboards → New → Import**，上传 dashboard JSON。
4. 在导入页面将 `Maintain Tool PostgreSQL` 映射到上一步的数据源。

默认时间范围是最近 24 小时，每 30 秒刷新一次。顶部提供 `Site` 和 `User` 多选筛选器，
用户选项会跟随当前时间范围和 Site 选择联动更新。

## 数据范围

所有变量查询和所有面板 SQL 都显式包含：

```sql
method = 'POST'
```

因此 GET、PUT、DELETE 等记录不会进入该看板。无 site 或 username 的 POST 记录分别显示为
`(none)` 和 `(anonymous)`，仍可通过筛选器检查。

## 面板

- POST 操作总量、成功率、失败量、活跃用户、活跃 Site、P95 时延
- 成功/失败时间趋势与 HTTP 状态码分布
- Site、用户、资源类型和 POST 路由排名
- 最多 500 条审计明细，包括 VM、Service、Action、状态、耗时、客户端 IP 和错误信息

## 推荐只读权限

以下语句中的数据库名和角色名请替换为实际值：

```sql
GRANT CONNECT ON DATABASE maintain_tool TO grafana_audit;
GRANT USAGE ON SCHEMA public TO grafana_audit;
GRANT SELECT ON TABLE public.maintain_tool_operation_logs TO grafana_audit;
```

Grafana 不需要 maintainTool 用户、用户组、会话表的读取权限，也不需要任何写权限。

## 可选性能索引

数据量较大时，可以用 `psql` 单独执行 `post-audit-indexes.sql`。其中使用
`CREATE INDEX CONCURRENTLY`，避免将索引创建放进 maintainTool 启动事务中；执行该文件时不要额外包裹事务。
