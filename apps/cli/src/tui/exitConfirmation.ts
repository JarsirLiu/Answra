/** `/exit` 的二次确认窗口：后台仍有会话运行时，第一次只警告。 */

type TimerHandle = ReturnType<typeof setTimeout> & { unref?: () => void };

export interface ExitConfirmation {
  /**
   * 请求退出。
   *
   * @returns true 表示可以立即退出；false 表示已进入警告态，需要再次请求。
   */
  request(running: number, warn: (running: number) => void): boolean;
  disarm(): void;
}

export function createExitConfirmation(confirmMs: number): ExitConfirmation {
  let armed = false;
  let timer: TimerHandle | undefined;

  const disarm = (): void => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    armed = false;
  };

  return {
    request(running, warn) {
      if (running === 0 || armed) {
        disarm();
        return true;
      }
      armed = true;
      warn(running);
      timer = setTimeout(disarm, confirmMs) as TimerHandle;
      // 退出确认不应单独拖住进程；真正的退出仍由调用方的 unmount 决定。
      timer.unref?.();
      return false;
    },
    disarm,
  };
}
