# Ops Tool

一个本地运行的 Web 远程运维工具：
- 用 JSON 管理 `site -> vm -> service -> action`。
- 通过 Python 后端建立 SSH/SFTP 连接并执行动作。
- 在浏览器里实时查看执行输出、编辑远程文本文件、上传/下载文件。

从登录开始，按编号框选截图认识页面元素和操作流程，请参阅
[《Ops Tool 图解使用手册》](docs/系统介绍与用户操作指南.md)，或打开可放大图片的[网页版手册](docs/使用手册.html)。设计理念和权限说明保留在手册附录。

数据模型、Inline/Shared Script、变量渲染、执行链路和扩展检查项，请参阅
[《Ops Tool 二次开发指南》](docs/二次开发指南.md)。

HTTP、WebSocket、远程退出码和常见故障原因，请参阅
[《Ops Tool 错误码与故障原因》](docs/错误码与故障原因.md)。

---

## 1. 适用场景

- 统一维护多台主机、多服务的常用运维动作（部署、重启、巡检等）
- 将可重复操作沉淀为结构化 JSON 配置
- 通过图形界面完成远程文件编辑与差异比对

---

## 2. 核心功能

- **配置管理**：可视化维护站点配置，保存为 `configs/sites/*.json`
- **动作执行**：按 `site/vm/service/action` 执行远程脚本
- **实时日志**：WebSocket 实时输出命令执行日志
- **交互终端**：支持 Service 级与 VM 级 shell
- **固定深色 SSH**：独立 SSH/动作终端始终使用深色主题，不跟随系统外观
- **远程文件编辑**：双击文件打开编辑内容，保存前自动备份，支持 sudo 写入
- **版本管理**：右键文件选择“版本管理”，在网页内大尺寸对话框中查看保存前自动生成的历史备份（日期、同秒序号、大小），支持加载、对比、删除和刷新。加载只替换编辑器内容，点击保存后才写回原文件并备份；对比使用当前编辑内容（文件已打开时）或服务器当前文件。日期取备份文件名中的服务器时间，读取和删除遵循当前 Service 的 sudo 策略。
- **文件差异对比**：远程文件 vs 远程文件、远程文件 vs 浏览器草稿
- **SFTP 文件管理**：目录浏览、上传、下载、重命名、删除（空目录或文件）
- **连接调试**：查看并手动关闭 SSH/SFTP 连接（Debug 面板）
- **版本信息**：显示前后端 hash 与构建时间
- **AD 登录与审计**：通过外部 AD API 校验账号，使用 PostgreSQL 或 SQLite 保存用户、会话摘要和操作日志

---

## 3. 技术架构

### 后端
- Python + FastAPI
- Paramiko（SSH/SFTP）
- PostgreSQL + asyncpg，或 SQLite（用户、会话和审计日志）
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
│  ├─ config_store.py       # 配置读写（站点配置位于 configs/sites/）
│  ├─ executor.py           # action/shell 执行流
│  ├─ ssh_client.py         # SSH 连接
│  ├─ sftp.py               # SFTP 读写/下载/上传/重命名
│  ├─ remote_files.py       # 远程文本读写与 diff
│  ├─ sftp_pool.py          # SFTP 连接池
│  ├─ sql/                   # PostgreSQL 建表与兼容迁移 SQL
│  └─ version.py            # 版本信息读取
├─ web-v2/src/              # React 前端源码
│  ├─ components/           # 按需加载的功能工作区
│  └─ shared/               # API、类型、Dialog 与纯前端工具
├─ configs/                 # 程序配置
│  ├─ sites/                # 站点配置（此目录下的 JSON 才会作为 site 加载）
│  │  └─ rpi.json           # rpi 站点配置
│  ├─ postgres.example.json # PostgreSQL 配置模板
│  └─ ssh.json              # SSH/SFTP 超时与轮询间隔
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
python -m pip check
```

`requirements.txt` 包含后端运行和现有自动化测试所需的全部第三方 Python 依赖。
模型代码使用 Pydantic 2；Starlette 版本由 FastAPI 的依赖约束共同解析；
`uvicorn[standard]` 包含 WebSocket 支持，`openpyxl` 用于交接 Excel 导出。
SQLite、文件锁和 `unittest` 使用 Python 标准库，无需额外安装；前端依赖由 `package.json` 管理。

## 5.2 构建前端

```bash
npm install
npm run build:web
```

## 5.3 配置认证与数据库

默认使用 PostgreSQL，原部署配置保持兼容。单机也可选择 SQLite，详见 [数据库切换部署](docs/数据库切换部署.md)。
通过 `MAINTAIN_TOOL_DB_BACKEND=postgres|sqlite` 选择后重启服务；数据不会自动跨库迁移。

### PostgreSQL 配置

服务启动时会自动创建用户、用户组、组站点、会话和操作日志相关表。运行数据库账号需要当前
schema 的建表和读写权限。

建表和迁移 SQL 位于 `server/sql/`，按文件名前缀顺序执行：

- `001_tables.sql`：当前完整表结构。
- `002_legacy_schema.sql`：旧字段补齐、旧审计 JSON 数据迁移及废弃字段清理。
- `003_indexes.sql`：当前所有索引。
- `004_legacy_group_backfill.sql`：为升级前已有用户回填兼容用户组。

本地管理员初始化仍由后端执行，因为密码必须在运行时读取配置并生成 PBKDF2-SHA256 哈希。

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
  "command_timeout_seconds": 15,
  "local_admin": {
    "username": "admin",
    "password": "replace-with-a-strong-password",
    "display_name": "Local Administrator"
  }
}
```

