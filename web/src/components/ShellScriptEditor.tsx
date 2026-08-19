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
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";
import CodeMirror from "@uiw/react-codemirror";
import { StreamLanguage } from "@codemirror/language";
import { shell } from "@codemirror/legacy-modes/mode/shell";
import { oneDark } from "@codemirror/theme-one-dark";
import type { Extension } from "@codemirror/state";
import { Decoration, EditorView } from "@codemirror/view";

interface Props {
  value: string;
  onChange: (value: string) => void;
  readOnly?: boolean;
  placeholder?: string;
  minHeight?: string;
  theme?: "light" | "dark";
}

const shellExtensions = [StreamLanguage.define(shell), EditorView.lineWrapping];

interface TextMatch {
  from: number;
  to: number;
}

function collectTextMatches(text: string, needle: string): TextMatch[] {
  const normalizedNeedle = needle.trim().toLowerCase();
  if (!normalizedNeedle) return [];

  const normalizedText = text.toLowerCase();
  const matches: TextMatch[] = [];
  let fromIndex = 0;
  while (fromIndex <= normalizedText.length - normalizedNeedle.length) {
    const index = normalizedText.indexOf(normalizedNeedle, fromIndex);
    if (index < 0) break;
    matches.push({ from: index, to: index + normalizedNeedle.length });
    fromIndex = index + Math.max(1, normalizedNeedle.length);
  }
  return matches;
}

