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
import { oneDark } from "@codemirror/theme-one-dark";
import { EditorView } from "@codemirror/view";

interface Props {
  value: string;
  onChange: (value: string) => void;
  readOnly?: boolean;
  placeholder?: string;
  minHeight?: string;
  theme?: "light" | "dark";
}

const shellExtensions = [StreamLanguage.define(shell), EditorView.lineWrapping];

export function ShellScriptEditor({
  value,
  onChange,
  readOnly = false,
  placeholder,
  minHeight = "160px",
  theme = "light",
}: Props) {
  return (
    <div className="shell-code-editor-wrap" style={{ minHeight }}>
      <CodeMirror
        className="shell-code-editor"
        value={value}
        theme={theme === "dark" ? oneDark : undefined}
        extensions={shellExtensions}
        editable={!readOnly}
        basicSetup={{
          lineNumbers: true,
          highlightActiveLine: false,
          foldGutter: false,
          dropCursor: false,
        }}
        onChange={onChange}
        placeholder={placeholder}
      />
    </div>
  );
}
