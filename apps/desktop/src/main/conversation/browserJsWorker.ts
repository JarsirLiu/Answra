import { runBrowserJsWorker } from "@answra/agent/browser-js-worker";

/** BrowserUse 的一次性 Worker 入口；由父线程 terminate，不保留状态。 */
runBrowserJsWorker();
