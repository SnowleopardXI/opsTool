# 文件编辑器高度回归

运行 `npm run dev:web`，访问 `http://127.0.0.1:5173/tests/browser/file-layout.html`。
这个页面加载真正的 `OperationsConsole` 和 `FileManager`，仅拦截该测试页面的 HTTP 请求，不连接任何远端。

1. 点击 Demo VM → 文件 → 双击 random-0.txt。
2. 文件是固定种子生成的约 6 MB 随机文本，共 30000 行，其中一行有 120000 字符；目录有 1000 项。
3. 依次在 1920×911、1280×600、800×600 窗口检查，跳到文件末尾并输入换行，出现未保存提示。
4. 整页不应纵向或横向增长；长文本、文件树各自滚动。空间不足以同时容纳工具栏和文本时，文本编辑面板自身应可滚动，文本区不能压到 0 高度。
5. 放大窗口后，文本区应再次填满面板剩余空间。

本地浏览器回归发现：修复前 800×600 窗口下未保存文本区高度为 0，面板隐藏溢出；修复后文本区最低 120px，面板在有限高度内滚动。
此页面仅用于开发验证，Vite 正式构建的入口不包含它。

# MinIO 批量操作回归

`tests/browser/oss-bulk.html` 加载真实 `OssManager`，仅使用页面内的脱敏接口替身，可用于浏览器 MCP 验证批量存在性查询、下载的最新 JSON 筛选、文件/目录多选、ZIP 下载就绪与逐项结果。所有未声明的 API 均返回错误，不访问真实 MinIO。下载内容和后端权限由 `tests/test_oss_batch.py` 的隔离 SDK/API 测试验证，页面替身不代表真实远端联调。

`announcements.playwright.cjs` 使用同一浏览器配置验证公告顺序阅读、已读后刷新不弹出、Markdown 安全渲染、管理员发布与失败重试。`announcements.html` 是浏览器 MCP 的独立模拟页面，加载真实公告组件；不代表真实数据库联调。公告存储、会话隔离和权限由 `python3 -m unittest tests.test_announcements -v` 使用临时 SQLite 数据库及真实应用接口验证；不会修改现有数据库。

现有 `oss.playwright.cjs` 同时覆盖弹出工作区中的批量提交、停止、确认/取消删除、只读权限、结果恢复及响应式对话框。运行命令沿用 `playwright.config.cjs`；本机未安装 Playwright 自带浏览器时，可在临时配置中选择已有 Chrome，不修改项目配置。

# 使用手册截图

启动 `npm run dev:web` 后，可访问 `http://127.0.0.1:5173/tests/browser/user-guide.html`。此页面加载真实前端组件，但使用独立的脱敏演示数据，不读取真实配置、不连接后端或远程主机，也不建立 WebSocket。直接查看演示工作台可在 URL 后加 `?authenticated`。

截图脚本需要本机 Google Chrome 与 Playwright。可以在临时目录安装工具，不修改项目依赖：

```sh
npm install --prefix /tmp/maintain-tool-guide --no-package-lock --no-audit --no-fund playwright
PLAYWRIGHT_MODULE=/tmp/maintain-tool-guide/node_modules/playwright/index.mjs node scripts/capture-user-guide.mjs
node scripts/build-user-guide.mjs
```

如果前端服务不在默认端口，通过 `GUIDE_BASE_URL` 指定地址；若项目环境已经安装 Playwright，可省略 `PLAYWRIGHT_MODULE`。

脚本重拍 27 个场景，覆盖登录、资源树、动作、创建与维护 VM/Service、健康检查配置、站点 JSON、密钥与引用、共享脚本、连接调试、Shell、文件和目录操作、站点链接、Tag、用户与权限组。普通页面为 1440×900，长表单与动作面板适当加高；所有图片均使用 1 倍像素比例。

原图及自动测量的标注数据写入 `docs/images/user-guide/`。生成器校验截图与章节集合、编号数量和标注边界后，更新 SVG 标注图、Markdown 与 HTML 手册，保留 Markdown 文末附录。只修改图解文字时编辑 `scripts/build-user-guide.mjs`；维护系统说明时编辑 Markdown 附录。截图日期由截图元数据统一提供，更新复拍日期时同步维护截图脚本与演示数据中的日期。

截图只打开配置表单、菜单和确认窗口，不提交实际维护操作。动作截图停留在确认界面并取消，不作为执行成功的证明。
