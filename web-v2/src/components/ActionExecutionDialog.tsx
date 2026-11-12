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
import { useEffect, useRef, useState } from "react";

import { ACTION_RUN_CONFIRM_DELAY_SECONDS } from "../shared/actionRunConfirmation";

interface ActionExecutionDialogProps {
  action: string;
  target: string;
  context: string;
  useSudo: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}

export function ActionExecutionDialog({
  action,
  target,
  context,
  useSudo,
  onCancel,
  onConfirm,
}: ActionExecutionDialogProps) {
  const [remainingSeconds, setRemainingSeconds] = useState(ACTION_RUN_CONFIRM_DELAY_SECONDS);
  const cancelRef = useRef<HTMLButtonElement | null>(null);
  const ready = remainingSeconds === 0;

  useEffect(() => {
    setRemainingSeconds(ACTION_RUN_CONFIRM_DELAY_SECONDS);
    cancelRef.current?.focus();
    const timer = window.setInterval(() => {
      setRemainingSeconds((current) => {
        if (current <= 1) {
          window.clearInterval(timer);
          return 0;
        }
        return current - 1;
      });
    }, 1000);
    return () => window.clearInterval(timer);
  }, [action, target]);

  useEffect(() => {
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") onCancel();
    };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [onCancel]);

  return (
    <div className="action-confirm-backdrop" role="presentation" onMouseDown={(event) => {
      if (event.target === event.currentTarget) onCancel();
    }}>
      <section className="action-confirm-dialog" role="alertdialog" aria-modal="true" aria-labelledby="action-confirm-title" aria-describedby="action-confirm-description">
        <div className="action-confirm-icon" aria-hidden>!</div>
        <div className="action-confirm-copy">
          <span className="eyebrow danger-copy">高风险操作</span>
          <h2 id="action-confirm-title">确定执行动作？ · {context}</h2>
          <p id="action-confirm-description">操作对象：{context}。远程命令可能改变服务状态，请核对目标后再继续。</p>
        </div>
        <dl className="action-confirm-target">
          <div><dt>目标</dt><dd>{target}</dd></div>
          <div><dt>动作</dt><dd>{action}</dd></div>
          <div><dt>权限</dt><dd>{useSudo ? "sudo（按服务配置自动提权）" : "SSH 用户权限"}</dd></div>
        </dl>
        <div className="action-confirm-actions">
          <button className="button" type="button" onClick={onCancel} ref={cancelRef}>取消</button>
          <button className="button danger-solid action-confirm-button" type="button" disabled={!ready} onClick={onConfirm} aria-live="polite">
            {ready ? "确定执行" : `请等待 ${remainingSeconds} 秒`}
          </button>
        </div>
      </section>
    </div>
  );
}
