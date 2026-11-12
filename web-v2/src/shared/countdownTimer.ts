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
export interface CountdownTimerHost {
  setInterval: typeof window.setInterval;
  clearInterval: typeof window.clearInterval;
}

export function countdownRemaining(deadline: number, now = Date.now()): number {
  return Math.max(0, deadline - now);
}

export function startCountdownTimer(
  host: CountdownTimerHost,
  durationMilliseconds: number,
  onTick: (remainingMilliseconds: number) => void,
): () => void {
  const deadline = Date.now() + durationMilliseconds;
  let worker: Worker | undefined;
  let fallbackTimer: number | undefined;
  const startFallback = () => {
    if (fallbackTimer !== undefined) return;
    fallbackTimer = host.setInterval(() => onTick(countdownRemaining(deadline)), 100);
  };

  try {
    const source = `
      self.onmessage = (event) => {
        const deadline = event.data.deadline;
        const tick = () => {
          const remaining = Math.max(0, deadline - Date.now());
          self.postMessage(remaining);
          if (remaining <= 0) {
            self.close();
            return;
          }
          setTimeout(tick, 100);
        };
        tick();
      };
    `;
    const workerUrl = URL.createObjectURL(new Blob([source], { type: "text/javascript" }));
    worker = new Worker(workerUrl);
    URL.revokeObjectURL(workerUrl);
    worker.onmessage = (event: MessageEvent<number>) => onTick(event.data);
    worker.onerror = () => {
      worker?.terminate();
      worker = undefined;
      startFallback();
    };
    worker.postMessage({ deadline });
  } catch {
    startFallback();
  }

  return () => {
    worker?.terminate();
    if (fallbackTimer !== undefined) host.clearInterval(fallbackTimer);
  };
}
