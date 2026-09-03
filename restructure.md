
# 运维管理后台 UI 重构 Skill

```md
---
name: operations-console-ui-refactor
description: >
  用于基于现有后台接口和现有前端代码，对运维管理平台进行 UI 重构。
  核心功能包括 VM 分组、主机管理、服务管理、运维动作执行、
  Web Shell、文件管理、用户管理和权限管理。
  必须以现有 API、数据模型、鉴权逻辑和业务流程为事实来源，
  不允许为了 UI 重构任意修改后端接口。
---

# Operations Console UI Refactor Skill

## 1. Skill 定位

本 Skill 用于：

- 重构已有运维管理后台 UI
- 改善页面信息架构
- 提高日常运维操作效率
- 保留并复用现有后台 API
- 保留现有权限模型
- 保留现有业务流程
- 在不破坏已有功能的情况下逐步重构前端

该系统是：

Developer Tool / Operations Console / Internal Admin Tool

不是：

- 官网
- Marketing Dashboard
- 数据展示大屏
- 普通 CRUD Admin Template

UI 风格应偏向：

- GitLab
- Kubernetes Dashboard
- Portainer
- Rancher
- Grafana Administration
- Sentry
- SonarQube

重点是：

高信息密度
快速定位
低操作路径
状态清晰
危险操作明确
权限可见
```

---

# 2. 最重要原则：API First

```md
# API First Refactor Principle

在实现或重构任何 UI 之前，必须首先分析现有代码。

必须优先确认：

1. 当前页面调用了哪些 API
2. API URL
3. HTTP Method
4. Request 参数
5. Response 数据结构
6. 分页方式
7. 查询过滤方式
8. 错误返回结构
9. 权限判断方式
10. WebSocket / SSE / 长连接接口
11. Shell 使用的通信方式
12. 文件上传下载接口
13. 服务动作执行接口
14. 用户 / Role / Permission API

禁止：

- 为了 UI 自己创建不存在的 API
- 猜测字段
- 修改后端字段名称
- 修改 HTTP Method
- 修改已有 API Path
- 用 Mock API 替换真实 API
- 把已有后端逻辑移到前端重新实现
```

---

# 3. Agent 工作顺序

Agent 不得直接开始改页面。

必须按以下顺序执行：

```text
Step 1
分析现有项目目录

↓

Step 2
定位现有 API Client / Service / Request 封装

↓

Step 3
整理现有 API

↓

Step 4
整理现有数据模型

↓

Step 5
整理现有页面功能

↓

Step 6
整理现有权限控制逻辑

↓

Step 7
建立 UI 信息架构

↓

Step 8
拆分组件

↓

Step 9
逐页面重构

↓

Step 10
复用原接口联调

↓

Step 11
验证原有功能无回归
```

如果发现接口信息不足：

**先查代码。**

不要直接猜。

---

# 4. 重构前必须输出 API Mapping

开发前先生成类似：

```text
VM

GET /api/vms
GET /api/vms/:id
POST /api/vms/:id/action


VM Group

GET /api/vm-groups
POST /api/vm-groups
PUT /api/vm-groups/:id
DELETE /api/vm-groups/:id


Service

GET /api/vms/:id/services
POST /api/vms/:id/services/:service/action


Shell

WS /api/vms/:id/shell


Files

GET /api/vms/:id/files
POST /api/vms/:id/files/upload
GET /api/vms/:id/files/download


Users

GET /api/users
POST /api/users


Roles

GET /api/roles


Permissions

GET /api/permissions
```

注意：

以上只是格式示例。

实际实现必须完全来源于现有项目代码。

---

# 5. 整体信息架构

系统核心层级：

```text
Operations Console

├── VM Groups
│
├── VM
│   ├── Overview
│   ├── Services
│   ├── Actions
│   ├── Shell
│   ├── Files
│   └── Activity
│
├── Service Management
│
├── Users
│
└── Permissions
```

用户操作路径：

```text
VM Group
   ↓
VM
   ↓
查看状态
   ↓
服务
   ↓
执行动作
   ↓
查看执行结果
```

或者：

