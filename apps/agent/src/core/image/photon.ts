/**
 * photon wasm 编解码后端的唯一加载入口，业务代码只从这里拿模块。
 *
 * 供应商包是 CJS，加载时按 `__dirname + photon_rs_bg.wasm` 读 wasm，因此：
 * - 源码运行（tsx/vitest）：从包目录正常加载；
 * - 打包产物：构建脚本必须把 wasm 放到 bundle 的 `__dirname` 下，否则这里会抛错。
 *
 * 加载失败不降级：图片处理要么真的发生，要么明确报错，不能静默放行原始大图。
 */

export type PhotonModule = typeof import("@silvia-odwyer/photon-node");
export type PhotonImageHandle = import("@silvia-odwyer/photon-node").PhotonImage;

let pending: Promise<PhotonModule> | undefined;

export function loadPhoton(): Promise<PhotonModule> {
  pending ??= import("@silvia-odwyer/photon-node")
    .then((namespace) => {
      const module = namespace as unknown as PhotonModule & { default?: PhotonModule };
      return module.default ?? module;
    })
    .catch((error: unknown) => {
      // 允许重试：wasm 缺失可能是部署问题，修好后不必重启进程。
      pending = undefined;
      throw new Error(`图片编解码组件不可用：${errorMessage(error)}`, { cause: error });
    });
  return pending;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
