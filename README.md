# Ops Tool

一个本地运行的 Web 远程运维工具，用于维护远程操作 JSON、通过 SSH 执行动作、实时显示命令输出，并管理远程文件。

## 功能

- 可视化展示 `site -> vm -> service -> action` 配置树。
- 在浏览器中新增、编辑、保存 JSON 配置，配置文件保存在 `configs/`。
- 通过本地 Python FastAPI 后端调用 SSH，不在浏览器中保存或执行 SSH 逻辑。
- VM 支持上传 SSH 私钥，前端会转成 base64 保存到 JSON 的 `key` 字段。
- SSH 执行日志通过 WebSocket 实时输出到独立可交互 Console 窗口，支持 Ctrl+C 和强制停止。
- 执行 action 前会自动保存当前 JSON 配置，并按保存后的配置内容执行。
- 每个 service 都可以打开一个只连接对应 VM 的交互式 SSH Console，并自动进入该 service 的 `location`。
- 支持在独立 Remote File Editor 窗口中列举远程主机文件，点击 UTF-8 文本配置文件后打开并修改；保存时会先在远程主机按时间戳备份旧版本，勾选 `Use sudo` 或配置 `use_sudo: true` 时会使用 VM 配置的密码走 sudo 保存。
- 远程文件 diff 会在独立对比窗口中左右展示，删除内容标红、增加内容标绿，并支持拿远程文件和浏览器当前编辑草稿比较。
- Remote File Editor 支持上传、下载、重命名远程文件，并显示传输进度。

## 部署方式

当前部署方式已经调整为：**Node/npm 只用于构建前端页面，运行时只启动 Python 服务**。

部署后由一个 Python 进程同时提供：

- Web 页面静态资源。
- 配置管理 API。
- SSH action 执行和 service 交互 shell WebSocket。
- 远程文本配置文件读取、备份保存和 diff 接口。
- 远程文件列举、上传、下载和重命名接口。

### 1. 安装 Python 依赖

```bash
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
```

### 2. 构建前端页面

构建阶段需要 Node/npm，构建完成后会生成 `dist/`，运行时不需要再启动 Vite。

```bash
npm install
npm run build:web
```

### 3. 启动服务

只启动 Python：

```bash
python3 run.py
```

然后打开：

```text
http://127.0.0.1:8000
```

也可以使用脚本启动：

```bash
./run_backend.sh
```

如果未执行前端构建，访问首页时会提示先运行 `npm install` 和 `npm run build:web`。

## 开发模式

开发前端时可以单独启动 Vite，同时保持 Python 后端运行在 `8000` 端口：

```bash
python3 run.py
```

```bash
npm run dev:web
```

然后打开：

```text
http://127.0.0.1:5173
```

## 配置格式

`template.json` 说明了基础结构，实际运行配置保存在 `configs/*.json`：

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

`key` 字段用于保存 SSH 私钥内容的 base64。页面中选中某个 VM 后，可以点击上传私钥文件，前端会自动转成 base64 并写入当前 JSON；点击 `Save JSON` 后才会保存到 `configs/*.json`。

每个 service 可以配置 `use_sudo`。设置为 `true` 时，该 service 的 action 执行和 Remote File Editor 保存文件会使用 sudo；缺省或省略时按 `false` 处理。

后端连接 SSH 时会优先把 `key` 当作 base64 私钥解析并用于登录；如果解析失败，会兼容旧行为，把 `key` 当作本地 key 文件路径使用。key 登录不可用时，后端才会尝试使用 `password` 做 SSH 密码登录。

如果远程命令执行过程中出现 `sudo` 密码提示，后端会默认使用同一个 VM 的 `password` 自动输入 sudo 密码。

`actions` 可以继续使用字符串，也可以使用对象来配置变量。对象格式包含 `script` 和 `variables`。执行时会直接使用 `variables` 中配置的默认值，并把变量值注入到脚本中的 `{{variableName}}` 占位符。

变量值会在后端按 shell 参数进行转义后注入，适合放在命令参数位置，例如 `deploy --version {{version}}`。

如果要把平台变量赋值给 sh/bash 脚本里的变量，可以这样写：

```bash
VERSION={{version}}
ENV={{env}}
./deploy.sh "$VERSION" "$ENV"
```

后端实际执行前会把 `{{version}}`、`{{env}}` 替换为 JSON 中对应变量的值。

`actions` 会作为 bash 命令或脚本内容执行，执行前会先进入对应 service 的 `location` 目录。

## 安全说明

- 后端默认绑定 `127.0.0.1`，仅供本机访问。
- 不要把真实密码、私钥和下载数据提交到 git。
- 优先使用 SSH key，尽量避免在 JSON 中长期保存明文密码。
- `actions` 可以执行任意 bash 命令，只运行可信配置。
