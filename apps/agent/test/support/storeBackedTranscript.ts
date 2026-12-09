/**
 * 测试专用 `ContextTranscript`：只把 ConversationStore 的消息当作尾段投影。
 *
 * 生产路径的 `contextView` 从 `session_items` 折叠，数据库与条目存储共享同一份事实；
 * 这些单元测试只验证消息投影本身（工具往返、旧消息无 parts 等），不关心压缩条目，
 * 因此用这个只读替身保留原有夹具形态。需要验证真实折叠与压缩边界时用
 * `createContextTranscript({ items })` 并物化条目（见 `context/preparation.test.ts`）。
 */
import type { ContextTranscript } from "../../src/core/transcript/contextTranscript";
import type { ConversationStore } from "../../src/core/transcript/store";

export function storeBackedTranscript(store: Pick<ConversationStore, "load">): ContextTranscript {
  return {
    async latestCompaction() {
      return undefined;
    },
    async sequencedMessages(conversationId) {
      const snapshot = await store.load(conversationId);
      return snapshot.messages.map((message, index) => ({
        message,
        firstSeq: index + 1,
        lastSeq: index + 1,
      }));
    },
    async contextView(conversationId) {
      const snapshot = await store.load(conversationId);
      return { retained: [], tail: snapshot.messages };
    },
    async contextFrame(conversationId) {
      const snapshot = await store.load(conversationId);
      return {
        messages: snapshot.messages.map((message, index) => ({
          message,
          firstSeq: index + 1,
          lastSeq: index + 1,
        })),
      };
    },
    async boundaries() {
      return [];
    },
  };
}