```text
VM
 ↓
Shell
```

或者：

```text
VM
 ↓
File Manager
```

---

# 6. 页面整体布局

继续沿用现有页面设计语言：

```text
┌───────────────┬─────────────────────────────────────┐
│               │ Top Header                          │
│ Sidebar       ├─────────────────────────────────────┤
│               │ Status Summary                      │
│ VM Groups     ├─────────────────────────────────────┤
│               │ Main Workspace                      │
│ VM Tree       │                                     │
│               │                                     │
│               │                                     │
└───────────────┴─────────────────────────────────────┘
```

Desktop First。

推荐：

```css
.sidebar {
  width: 220px;
}

.main {
  flex: 1;
  min-width: 0;
}
```

---

# 7. Sidebar 设计

左侧 Sidebar 不再是：

翻译文件树。

改为：

```text
Operations Console

← 返回工作台

资源视图

全部主机             32
运行                 27
异常                  3
离线                  2

VM 分组

▼ Production
   web-prod-01
   web-prod-02
   api-prod-01

▼ Testing
   test-api-01
   test-web-01

▼ Development
   dev-server-01
```

---

# 8. VM Group Tree

VM 分组作为主要导航结构。

结构：

```text
▼ Production                 12
   ● prod-web-01              RUNNING
   ● prod-web-02              RUNNING
   ● prod-api-01              WARNING

▼ Testing                     8
   ● test-app-01              RUNNING
   ● test-db-01               OFFLINE
```

支持：

- 展开分组
- 收起分组
- 选中 VM
- 搜索 VM
- 根据状态过滤
- Group 数量统计

---

# 9. VM 状态颜色

状态颜色必须统一：

Running：

```text
绿色
#16A34A
```

Warning：

```text
橙色
#F59E0B
```

Error：

```text
红色
#DC2626
```

Offline：

```text
灰色
#98A2B3
```

Executing：

```text
蓝色
#2563EB
```

禁止为了美观加入过多业务状态颜色。

---

# 10. VM Header

用户选择 VM 后：

顶部显示：

```text
prod-web-01

[Running]

IP: 10.40.172.12

Ubuntu 24.04

最近通信：
2026-09-03 19:42

[刷新]
[执行动作 ▼]
[打开 Shell]
```

Header 左侧：

VM 基本信息。

Header 右侧：

核心操作。

---

# 11. VM 主页面

VM Detail 推荐 Tabs：

```text
概览
服务
动作记录
Shell
文件
```

不建议把全部内容放一个巨大页面。

---

# 12. VM Overview

Overview 用于快速判断机器是否正常。

统计卡：

```text
运行状态

Running
```

```text
CPU

36%
```

```text
Memory

4.2 / 8 GB
```

```text
Disk

78%
```

如果现有接口没有 CPU / Memory / Disk：

不得自行增加。

只显示现有 API 能够提供的数据。

---

# 13. VM 基本信息

建议展示：

```text
Hostname

IP

OS

Kernel

Architecture

Environment

VM Group

Agent Version

Last Seen
```

同样：

只使用现有 API 中存在的数据。

---

# 14. Service Management

服务管理是核心模块。

表格结构：

| 服务 | 状态 | PID | Startup | 最近变化 | 操作 |
|---|---|---:|---|---|---|

例如：

```text
nginx

Running

PID 2481

enabled

2h ago

[Restart]
[Stop]
[Logs]
```

---

# 15. Service Row

每个 Service Row 推荐展示：

```text
nginx

systemd service

Running

pid 2481
```

操作：

```text
启动
停止
重启
查看日志
```

如果后台支持：

```text
reload
enable
disable
```

才允许显示。

Agent 不允许根据 systemd 常识自动加入接口不存在的动作。

---

# 16. Service Action

动作点击：

```text
Restart
```

调用现有后台：

```text
service action API
```

UI 状态：

```text
Idle
 ↓
Executing
 ↓
Success / Failed
```

执行过程中按钮：

```text
重启中...
```

禁止重复点击。

---

# 17. 危险动作确认

以下动作通常属于高风险：