`configs/postgres.json` 已加入 `.gitignore`，不会提交数据库密码。该文件是保留配置，
不会作为站点 JSON 出现在配置列表中。首次启动会创建 `local` 域管理员并将密码保存为
PBKDF2-SHA256 哈希；后续修改配置文件中的初始密码不会覆盖数据库密码。管理员创建成功后可将
配置中的 `local_admin.password` 清空，并通过用户管理页面修改数据库中的管理员密码。

AD 认证和会话参数继续通过环境变量配置：

```bash
export MAINTAIN_TOOL_AD_AUTH_URL='https://ad-dc-1.lab/auth/token'
export MAINTAIN_TOOL_AD_USER_URL='https://ad-dc-1.lab/auth/getaduser/'
export MAINTAIN_TOOL_AD_VERIFY_SSL='true'
export MAINTAIN_TOOL_SESSION_TTL_HOURS='12'
export MAINTAIN_TOOL_SESSION_COOKIE_SECURE='true'
export MAINTAIN_TOOL_ALLOWED_ORIGINS='https://ops.example.com'
```

`local` 域由所选数据库中的密码哈希完成认证。其他域登录时，后端向 AD API 发送
表单字段 `dc`、`name`、`pwd` 和固定值 `action=auth`；只有已由 local 管理员添加且
启用的 AD 用户才能登录。数据库不保存 AD 密码或 AD API 返回的令牌。

### SSH/SFTP 时长配置

SSH 与 SFTP 的连接、认证、通道和 I/O 时长由 `configs/ssh.json` 控制。后端在建立新连接或
打开新通道时重新读取该文件，因此修改后不需要重启服务。默认值已适当放宽：连接阶段 30 秒，
通道 I/O 与 SFTP 读写 60 秒。

```json
{
  "connect_timeout_seconds": 30.0,
  "banner_timeout_seconds": 30.0,
  "auth_timeout_seconds": 30.0,
  "channel_open_timeout_seconds": 30.0,
  "channel_request_timeout_seconds": 30.0,
  "channel_io_timeout_seconds": 60.0,
  "sftp_channel_open_timeout_seconds": 30.0,
  "sftp_channel_timeout_seconds": 60.0,
  "sftp_pool_idle_seconds": 60,
  "ssh_page_idle_timeout_seconds": 600,
  "ssh_page_idle_prompt_timeout_seconds": 60,
  "remote_command_timeout_seconds": 60.0,
  "keygen_timeout_seconds": 15.0,
  "keepalive_seconds": 30,
  "poll_interval_seconds": 0.2,
  "allow_private_key_export": false
}
```

