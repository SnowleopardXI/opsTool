# Ops Tool

一个本地运行的 Web 远程运维工具：
- 用 JSON 管理 `site -> vm -> service -> action`。
- 通过 Python 后端建立 SSH/SFTP 连接并执行动作。
- 在浏览器里实时查看执行输出、编辑远程文本文件、上传/下载文件。

---

## 1. 适用场景

- 统一维护多台主机、多服务的常用运维动作（部署、重启、巡检等）
- 将可重复操作沉淀为结构化 JSON 配置
- 通过图形界面完成远程文件编辑与差异比对

---

## 2. 核心功能

- **配置管理**：可视化维护站点配置，保存为 `configs/*.json`
- **动作执行**：按 `site/vm/service/action` 执行远程脚本
- **实时日志**：WebSocket 实时输出命令执行日志
- **交互终端**：支持 Service 级与 VM 级 shell
- **远程文件编辑**：读取 UTF-8 文本、保存前自动备份、支持 sudo 写入
- **文件差异对比**：远程文件 vs 远程文件、远程文件 vs 浏览器草稿
- **SFTP 文件管理**：目录浏览、上传、下载、重命名、删除（空目录或文件）
- **连接调试**：查看并手动关闭 SSH/SFTP 连接（Debug 面板）
- **版本信息**：显示前后端 hash 与构建时间
- **AD 登录与审计**：通过外部 AD API 校验账号，使用 PostgreSQL 保存用户、会话摘要和操作日志

---

## 3. 技术架构

### 后端
- Python + FastAPI
- Paramiko（SSH/SFTP）
- PostgreSQL + asyncpg（用户、会话和审计日志）
- HTTPX（调用外部 AD 认证 API）
- Uvicorn（服务运行）

### 前端
- React + TypeScript + Vite

### 运行方式
- **构建阶段**：使用 Node/npm 构建前端静态资源到 `dist/`
- **运行阶段**：只启动 Python 服务（不需要 Vite）

---

## 4. 目录结构

```text
maintainTool/
├─ server/                  # FastAPI 后端
│  ├─ main.py               # API、WebSocket、静态资源入口
│  ├─ models.py             # Pydantic 数据模型
│  ├─ config_store.py       # 配置读写（configs/*.json）
│  ├─ executor.py           # action/shell 执行流
│  ├─ ssh_client.py         # SSH 连接
│  ├─ sftp.py               # SFTP 读写/下载/上传/重命名
│  ├─ remote_files.py       # 远程文本读写与 diff
│  ├─ sftp_pool.py          # SFTP 连接池
│  └─ version.py            # 版本信息读取
├─ web/src/                 # React 前端源码
├─ configs/                 # 站点、脚本与 PostgreSQL 配置
│  └─ postgres.example.json # PostgreSQL 配置模板
├─ dist/                    # 前端构建产物
├─ template.json            # 配置模板示例
├─ requirements.txt         # Python 依赖
├─ package.json             # 前端构建脚本
└─ run.py                   # Python 启动入口
```

---

## 5. 快速开始

## 5.1 安装 Python 依赖

```bash
python -m venv .venv
# Windows
.venv\Scripts\activate
# macOS / Linux
# source .venv/bin/activate

pip install -r requirements.txt
```

## 5.2 构建前端

```bash
npm install
npm run build:web
```

## 5.3 配置认证与 PostgreSQL

服务启动时会自动创建 `maintain_tool_users`、`maintain_tool_sessions` 和
`maintain_tool_operation_logs` 表。运行数据库账号需要当前 schema 的建表和读写权限。

先复制 PostgreSQL 配置模板：

```bash
cp configs/postgres.example.json configs/postgres.json
```

编辑 `configs/postgres.json`：

```json
{
  "host": "127.0.0.1",
  "port": 5432,
  "database": "maintain_tool",
  "user": "maintain_tool",
  "password": "change-me",
  "ssl": false,
  "min_pool_size": 1,
  "max_pool_size": 10,
  "command_timeout_seconds": 15
}
```