```text
VM Shutdown
VM Reboot
Service Stop
Delete File
Delete User
Permission Change
```

UI 必须增加确认。

示例：

```text
确认重启 prod-web-01？

该操作可能造成正在运行的服务中断。

[取消]

[确认重启]
```

---

# 18. VM Actions

建议单独提供：

```text
执行动作
```

Action Menu。

例如：

```text
Ping
Refresh Status

Restart Agent

Reboot

Shutdown

Custom Action
```

但具体 Action 内容：

必须读取现有后台支持的动作。

---

# 19. Generic Action Execution

如果后端存在通用动作接口：

UI 可以使用：

```text
Action Runner
```

结构：

```text
动作

Restart Docker

目标

prod-web-01

参数

service=docker

[执行]
```

执行后展示：

```text
Executing...

↓

Success
```

或者：

```text
Failed

exit code: 1

stderr:
...
```

---

# 20. Action Result Drawer

所有异步任务建议统一使用：

右侧 Drawer。

显示：

```text
Action

restart_service

Target

prod-web-01

Status

Success

Started At

19:30:12

Duration

1.3s

Output

...
```

---

# 21. Shell

Shell 是 VM 页面核心工具。

不要使用普通 textarea 模拟 Terminal。

必须使用实际 terminal component。

推荐：

xterm.js

如果项目已经存在 Terminal Library：

优先继续使用现有实现。

---

# 22. Shell 布局

Shell 页面：

```text
prod-web-01

Shell

Session Connected

─────────────────────────────

root@prod-web-01:~#
```

工具栏：

```text
Session

Shell Type

Reconnect

Clear

Fullscreen
```

---

# 23. Shell API

重构前必须确认：

Shell 使用：

```text
WebSocket

SSE

HTTP polling

SSH Gateway
```

不得修改通信机制。

如果现有：

```text
WebSocket
```

必须复用。

---

# 24. Shell 状态

明确展示：

```text
Connecting

Connected

Disconnected

Reconnecting

Failed
```

断线时：

不要显示空白 Terminal。

需要：

```text
Shell connection lost.

[Reconnect]
```

---

# 25. File Manager

文件管理页面使用：

```text
Tree + File Table
```

而不是卡片。

布局：

```text
┌────────────────┬──────────────────────────────┐
│ Directory Tree │ Current Directory            │
│                │                              │
│ /              │ Name   Size   Modified       │
│ ├ etc          │                              │
│ ├ home         │                              │
│ ├ opt          │                              │
│ └ var          │                              │
└────────────────┴──────────────────────────────┘
```

---

# 26. File Table

列：

```text
Name
Type
Size
Owner
Permission
Modified
Actions
```

如果接口没有 Owner：

不显示。

如果没有 Permission：

不显示。

---

# 27. File Operations

根据现有 API 提供：

```text
Open

Download

Upload

Rename

Move

Copy

Delete

Create Folder

Edit
```

只能显示后端真正支持的操作。

---

# 28. Text File Editor

如果后台支持文件读取和写入：

可提供文件编辑器。

推荐：

Monaco Editor

或者项目已有 Editor。

支持：

```text
JSON
YAML
Shell
Python
JavaScript
Config
Plain Text
```

保存之前展示：

```text
Unsaved changes
```

---

# 29. 用户管理

系统级菜单：

```text
用户与权限

├── Users
├── Roles
└── Permissions
```

---

# 30. Users

用户表：

| 用户 | 状态 | Role | Last Login | Created | 操作 |
|---|---|---|---|---|---|

操作：

```text
查看
编辑
禁用
删除
重置密码
```

仅显示后端支持的功能。

---

# 31. Role Management

Role 页面：

```text
Admin

Operator

Viewer
```

每个 Role 显示：

```text
Role Name

Description

Users

Permissions
```

---

# 32. Permission Management

推荐权限模型展示：

```text
VM

☑ view

☑ execute_action

☑ shell

☑ file_read

☐ file_write


Service

☑ view

☑ start

☑ stop

☑ restart


Users

☐ create

☐ edit

☐ delete
```

实际 permission key：

完全使用后端返回值。