所有 timeout 字段单位均为秒；`keepalive_seconds` 设为 `0` 可关闭 SSH keepalive。
每个 SSH 会话独立按焦点计时：切换到其他终端标签或离开终端窗口，连续 `ssh_page_idle_timeout_seconds` 秒未获得焦点时，会显示该会话的继续使用确认；
在 `ssh_page_idle_prompt_timeout_seconds` 秒内未确认继续，将仅终止提示对应的 SSH 连接，其他会话不受影响。多个会话超时会依次提示。
SFTP 复用同一个 `ssh_page_idle_timeout_seconds` 空闲时长：从最近一次文件操作结束计时，超时后由后端回收，正在执行的操作不会被空闲回收中断。每次文件操作在同一底层 SSH 连接上配对打开 SFTP 与 SSH 命令子通道；目录元数据扫描、服务器内备份、重命名、创建和删除走 SSH 命令，正文上传、下载和读写走 SFTP。SFTP 租约结束或异常时，配对的命令子通道同时关闭。切换 VM、Service 或离开文件管理页会保留底层连接，返回时可复用。`sftp_pool_idle_seconds` 仅为旧配置兼容字段，不再决定回收时间。关闭浏览器文件管理页或主动退出登录仍执行连接清理。
连接调试分别显示登录用户、远端账号、连接开始时间、持续时长和最后更新时间。

## 5.4 启动服务

```bash
python run.py
```

功能由当前用户的 dev/non-dev 权限决定，不再使用启动参数切换全局模式。

访问：

```text
http://127.0.0.1:8000
```

> 如果未构建前端，首页会提示先执行 `npm install` 与 `npm run build:web`。

---
## 5.5 外部文件日志

使用 Compose 启动时，宿主机 `./logs` 会映射到容器 `/app/logs`：

```yaml
volumes:
  - ./logs:/app/logs
```

服务每天 UTC 零点轮转日志并保留 30 个备份：

- `logs/application.log`：服务启动、运行异常等应用日志。
- `logs/operations.jsonl`：每行一个 JSON 操作记录，包含调用用户、客户端地址、操作目标、结果和耗时；`timestamp` 表示操作开始时间。
- SSH action/shell 记录还包含 site、VM、service/action、远端 SSH 用户、主机和端口。
- HTTP 记录包含方法和路由，但不记录请求体或响应体。
- Action 记录会包含本次提交的 `变量名=变量值`，以便按用户追踪实际运行参数；仍不记录 WebSocket 路径、握手信息、帧内容、终端输入输出、命令正文、密码或私钥。
- 文件操作只记录审计所需的文件路径，不记录上传、下载或远程文件的报文与正文。

可通过环境变量修改目录和级别；容器部署时日志目录应保持在已挂载的 `/app/logs`：

```bash
MAINTAIN_TOOL_LOG_DIR=/app/logs
MAINTAIN_TOOL_LOG_LEVEL=INFO
```

---
## 6. 开发模式

前后端分离开发：

```bash
# 终端1：后端
python run.py

# 终端2：前端开发服务器
npm run dev:web
```

访问：

```text
http://127.0.0.1:5173
```

---

## 6.1 用户与用户组权限

- **local 管理员**：本地密码登录、始终拥有 dev 权限，账号不能删除或禁用。
- **dev 权限**：超级管理员，拥有全部功能，包括用户与权限管理、全部站点、文件、SSH 和私钥导出；忽略用户组、站点范围、远程访问权限和私钥导出开关。以下用户组限制仅作用于 non-dev 用户。
- **用户组**：每个用户至少加入一个组，可加入多个组；组可授权指定站点或全部站点。
- **文件 + 独立 SSH**：组内为同一个联合开关。开启后，该组授权站点可使用文件管理、远程文本编辑、
  VM SSH 和 Service SSH；关闭后仍可查看站点、运行已配置动作和执行健康检查。
- **多组并集**：用户可访问所有所属组授权站点；任一包含该站点的组开启联合开关，即拥有该站点的
  文件和独立 SSH 权限。

升级时，已有 dev 用户会自动加入“Legacy dev access”全站组，已有 non-dev 用户会自动加入
“Legacy standard access”全站组，以保持原有访问行为。

AD 用户由 dev 或 local 管理员通过用户页面添加。创建时后端调用
`GET /auth/getaduser/?dc=...&name=...` 获取显示名、部门、公司和邮箱等资料。

---

## 7. 配置文件说明

站点配置文件保存在 `configs/sites/<site>.json`。只有 `configs/sites/` 目录下的 JSON 文件会被
识别为 site 配置；`configs/` 直属及其他子目录中的文件均为程序配置。站点配置整体结构如下：