`configs/postgres.json` 已加入 `.gitignore`，不会提交数据库密码。该文件是保留配置，
不会作为站点 JSON 出现在配置列表中。

AD 认证和会话参数继续通过环境变量配置：

```bash
export MAINTAIN_TOOL_AD_AUTH_URL='https://ad-dc-1.lab/auth/token'
export MAINTAIN_TOOL_AD_VERIFY_SSL='true'
export MAINTAIN_TOOL_SESSION_TTL_HOURS='12'
export MAINTAIN_TOOL_SESSION_COOKIE_SECURE='true'
export MAINTAIN_TOOL_ALLOWED_ORIGINS='https://ops.example.com'
```

登录时后端向 AD API 发送表单字段 `dc`、`name`、`pwd` 和固定值
`action=auth`。只有非空的 2xx 响应才视为认证成功。PostgreSQL 不保存密码或 AD API
返回的令牌，只保存 AD 域、用户名和本地会话令牌的 SHA-256 摘要。

## 5.4 启动服务

默认启动为标准模式：前端只展示 `site / vm / service / action` 名称和 action 变量；配置编辑、普通 SSH shell、文件管理和连接调试不可用。

```bash
python run.py
```

需要完整配置编辑、普通 SSH shell、文件管理和调试功能时使用 dev 模式：

```bash
python run.py --dev
```

启动时命令行会打印当前初始模式，并提示可在 Swagger 中查看或切换运行模式。

访问：

```text
http://127.0.0.1:8000
```

> 如果未构建前端，首页会提示先执行 `npm install` 与 `npm run build:web`。

---

## 6. 开发模式

前后端分离开发：

```bash
# 终端1：后端
python run.py --dev

# 终端2：前端开发服务器
npm run dev:web
```

访问：

```text
http://127.0.0.1:5173
```

---

## 6.1 运行模式

工具有两种运行模式：

- **标准模式（默认）**：只展示 `site`、`vm`、`service`、`action` 名称；action 变量可在运行前填写；普通 SSH shell、远程文件管理、配置编辑和连接调试禁用。
- **dev 模式（`--dev`）**：恢复完整功能，包括 JSON 配置编辑、普通 SSH shell、远程文件管理、连接调试和完整配置展示。

后端启动参数决定初始模式：

```bash
python run.py        # 标准模式
python run.py --dev  # dev 模式
```

Swagger 提供模式查看和运行时切换：

- 打开 `http://127.0.0.1:8000/swagger`
- `GET /api/mode` 查看当前模式
- `PUT /api/mode?dev=true` 或 `PUT /api/mode?dev=false` 切换模式。Swagger 会把 `dev` 显示为 true/false 布尔参数，不需要手写 JSON。

Swagger 在标准模式下仍展示全部接口；dev-only 接口会保留在文档里，但直接调用时会返回 403，直到切换到 dev 模式。

> Swagger 切换的是当前进程的运行模式；重启后仍以命令行参数作为初始模式。

---

## 7. 配置文件说明

配置文件保存在 `configs/<site>.json`，整体结构如下：

```json
{
  "site": "example",
  "vms": {
    "vm1": {
      "ip": "127.0.0.1",
      "port": 22,
      "user": "root",
      "password": "password",
      "key": "base64_encoded_private_key",
      "services": {
        "service1": {
          "location": "/data/service1",
          "use_sudo": false,
          "actions": {
            "deploy": {
              "script": "deploy --version {{version}}",
              "variables": {
                "version": "1.0.0"
              }
            },
            "status": "pwd && ls -la"
          }
        }
      }
    }
  }
}
```

### 字段说明

- `site`：站点名，同时用于配置文件名
- `vms.<vm>.ip/user/port`：远程主机连接信息
- `password`：SSH 登录密码（可选）
- `key`：SSH 私钥（优先，建议为 base64）
- `services.<service>.location`：执行动作时先进入的目录
- `services.<service>.use_sudo`：是否默认使用 sudo 保存远程文件
- `actions`：
  - 字符串：直接作为命令执行
  - 对象：`{ script, variables }`，支持 `{{name}}` 占位符

