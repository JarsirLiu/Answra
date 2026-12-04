/**
 * BrowserUse Worker 的线协议。只承载「沙盒请求平台原语」与「平台原语回包」两类消息，
 * 不传 CDP 方法名，也不把 Node 能力暴露给沙盒。
 */
export type BrowserJsWorkerCall = {
  readonly kind: "call";
  readonly id: number;
  readonly method: string;
  readonly args: readonly unknown[];
};

export type BrowserJsWorkerDone =
  | { readonly kind: "done"; readonly ok: true; readonly value: unknown }
  | { readonly kind: "done"; readonly ok: false; readonly error: string };

export type BrowserJsWorkerRequest = BrowserJsWorkerCall | BrowserJsWorkerDone;

export type BrowserJsWorkerResponse =
  | {
      readonly kind: "call-result";
      readonly id: number;
      readonly ok: true;
      readonly value: unknown;
    }
  | {
      readonly kind: "call-result";
      readonly id: number;
      readonly ok: false;
      readonly error: string;
    };

export interface BrowserJsWorkerData {
  readonly code: string;
}