```json
{
  "site": "example",
  "tag": "Production",
  "vms": {
    "vm1": {
      "ip": "127.0.0.1",
      "port": 22,
      "user": "root",
      "password": "password",
      "key": "base64_encoded_private_key",
      "jump_site": null,
      "jump_vm": null,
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

目标 VM 可通过 `jump_site` 和 `jump_vm` 选择任意站点中另一台可直接连接的 VM。省略
`jump_site` 时保持兼容，表示跳板位于目标 VM 的当前站点。后端会先登录跳板 VM，再通过 SSH
`direct-tcpip` 通道连接目标 VM；Shell、动作执行、健康检查和 SFTP 均使用该链路。当前仅支持
一层跳板，不能指向自身，也不能选择已经配置了 `jump_vm` 的 VM。重命名站点或跳板 VM 时，
跨站点引用会同步迁移；仍被其他 VM 使用的跳板 VM 或站点不能删除。新增或修改跨站点跳板时，
当前开发用户必须同时具有跳板站点的访问权限和远程访问权限；已有引用可在无跳板站点权限时原样保留。

### 字段说明

- `site`：站点名，同时用于配置文件名
- `tag`：站点分组标签；留空时前端归入「未分类」
- dev 用户可在独立的「TAG 管理」页面新增 TAG、重命名（同步更新关联 Site）、删除未被 Site 使用的 TAG，以及配置或恢复默认颜色。颜色按 TAG 名称共享，左侧资源树的 TAG 标题整行使用对应颜色，并自动调整文字明暗。TAG 名称及颜色保存在 `configs/tag-colors.json`（颜色格式为 `#RRGGBB`）；已有 Site 的 TAG 也会列在管理页。登录后资源树各层默认折叠，搜索时临时展开匹配内容。
- `vms.<vm>.ip/user/port`：远程主机连接信息
- `password`：SSH 登录密码（可选）
- `key`：SSH 私钥（优先，建议为 base64）
- `putty_key`：可选 PuTTY `.ppk` 私钥（原文、base64 或文件路径，仅用于受控导出）
- `jump_site`：可选跳板站点；省略时表示当前站点
- `jump_vm`：可选跳板 VM，必须是未配置上级跳板的直连 VM
- `services.<service>.location`：执行动作时先进入的目录
- `services.<service>.use_sudo`：是否使用 sudo 执行该 Service 的 Action 及全部文件操作，包括列目录、创建、重命名、删除、上传下载、文本读取、保存和版本对比。前端传入服务名，后端读取配置决定权限；VM 模式未选择服务时使用 SSH 用户权限。

文件操作通过配对的 SSH 命令通道执行 sudo，支持免密 sudo 或使用已配置的 SSH 用户密码响应 sudo 提示；不会自动修改远端 sudoers。sudo 目录扫描需要 GNU find。受保护文件的传输和读取会使用远端 `/tmp` 下的随机私有目录（0700）及临时文件（0600），操作结束或失败后尝试清理；连接断开时临时文件可能需要远端清理。sudo 不改变删除规则：目录仍只能删除空目录。
- `actions`：
  - 字符串：直接作为命令执行
  - 对象：`{ script, variables }`，支持 `{{name}}` 占位符

### 变量注入

动作中可使用 `{{varName}}` 占位，执行前由后端替换变量值。
用户首次加载某个 Action 时，系统会把当时的全局默认值复制为该用户的个人运行值；之后两者分离，修改个人值不会回写全局配置，后续修改全局默认值也不会覆盖已有个人值。新增变量会在用户下次加载时补拷贝其默认值。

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
- 当前用户权限模式：`GET /api/mode`
- 版本信息：`GET /api/version`
- 认证：
  - `POST /login`（Swagger UI 登录入口）
  - `POST /api/auth/login`（Web 前端兼容入口，不在 Swagger 中显示）
  - `GET /api/auth/me`
  - `POST /api/auth/logout`
- 用户管理（仅 local 管理员）：
  - `GET /api/users`
  - `GET /api/users/ad-profile`
  - `POST /api/users`
  - `PUT /api/users/{user_id}`
  - `POST /api/users/{user_id}/refresh`
  - `DELETE /api/users/{user_id}`