### 变量注入

动作中可使用 `{{varName}}` 占位，执行前由后端替换变量值。

示例：

```bash
VERSION={{version}}
ENV={{env}}
./deploy.sh "$VERSION" "$ENV"
```

---

## 8. API 与 WebSocket 概览

### HTTP API（部分）

- 健康检查：`GET /api/health`
- 运行模式：
  - `GET /api/mode`
  - `PUT /api/mode`
- 版本信息：`GET /api/version`
- 认证：
  - `POST /api/auth/login`
  - `GET /api/auth/me`
  - `POST /api/auth/logout`
- 审计日志（仅 dev 模式）：`GET /api/audit/logs`
- 配置管理：
  - `GET /api/configs`
  - `GET /api/configs/{site}`
  - `PUT /api/configs/{site}`
  - `POST /api/configs`
  - `DELETE /api/configs/{site}`
- SFTP：
  - `POST /api/sftp/list`
  - `POST /api/sftp/download`
  - `POST /api/sftp/upload`
  - `POST /api/sftp/rename`
  - `POST /api/sftp/delete`
- 远程文本文件：
  - `POST /api/remote-file/read`
  - `POST /api/remote-file/save`
  - `POST /api/remote-file/diff`
  - `POST /api/remote-file/diff-content`
- 调试连接：
  - `GET /api/debug/connections`
  - `POST /api/debug/connections/ssh/{connection_id}/close`
  - `POST /api/debug/connections/sftp/{connection_id}/close`
  - `POST /api/debug/connections/close-all`

### WebSocket

- 执行动作：`/ws/execute/{site}/{vm}/{service}/{action}`

除健康检查和登录相关接口外，所有 `/api/*` 与 WebSocket 连接都要求有效登录会话。
HTTP 请求会记录请求方法、路由、状态码、客户端地址、耗时和用户信息；动作执行与
交互终端还会记录 site、VM、service、action 等目标信息，但不会记录密码、AD 令牌、
动作变量值或远程文件内容。
- Service shell：`/ws/shell/{site}/{vm}/{service}`
- VM shell：`/ws/shell/{site}/{vm}`

API 文档：
- Swagger UI：`/docs`
- 兼容入口：`/swagger`（会重定向到 `/docs`）

---

## 9. 安全建议

- 默认仅监听 `127.0.0.1`，不要直接暴露到公网
- 不要把真实密码、私钥和业务敏感配置提交到 Git
- 优先使用 SSH key，尽量减少明文密码保存
- `actions` 支持任意命令执行，仅使用可信配置
- 使用 `use_sudo` 时，确保最小权限原则

---

## 10. 常见问题

### Q1：打开首页提示缺少前端资源
先执行：
```bash
npm install
npm run build:web
```
再启动 `python run.py`。

### Q2：连接失败或执行异常
建议按顺序检查：
1. VM 的 `ip/port/user/password/key` 是否正确
2. 目标机器 SSH 服务是否可达
3. `service.location` 是否存在且有权限
4. action 脚本在目标环境是否可执行

### Q3：远程文件保存失败
检查：
- 文件路径与权限是否正确
- 是否需要勾选 `Use sudo`
- VM `password` 是否可用于 sudo

---

## 11. 版本信息机制

`/api/version` 会综合以下来源：

1. 环境变量：
   - `MAINTAIN_TOOL_VERSION`
   - `MAINTAIN_TOOL_FRONTEND_HASH`
   - `MAINTAIN_TOOL_BACKEND_HASH`
   - `MAINTAIN_TOOL_BUILD_TIME`
2. 项目根目录 `version.json`
3. 当前 Git 短 hash（兜底）

---

如果你希望，我可以继续补一份：
- **面向使用者的操作手册**（按“新建站点 → 配置 VM → 配置服务 → 执行动作 → 文件编辑”的流程图式说明）
- **面向开发者的接口文档**（请求/响应字段级说明）