禁止转换后发送一个前端自己创建的权限字符串。

---

# 33. RBAC

任何 Action Button 是否显示：

必须使用现有权限逻辑。

例如：

```ts
can('vm.shell')
```

或现有：

```ts
hasPermission(...)
```

不得用：

```ts
user.role === 'admin'
```

替代成熟权限模型。

---

# 34. Top Header

全局 Header 推荐：

```text
Operations Console

当前环境：
Production

[Refresh]

[User]
```

如果已有：

Environment / Cluster / Region

可以保留。

---

# 35. Dashboard Summary

首页可以显示：

```text
VM

32
```

```text
Running

27
```

```text
Warning

3
```

```text
Offline

2
```

再下面：

```text
VM Table
```

而不是加入大量无关 Chart。

---

# 36. VM List

主要表格：

| VM | Group | IP | Status | Services | Last Seen | 操作 |
|---|---|---|---|---:|---|---|

例如：

```text
prod-web-01

Production

10.40.172.12

Running

8 / 8

2 min ago

[详情] [...]
```

---

# 37. 搜索和过滤

工具栏：

```text
[搜索 VM / IP / Hostname...]

[VM Group ▼]

[Status ▼]

[Environment ▼]

[Refresh]
```

搜索使用：

```text
debounce 300ms
```

如果后台支持服务端搜索：

必须使用 Server-side Query。

不要把所有数据取回来前端过滤。

---

# 38. Pagination

如果现有 API 使用分页：

UI 必须保持分页。

例如：

```text
page
pageSize
total
```

或者：

```text
offset
limit
```

不得为了开发方便一次拉全部数据。

---

# 39. Layout Visual Style

沿用当前后台截图风格。

Background：

```css
#F7F8FA
```

Panel：

```css
#FFFFFF
```

Border：

```css
#E2E5EA
```

Primary：

```css
#651FFF
```

Text Primary：

```css
#111827
```

Text Secondary：

```css
#667085
```

---

# 40. 紫色的用途

Purple 只用于：

```text
Selected Navigation

Primary CTA

Active Tab

Focus

Primary Action
```

不要所有按钮都是紫色。

运维状态应该使用：

绿 / 黄 / 红 / 灰。

---

# 41. 表格优先

页面主要内容优先使用：

Table。

不要：

```text
VM Card
VM Card
VM Card
```

因为机器较多时会造成：

低信息密度。

推荐：

```text
一屏展示 10~15 台 VM
```

---

# 42. 操作按钮

普通操作：

```text
详情
日志
Shell
文件
```

建议：

Neutral / Soft Primary。

危险操作：

```text
Stop
Reboot
Shutdown
Delete
```

不要放成高饱和永久红色大按钮。

可以：

```text
More Menu
```

然后在菜单内显示红色文字。

---

# 43. 推荐组件结构

```text
OperationsConsole

├── AppSidebar
│   ├── Navigation
│   ├── VmStatusNavigation
│   └── VmGroupTree
│
├── AppHeader
│
└── MainContent
```

VM：

```text
VmPage

├── VmHeader
│
├── VmTabs
│
├── VmOverview
│
├── ServiceList
│
├── ActionHistory
│
├── VmShell
│
└── FileManager
```

---

# 44. Service Components

```text
ServiceList

├── ServiceToolbar

├── ServiceTable

│   └── ServiceRow

├── ServiceActionDialog

└── ServiceLogDrawer
```

---

# 45. Shell Components

```text
ShellPage

├── ShellToolbar

├── ShellTerminal

└── ShellConnectionStatus
```

---

# 46. File Components

```text
FileManager

├── FileBreadcrumb

├── DirectoryTree

├── FileToolbar

├── FileTable

├── FileEditor

├── UploadDialog

└── FileActionDialog
```

---

# 47. User Components

```text
UserManagement

├── UserTable
├── UserEditor

RoleManagement

├── RoleTable
├── RoleEditor
└── PermissionMatrix
```

---

# 48. API Layer

UI Component 禁止直接散落：

```ts
fetch('/api/xxx')
```

必须使用现有 API Layer。

例如现有项目如果是：

