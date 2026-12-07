/**
 * 浮条测试夹具的统一入口。
 *
 * 实现按职责拆在三个文件里，测试仍从这里导入，避免关心内部拆分：
 * - `sessionFrames`：帧构造、发布通道与会话状态；
 * - `conversationBridge`：桥接对象、快照与各域假命令（流式折叠在 `conversationStream`）；
 * - `shellActions`：需要先切模式的 DOM 动作。
 *
 * 夹具只服务测试，不得被生产代码 import。
 */
export * from "./conversationBridge";
export * from "./sessionFrames";
export * from "./shellActions";