- 审计日志（仅 dev 模式）：`GET /api/audit/logs`
- 配置管理：
  - `GET /api/configs`
  - `GET /api/configs/{site}`
  - `PUT /api/configs/{site}`
  - `POST /api/configs`
  - `DELETE /api/configs/{site}`
- VM 外部连接（仅 dev 且需有站点访问权限）：
  - `GET /api/configs/{site}/vms/{vm}/connection`
  - `GET /api/configs/{site}/vms/{vm}/connection/script?client=openssh`
  - `GET /api/configs/{site}/vms/{vm}/connection/script?client=putty`
  - `GET /api/configs/{site}/vms/{vm}/connection/key?format=openssh`
  - `GET /api/configs/{site}/vms/{vm}/connection/key?format=putty`

连接信息接口返回主机、端口、用户、可用认证方式、OpenSSH/PuTTY 命令和脚本下载地址，
不会返回密码或私钥原文。OpenSSH 脚本会引用同目录的 `.openssh.key`，PuTTY 脚本会引用同目录的 `.ppk`。
私钥下载允许 dev 和 local 管理员调用；dev 忽略 `allow_private_key_export` 开关（local 管理员始终具有 dev 权限）。接口只导出已配置格式，不会自动把 OpenSSH 私钥
转换为 PPK。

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

除 `POST /login` 和 Web 前端兼容登录入口外，所有 `/api/*`（包括健康检查）与 WebSocket
连接都要求有效登录会话。
HTTP 请求会记录请求方法、路由、状态码、客户端地址、耗时和用户信息；数据库 `created_at` 与文件日志 `timestamp` 均表示操作开始时间。动作执行与
交互终端还会记录 site、VM、service、action 等目标信息，Action 还会按 `变量名=变量值`
记录本次运行参数；密码、AD 令牌和远程文件内容不会进入审计。文件相关操作会分别记录 `file_path` 和
`secondary_file_path`（例如重命名目标、diff 右侧文件或自动备份文件）。审计目标均使用
独立 PostgreSQL 列保存，不使用 JSONB 明细列。
- Service shell：`/ws/shell/{site}/{vm}/{service}`
- VM shell：`/ws/shell/{site}/{vm}`

API 文档：
- Swagger UI：`/docs`
- 兼容入口：`/swagger`（会重定向到 `/docs`）

工具使用自己签发的随机会话 Token，不再读取或写入认证 Cookie。同 IP 的其他端口应用的 Cookie 不会影响本工具。
登录响应包含 `access_token` 和 `token_type: bearer`；HTTP API 使用 `Authorization: Bearer <access_token>`。
前端将 Token 保存到 `sessionStorage`，按协议、主机、端口及标签页隔离；刷新保留，关闭标签页后清除。
文件上传、下载及连接清理请求同样携带此 Header；fetch 请求禁用 Cookie。浏览器可能在同源 XHR 上传或 WebSocket 握手中自动附带 Cookie，后端完全忽略它们。
WebSocket 通过 `Sec-WebSocket-Protocol: maintain-tool.token.<access_token>` 携带凭据，不将 Token 放进 URL；仍校验来源及会话有效性。
服务器保留原有会话过期、注销、用户禁用和权限检查，并只存储 Token 哈希。

Swagger UI：在 `/docs` 执行 `POST /login`，复制响应的 `access_token`，点击 **Authorize** 填入 Token。
Token 缺失、过期、已注销或在数据库中无效时，后端返回 `401`。升级后原 Cookie 登录态不再生效，需要重新登录。
旧 `MAINTAIN_TOOL_SESSION_COOKIE_SECURE` 配置不再控制认证；生产环境仍应使用 HTTPS。

### Grafana POST 审计看板

可导入看板位于 `grafana/dashboards/maintain-tool-post-audit.json`，使用当前 PostgreSQL 中的
`maintain_tool_operation_logs` 表。看板支持按 Site、User 和时间范围筛选，所有变量与面板只读取
`method = 'POST'` 的记录，GET 等其他请求类型不会进入统计。导入及只读数据库权限说明见
`grafana/README.md`。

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

SSH 私钥统一配置与旧站点迁移参见 [统一密钥配置](docs/统一密钥配置.md)。
