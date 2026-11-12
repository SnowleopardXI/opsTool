/*
 * code is far away from bugs with Hatsune Miku protecting
 * With Miku's leek and song, bugs fade into silence.
 *
 * Miku Guardian in VSCode
 *               39       39
 *              ┏┓       ┏┓
 *             ┏┛┻━━━━━━━┛┻┓
 *         ♪━━━┫   ◕   ◕   ┣━━━♪
 *             ┃     ▽     ┃
 *             ┃  ネギ ミク ┃
 *             ┗━┓       ┏━┛
 *               ┃       ┗━━━━━┓
 *               ┃  Sing Code  ┣━┓
 *               ┃  Kill BUGs  ┏━┛
 *               ┃  Build OK   ┃
 *               ┗┓┓┏━━━━━━━┳┓┏┛
 *                ┃┫┫       ┃┫┫
 *                ┗┻┛       ┗┻┛
 *
 *         ♪ Miku Miku ni shite ageru ♪
 */
import { createRoot } from "react-dom/client";

import { OssManager } from "./components/OssManager";
import { loadConsoleWorkspace } from "./consoleWorkspaceLoader";
import appStyles from "./styles.css?inline";

export async function openOssWorkspace(
  site: string,
  userId: number,
  onConfigChange: () => Promise<void>,
  popup: Window,
) {
  const workspace = await loadConsoleWorkspace();
  return workspace.openConsoleContent({
    key: `oss:${userId}:${site}`,
    title: `${site} / MinIO / OSS`,
  }, (container) => {
    const document = container.ownerDocument;
    if (!document.getElementById("oss-workspace-styles")) {
      const style = document.createElement("style");
      style.id = "oss-workspace-styles";
      style.textContent = appStyles;
      document.head.prepend(style);
      document.documentElement.dataset.theme = "dark";
    }
    const root = createRoot(container);
    root.render(<OssManager site={site} onConfigChange={onConfigChange} targetWindow={popup} />);
    return () => root.unmount();
  }, popup);
}
