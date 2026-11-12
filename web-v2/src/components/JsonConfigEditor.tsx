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
import { useEffect, useState } from "react";
import CodeMirror from "@uiw/react-codemirror";
import { json } from "@codemirror/lang-json";

import type { SiteConfig } from "../shared/types";

interface JsonConfigEditorProps {
  config: SiteConfig;
  saving: boolean;
  onSave: (config: SiteConfig) => Promise<void>;
  onDirtyChange: (dirty: boolean) => void;
  theme: "light" | "dark";
}

export function JsonConfigEditor({ config, saving, onSave, onDirtyChange, theme }: JsonConfigEditorProps) {
  const initialValue = JSON.stringify(config, null, 2);
  const [value, setValue] = useState(initialValue);
  const [savedValue, setSavedValue] = useState(initialValue);
  const [error, setError] = useState("");

  useEffect(() => {
    const nextValue = JSON.stringify(config, null, 2);
    setValue(nextValue);
    setSavedValue(nextValue);
    setError("");
  }, [config]);

  useEffect(() => {
    onDirtyChange(value !== savedValue);
  }, [onDirtyChange, savedValue, value]);

  async function save() {
    setError("");
    try {
      const parsed = JSON.parse(value) as SiteConfig;
      if (parsed.site !== config.site) {
        throw new Error("站点名称不能在 JSON 编辑器中修改。");
      }
      if (!parsed.vms || typeof parsed.vms !== "object") {
        throw new Error("配置必须包含 vms 对象。");
      }
      await onSave(parsed);
      const nextValue = JSON.stringify(parsed, null, 2);
      setValue(nextValue);
      setSavedValue(nextValue);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  }

  return (
    <section className="panel config-editor-panel">
      <div className="panel-heading">
        <div>
          <h3>站点配置</h3>
          <p>编辑后端已支持的 VM、健康检查、服务和动作字段；站点名称保持不变。</p>
        </div>
        <button className="button primary" type="button" onClick={() => void save()} disabled={saving}>
          {saving ? "保存中..." : "保存配置"}
        </button>
      </div>
      {error && <div className="error-banner">{error}</div>}
      <CodeMirror
        value={value}
        height="620px"
        theme={theme}
        extensions={[json()]}
        onChange={setValue}
        basicSetup={{ foldGutter: true, lineNumbers: true, highlightActiveLine: true }}
      />
    </section>
  );
}
