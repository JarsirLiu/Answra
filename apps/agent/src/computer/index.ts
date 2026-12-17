/**
 * 计算机工具能力模块（平台无关）：只定义工具语义、端口契约、帧适配器与内存 fake；
 * 不持有会话/Turn/Step 状态，不 import Electron / Node 原生 API。
 */
export type {
  ComputerExecutionOptions,
  ComputerExecutionPort,
} from "./ports/computerExecutionPort";
export {
  createFakeComputerExecutionPort,
  FAKE_DESKTOP_DISPLAY,
  FAKE_DESKTOP_SCREENSHOT,
  FAKE_DESKTOP_WINDOW,
  type FakeComputerExecutionPort,
  type FakeComputerExecutionPortOptions,
} from "./testing/fakeComputerExecutionPort";
export {
  type ComputerTools,
  createComputerTools,
} from "./tools";
export {
  type ComputerFrameTransport,
  type ComputerPortBridge,
  type ComputerPortBridgeOptions,
  createComputerPortBridge,
} from "./transport/computerPortAdapter";