```text
api/
services/
requests/
repositories/
```

继续复用。

推荐结构：

```text
api

├── vmApi
├── serviceApi
├── shellApi
├── fileApi
└── userApi
```

但是：

如果现有项目已经有 API Layer，

优先重构复用，

不要为了结构漂亮重新写第二套 API Client。
```

---

# 49. 现有接口适配原则

如果后端：

```json
{
  "code": 0,
  "message": "success",
  "data": {}
}
```

继续兼容。

不要擅自修改成：

```json
{
  "success": true
}
```

如果 API 返回：

```text
snake_case
```

除非现有项目已有 Adapter，

否则不要为了 UI 改字段。

---

# 50. State Management

优先复用现有：

```text
Redux
Pinia
Vuex
Zustand
React Query
SWR
```

禁止无意义引入第二套状态库。

---

# 51. Refactor，而不是 Rewrite

Agent 的目标：

```text
Refactor existing UI
```

而不是：

```text
Rewrite entire application
```

必须尽可能保留：

```text
现有路由

API

鉴权

Store

数据模型

业务方法

WebSocket

Shell

文件接口
```

主要修改：

```text
Layout

Component organization

Visual hierarchy

Interaction design

Table UX

Navigation UX
```

---

# 52. 迁移策略

不要一次重写整个项目。

推荐：

```text
Phase 1

Layout / Sidebar / Header

↓

Phase 2

VM List

↓

Phase 3

VM Detail

↓

Phase 4

Service Management

↓

Phase 5

Shell

↓

Phase 6

File Manager

↓

Phase 7

Users & RBAC
```

每一阶段：

必须保证现有功能可使用。

---

# 53. Loading

数据加载：

使用：

```text
Skeleton
```

或：

```text
Table Loading
```

不要全页面 Spinner。

---

# 54. Error Handling

接口失败时：

不要：

```text
console.error()
```

之后什么都不显示。

需要 UI：

```text
获取 VM 列表失败

Backend API returned 500.

[Retry]
```

---

# 55. Action Feedback

执行：

```text
Restart Service
```

必须明确状态。

例如：

```text
Restart request sent
```

随后：

```text
Restart successful
```

或者：

```text
Restart failed

systemctl returned exit code 1
```

---

# 56. Audit / Operation History

如果现有接口支持：

应该提供：

```text
操作记录
```

显示：

```text
User

Action

Target

Time

Result
```

例如：

```text
admin

restart_service

prod-web-01 / nginx

19:32

Success
```

---

# 57. Shell 安全 UI

Shell 页面必须明确显示当前机器：

```text
Production

prod-web-01

10.40.172.12
```

避免用户误操作机器。

如果环境是：

Production

建议视觉提示：

```text
Production
```

但不要大面积红色背景。

---

# 58. 文件管理安全

危险文件操作：

```text
Delete

Overwrite

Move
```

必须有确认。

重要文件写入：

如果后端支持 Preview / Diff：

优先展示。

---

# 59. 权限敏感操作

如果没有权限：

推荐：

Disable 或不显示。

具体行为保持与当前系统一致。

不要出现：

按钮能点击

↓

后端返回 403

才告诉用户没有权限

除非当前系统本身就是这么设计的。

---

# 60. UI 信息密度

目标：

1440px Desktop：

```text
Sidebar

220px

Main content

≈ 1200px
```

VM Table：

一屏：

```text
10~15 rows
```

Service Table：

一屏：

```text
8~12 rows
```

不要使用过大的：

Padding
Button
Heading
Card

---

# 61. 字体

推荐：

```css
font-family:
Inter,
"PingFang SC",
"Microsoft YaHei",
Arial,
sans-serif;
```

Page Title：

```text
15~16px
600 / 700
```

Table：

```text
11~12px
```

Metadata：

```text
10~11px
```

---

# 62. Strict UI Constraints

DO NOT redesign this system as a generic SaaS dashboard.

DO NOT:

- replace VM table with cards
- remove VM group tree
- hide core operations
- create oversized statistics
- add unnecessary charts
- introduce strong gradients
- use excessive shadows
- rewrite backend APIs
- invent API fields
- invent service actions
- invent VM status
- modify permission keys
- bypass existing RBAC
- replace existing Shell protocol
- replace existing File APIs
- create a second API abstraction layer without reason
- rewrite the whole application when refactor is sufficient

Prioritize:

information density > decoration

operational efficiency > animation

existing backend contract > frontend convenience

clear machine context > visual minimalism

safe operations > fewer confirmation steps
```

