import {
  showAlert,
  showConfirm,
  showPrompt,
  type AlertOptions,
  type ConfirmOptions,
  type PromptOptions,
} from "../../web/src/components/Dialog";

export function showUiAlert(message: string, options: AlertOptions = {}) {
  return showAlert(message, {
    title: "提示",
    confirmLabel: "确定",
    ...options,
  });
}

export function showUiConfirm(message: string, options: ConfirmOptions = {}) {
  return showConfirm(message, {
    title: options.danger ? "确认危险操作" : "确认操作",
    confirmLabel: options.danger ? "确认执行" : "确定",
    cancelLabel: "取消",
    ...options,
  });
}

export function showUiPrompt(message: string, defaultValue = "", options: PromptOptions = {}) {
  return showPrompt(message, defaultValue, {
    title: "请输入",
    confirmLabel: "确定",
    cancelLabel: "取消",
    ...options,
  });
}
