import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * 对话内容字号守卫：桌面端所有会话正文只允许引用 tokens.css 里的 --chat-* 尺度，
 * 不允许再写 px 字面量或借用控件字号（--font-*）。按钮、菜单、标签等界面控件
 * 不走这套尺度，因此这里只列会话内容文件。
 */
const CHAT_TOKENS = [
  "--chat-font-body",
  "--chat-line-body",
  "--chat-font-table",
  "--chat-line-table",
  "--chat-font-code",
  "--chat-line-code",
  "--chat-font-meta",
  "--chat-line-meta",
];

const CONVERSATION_CONTENT_CSS = [
  "components/chat/TextResponse.module.css",
  "components/chat/conversation.css",
  "components/chat/ThinkingReasoning.module.css",
  "components/chat/MessageProcess.module.css",
  "components/chat/ConnectionNotice.module.css",
  "components/chat/RetryNotice.module.css",
  "components/chat/ModelErrorNotice.module.css",
  "components/chat/ContextStatusNotice.module.css",
  "components/chat/ContextCompactionNotice.module.css",
  "components/chat/CompactionBoundaryCard.module.css",
  "components/tool-call/ToolCallCard.module.css",
  "components/tool-call/toolCallContent.module.css",
  "components/tool-call/renderers/edit.module.css",
  "components/tool-call/renderers/webSearch.module.css",
  "components/panels/ConversationComposer.css",
  "components/panels/ReplyConversationPopover.css",
  "components/panels/ReplyBar.css",
  "interview/chat/chat.css",
];

const sourceRoot = resolve(process.cwd(), "src");

function read(relativePath: string): string {
  return readFileSync(join(sourceRoot, relativePath), "utf8");
}

function stripComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, "");
}

describe("conversation typography", () => {
  it("defines one conversation type scale in tokens.css", () => {
    const tokens = read("styles/tokens.css");
    for (const token of CHAT_TOKENS) {
      expect(tokens, token).toMatch(new RegExp(`${token}:\\s*[^;]+;`));
    }
  });

  it("keeps conversation content on the shared scale, without px or control font tokens", () => {
    for (const file of CONVERSATION_CONTENT_CSS) {
      const css = stripComments(read(file));
      expect(css, file).not.toMatch(/font-size:\s*\d+(?:\.\d+)?px/);
      expect(css, file).not.toMatch(/font-size:\s*var\(--font-/);
    }
  });
});
