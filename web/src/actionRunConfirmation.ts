export interface ActionRunTarget {
  site: string;
  vm: string;
  service: string;
  action: string;
}

export const ACTION_RUN_CONFIRM_DELAY_SECONDS = 3;

export function actionRunConfirmationMessage(target: ActionRunTarget) {
  return [
    `Run action "${target.action}" on this target?`,
    "",
    `Site: ${target.site}`,
    `VM: ${target.vm}`,
    `Service: ${target.service}`,
  ].join("\n");
}