---

# 63. Agent 必须首先进行现状分析

收到项目后，Agent 第一阶段不得修改代码。

需要先输出：

```text
1. 当前前端技术栈

2. 当前页面路由

3. API 调用层

4. VM API

5. Service API

6. Shell API

7. File API

8. User API

9. Role / Permission API

10. 当前页面组件关系

11. 可以直接复用的组件

12. 建议重构的组件

13. 可能存在的兼容风险
```

然后才进入实施。

---

# 64. Agent 判断规则

遇到：

```text
UI 设计要求
```

与：

```text
现有后台接口能力
```

冲突时：

优先级必须为：

```text
1. 后台真实能力

2. 现有业务逻辑

3. 用户提供的 UI 要求

4. 本 Skill

5. Agent 自己的设计偏好
```

例如：

UI 希望有：

```text
Restart VM
```

但是后台根本没有 Restart VM API。

结果应该是：

```text
不展示 Restart VM
```

而不是：

自己创建一个假的 Restart API。

---

# 65. 完成标准

重构完成必须满足：

- VM 分组可正常使用
- VM 状态正确
- 原 API 调用行为保持一致
- 服务列表正确
- 服务动作正确
- Shell 可以正常连接
- Shell 断线处理正确
- 文件浏览正常
- 文件操作正常
- 用户管理正常
- 权限控制正确
- 原有鉴权逻辑未破坏
- 无虚构 API
- 无虚构字段
- 无明显功能回归
- 页面风格统一
- 高信息密度
- Desktop 使用效率高
```

---

## 我建议页面最终长这样

结合你目前这套后台 UI，最适合调整成：

```text
┌──────────────────────────────────────────────────────────────┐
│ Operations Console                                          │
├──────────────┬───────────────────────────────────────────────┤
│              │ prod-web-01    ● Running                     │
│ 全部主机 32  │ 10.40.172.12 · Production                   │
│ 运行     27  │                              Shell  执行动作 ▼│
│ 异常      3  ├───────────────────────────────────────────────┤
│ 离线      2  │                                               │
│              │ CPU      Memory      Disk      Services       │
│ VM 分组      │ 36%      4.2/8G      78%       8 / 8          │
│              │                                               │
│ ▼ Production├───────────────────────────────────────────────┤
│   web-01     │ 概览   服务   动作记录   Shell   文件         │
│   web-02     ├───────────────────────────────────────────────┤
│   api-01     │                                               │
│              │ 服务     状态      PID       Startup   操作   │
│ ▼ Testing    │ nginx    Running   2481      enabled   ...    │
│   test-01    │ docker   Running   1082      enabled   ...    │
│   test-02    │ agent    Running   431       enabled   ...    │
│              │                                               │
└──────────────┴───────────────────────────────────────────────┘
```

这里特别建议你保持当前截图的几个设计特征：

**左侧资源树 + 顶部对象信息 + 中间状态概览 + 下方高密度表格。**

只是把：

```text
源文件目录
```

换成：

```text
VM Group / VM
```

把：

```text
Localization Table
```

换成：

```text
Service Table
```

而 `Shell`、`文件管理` 不适合塞到服务表里，应该作为 **VM Detail 的一级 Tab**。

还有一个关键点：既然你的要求是“**按照现有后台接口实现进行重构现有 UI**”，给 Coding Agent 时最好第一句话再加：

> **不要先写代码。先检查当前项目实现，整理现有 API、数据模型、路由、权限、WebSocket 和文件接口；在确认现有能力后输出重构方案，然后基于原接口逐步重构 UI。**

这样能明显减少 Agent “UI 做得很好看，但是把后端重新发明了一遍”的问题。