export function ShellScriptEditor({
  value,
  onChange,
  readOnly = false,
  placeholder,
  minHeight = "160px",
  theme = "light",
}: Props) {
  const [searchPanelVisible, setSearchPanelVisible] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [activeSearchMatchIndex, setActiveSearchMatchIndex] = useState(0);
  const [searchPanelPosition, setSearchPanelPosition] = useState({ x: 12, y: 12 });
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const editorViewRef = useRef<EditorView | null>(null);
  const editorWrapRef = useRef<HTMLDivElement | null>(null);
  const searchMatches = useMemo(() => collectTextMatches(value, searchQuery), [value, searchQuery]);
  const searchHighlightExtension = useMemo<Extension>(() => {
    const decorations = searchMatches.map((match, index) =>
      Decoration.mark({
        class: index === activeSearchMatchIndex ? "cm-search-match cm-search-match-active" : "cm-search-match",
      }).range(match.from, match.to),
    );
    return EditorView.decorations.of(Decoration.set(decorations));
  }, [activeSearchMatchIndex, searchMatches]);
  const extensions = useMemo(
    () => [...shellExtensions, searchHighlightExtension],
    [searchHighlightExtension],
  );

  useEffect(() => {
    if (!searchPanelVisible) return;
    if (!searchQuery.trim() || searchMatches.length === 0) {
      setActiveSearchMatchIndex(0);
      return;
    }
    const nextIndex = Math.min(activeSearchMatchIndex, searchMatches.length - 1);
    if (nextIndex !== activeSearchMatchIndex) {
      setActiveSearchMatchIndex(nextIndex);
    }
    const match = searchMatches[nextIndex];
    const view = editorViewRef.current;
    if (!view) return;
    view.dispatch({ effects: EditorView.scrollIntoView(match.from, { y: "center" }) });
  }, [searchPanelVisible, searchQuery, searchMatches, activeSearchMatchIndex]);

  function revealSearchMatch(index: number) {
    if (searchMatches.length === 0) return;
    const normalizedIndex = ((index % searchMatches.length) + searchMatches.length) % searchMatches.length;
    setActiveSearchMatchIndex(normalizedIndex);
    const match = searchMatches[normalizedIndex];
    editorViewRef.current?.dispatch({ effects: EditorView.scrollIntoView(match.from, { y: "center" }) });
  }

  function jumpSearchMatch(step: 1 | -1) {
    revealSearchMatch(activeSearchMatchIndex + step);
  }

  function openSearchPanel() {
    setSearchPanelVisible(true);
    const ownerWindow = editorWrapRef.current?.ownerDocument.defaultView ?? window;
    const panelWidth = Math.min(360, ownerWindow.innerWidth - 24);
    setSearchPanelPosition({ x: Math.max(12, ownerWindow.innerWidth - panelWidth - 12), y: 12 });
    const view = editorViewRef.current;
    if (view && !searchQuery.trim()) {
      const { from, to } = view.state.selection.main;
      if (from !== to) {
        const selectedText = view.state.sliceDoc(from, to).trim();
        if (selectedText && !selectedText.includes("\n")) {
          setSearchQuery(selectedText);
        }
      }
    }
    ownerWindow.setTimeout(() => {
      searchInputRef.current?.focus();
      searchInputRef.current?.select();
    }, 0);
  }

  function closeSearchPanel() {
    setSearchPanelVisible(false);
    editorViewRef.current?.focus();
  }

  function startSearchPanelDrag(event: ReactPointerEvent<HTMLDivElement>) {
    if (event.button !== 0) return;
    event.preventDefault();
    const startX = event.clientX;
    const startY = event.clientY;
    const startLeft = searchPanelPosition.x;
    const startTop = searchPanelPosition.y;
    const ownerWindow = event.currentTarget.ownerDocument.defaultView ?? window;

    function onPointerMove(moveEvent: PointerEvent) {
      const panelWidth = Math.min(360, ownerWindow.innerWidth - 24);
      const maxLeft = Math.max(12, ownerWindow.innerWidth - panelWidth - 12);
      const maxTop = Math.max(12, ownerWindow.innerHeight - 46);
      const nextLeft = Math.min(maxLeft, Math.max(12, startLeft + moveEvent.clientX - startX));
      const nextTop = Math.min(maxTop, Math.max(12, startTop + moveEvent.clientY - startY));
      setSearchPanelPosition({ x: nextLeft, y: nextTop });
    }

    function onPointerUp() {
      ownerWindow.removeEventListener("pointermove", onPointerMove);
      ownerWindow.removeEventListener("pointerup", onPointerUp);
    }

    ownerWindow.addEventListener("pointermove", onPointerMove);
    ownerWindow.addEventListener("pointerup", onPointerUp);
  }

  return (
    <div
      className="shell-code-editor-wrap"
      style={{ minHeight }}
      ref={editorWrapRef}
      onKeyDownCapture={(event) => {
        const key = event.key.toLowerCase();
        if ((event.metaKey || event.ctrlKey) && key === "f") {
          event.preventDefault();
          event.stopPropagation();
          openSearchPanel();
          return;
        }
        if (event.key === "F3") {
          event.preventDefault();
          event.stopPropagation();
          if (!searchPanelVisible) {
            openSearchPanel();
            return;
          }
          jumpSearchMatch(event.shiftKey ? -1 : 1);
        }
      }}
    >
      {searchPanelVisible ? (
        <div className="shell-floating-find-panel" style={{ left: searchPanelPosition.x, top: searchPanelPosition.y }}>
          <div className="shell-floating-find-header" onPointerDown={startSearchPanelDrag}>
            <span>Find</span>
            <button
              type="button"
              onPointerDown={(event) => event.stopPropagation()}
              onClick={closeSearchPanel}
              title="Close search"
            >
              ×
            </button>
          </div>
          <div className="shell-floating-find-body" onKeyDown={(event) => event.stopPropagation()}>
            <input
              ref={searchInputRef}
              value={searchQuery}
              onChange={(event) => setSearchQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  jumpSearchMatch(event.shiftKey ? -1 : 1);
                  return;
                }
                if (event.key === "Escape") {
                  event.preventDefault();
                  closeSearchPanel();
                }
              }}
              placeholder="Search in script..."
            />
            <span className="shell-floating-find-count">
              {searchQuery.trim()
                ? searchMatches.length
                  ? `${Math.min(activeSearchMatchIndex + 1, searchMatches.length)}/${searchMatches.length}`
                  : "0/0"
                : "-"}
            </span>
            <span className="shell-floating-find-actions">
              <button type="button" disabled={searchMatches.length === 0} onClick={() => jumpSearchMatch(-1)} title="Previous match">
                ↑
              </button>
              <button type="button" disabled={searchMatches.length === 0} onClick={() => jumpSearchMatch(1)} title="Next match">
                ↓
              </button>
            </span>
          </div>
        </div>
      ) : null}
      <CodeMirror
        className="shell-code-editor"
        value={value}
        theme={theme === "dark" ? oneDark : undefined}
        extensions={extensions}
        editable={!readOnly}
        onCreateEditor={(view) => {
          editorViewRef.current = view;
        }}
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
