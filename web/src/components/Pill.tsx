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
import type { ReactNode } from "react";

type PillTone = "danger" | "info" | "neutral" | "success" | "warning";

interface PillProps {
  announce?: boolean;
  children: ReactNode;
  loading?: boolean;
  title?: string;
  tone?: PillTone;
}

export function Pill({
  announce = false,
  children,
  loading = false,
  title,
  tone = "neutral",
}: PillProps) {
  const fallbackTitle = typeof children === "string" ? children : undefined;

  return (
    <span
      aria-busy={loading || undefined}
      aria-live={announce || loading ? "polite" : undefined}
      className={`pill pill-${tone}${loading ? " pill-loading" : ""}`}
      role={announce || loading ? "status" : undefined}
      title={title ?? fallbackTitle}
    >
      {loading ? <span aria-hidden="true" className="pill-spinner" /> : null}
      <span className="pill-label">{children}</span>
    </span>
  );
}
