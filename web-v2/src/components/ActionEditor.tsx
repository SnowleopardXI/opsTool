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
import CodeMirror from "@uiw/react-codemirror";
import { StreamLanguage } from "@codemirror/language";
import { shell } from "@codemirror/legacy-modes/mode/shell";

import {
  getActionScript,
  getActionScriptId,
  getActionVariables,
  isSharedAction,
  withActionScript,
  withActionScriptId,
  withActionVariables,
} from "../shared/actionConfig";
import type { ActionValue, SharedScript } from "../shared/types";
import { showUiAlert, showUiPrompt } from "../dialogs";

interface ActionEditorProps {
  action: ActionValue;
  resourceContext: string;
  scripts: SharedScript[];
  theme: "light" | "dark";
  saving: boolean;
  dirty: boolean;
  isLocalAdmin: boolean;
  onChange: (action: ActionValue) => void;
  onSave: () => void;
}

export function ActionEditor({
  action,
  resourceContext,
  scripts,
  theme,
  saving,
  dirty,
  isLocalAdmin,
  onChange,
  onSave,
}: ActionEditorProps) {
  const variables = getActionVariables(action);

  function changeSource(mode: "inline" | "shared") {
    if (mode === "shared") {
      onChange(withActionScriptId(action, getActionScriptId(action) || scripts[0]?.id || ""));
      return;
    }
    onChange(withActionScript(action, getActionScript(action)));
  }

  function changeVariables(next: Record<string, string>) {
    onChange(withActionVariables(action, next));
  }

  async function addVariable() {
    const name = await showUiPrompt("变量名称", "", {
      placeholder: "请输入变量名称",
      context: resourceContext,
    });
    if (!name?.trim()) return;
    const normalized = name.trim();
    if (Object.prototype.hasOwnProperty.call(variables, normalized)) {
      await showUiAlert(`变量 ${normalized} 已存在。`, { context: resourceContext });
      return;
    }
    changeVariables({ ...variables, [normalized]: "" });
  }

  async function renameVariable(name: string) {
    const nextName = await showUiPrompt("新的变量名称", name, { context: resourceContext });
    if (!nextName?.trim() || nextName.trim() === name) return;
    const normalized = nextName.trim();
    if (Object.prototype.hasOwnProperty.call(variables, normalized)) {
      await showUiAlert(`变量 ${normalized} 已存在。`, { context: resourceContext });
      return;
    }
    const { [name]: value, ...remaining } = variables;
    changeVariables({ ...remaining, [normalized]: value });
  }

  function deleteVariable(name: string) {
    const { [name]: _removed, ...remaining } = variables;
    changeVariables(remaining);
  }

  return (
    <section className="action-definition">
      <div className="action-definition-heading">
        <div>
          <strong>执行内容</strong>
          <small>{isLocalAdmin ? "修改服务动作实际执行的脚本和默认变量。" : "修改服务动作实际执行的脚本。"}</small>
        </div>
        <button className="button primary-soft" type="button" onClick={onSave} disabled={saving || !dirty}>
          {saving ? "保存中..." : "保存动作"}
        </button>
      </div>

      <label>
        脚本来源
        <select
          value={isSharedAction(action) ? "shared" : "inline"}
          disabled={saving}
          onChange={(event) => changeSource(event.target.value === "shared" ? "shared" : "inline")}
        >
          <option value="inline">内联脚本</option>
          <option value="shared" disabled={scripts.length === 0}>共享脚本</option>
        </select>
      </label>

      {isSharedAction(action) ? (
        <label>
          共享脚本
          <select
            value={getActionScriptId(action)}
            disabled={saving}
            onChange={(event) => onChange(withActionScriptId(action, event.target.value))}
          >
            <option value="">选择共享脚本...</option>
            {scripts.map((script) => (
              <option value={script.id} key={script.id}>
                {script.name} ({script.id})
              </option>
            ))}
          </select>
        </label>
      ) : (
        <div className="action-script-editor">
          <CodeMirror
            value={getActionScript(action)}
            height="260px"
            theme={theme}
            editable={!saving}
            extensions={[StreamLanguage.define(shell)]}
            basicSetup={{
              lineNumbers: true,
              foldGutter: true,
              highlightActiveLine: true,
              searchKeymap: true,
            }}
            onChange={(script) => onChange(withActionScript(action, script))}
          />
        </div>
      )}

      {isLocalAdmin && <div className="action-default-variables">
        <div className="action-definition-heading compact">
          <div>
            <strong>默认变量</strong>
            <small>执行时仍可为当前用户覆盖这些值。</small>
          </div>
          <button className="button" type="button" onClick={() => void addVariable()} disabled={saving}>添加变量</button>
        </div>
        {Object.entries(variables).map(([name, value]) => (
          <div className="action-variable-edit-row" key={name}>
            <button className="text-button variable-key" type="button" onClick={() => void renameVariable(name)} disabled={saving}>{name}</button>
            <input value={value} disabled={saving} onChange={(event) => changeVariables({ ...variables, [name]: event.target.value })} />
            <button className="text-button danger-text" type="button" onClick={() => deleteVariable(name)} disabled={saving}>删除</button>
          </div>
        ))}
        {Object.keys(variables).length === 0 && <div className="empty-inline">没有默认变量</div>}
      </div>}
    </section>
  );
}
