/**
 * 浏览器领域专属工具：工具语义（校验、活动标签解析、快照观察）都在这里，
 * 平台执行只经注入的 BrowserExecutionPort。不注册通用 ToolId 之外的能力，
 * 不做 evaluate / 截图 / 坐标点击，也没有审批。
 */
import { parseBrowserUrl } from "@answra/shared";
import {
  BROWSER_ELEMENT_LABEL_MAX_CHARS,
  BROWSER_FILL_VALUE_MAX_CHARS,
  BROWSER_REF_PATTERN,
  type BrowserPageSnapshot,
  type BrowserTabId,
} from "@answra/shared/schema";
import type { JSONSchema7 } from "ai";
import { defineTool, type ToolEntry, type ToolHandlerFailure } from "../../core/tool/contracts";
import { assertNotAborted } from "../../core/tool/executor/abort";
import {
  BROWSER_CLICK_TOOL_ID,
  BROWSER_FILL_TOOL_ID,
  BROWSER_NAVIGATE_TOOL_ID,
  BROWSER_SNAPSHOT_TOOL_ID,
} from "../../core/tool/ids";
import {
  BROWSER_CLICK_TOOL_NAME,
  BROWSER_FILL_TOOL_NAME,
  BROWSER_NAVIGATE_TOOL_NAME,
  BROWSER_SNAPSHOT_TOOL_NAME,
} from "../../core/tool/names";
import type { BrowserExecutionPort } from "../ports/browserExecutionPort";
import { requireActiveTab } from "./activeTab";
import { formatBrowserSnapshot } from "./format";

/** 快照正文 12k + 200 个元素标签各 120 + 标题与包装开销；再留多字节余量。 */
const BROWSER_OUTPUT_MAX_CHARS = 42_000;
const BROWSER_OUTPUT_MAX_BYTES = 256 * 1024;
/** 与端口适配器的平台原语超时一致；超时后取消整个工具调用，不重试同一 ref。 */
const BROWSER_TOOL_TIMEOUT_MS = 30_000;

interface BrowserToolOutput {
  readonly snapshot: BrowserPageSnapshot;
  readonly action?: string;
}

type EmptyInput = Record<string, never>;

interface NavigateInput {
  url: string;
}

interface RefInput {
  ref: string;
  label?: string;
}

interface FillInput extends RefInput {
  value: string;
}

const EMPTY_SCHEMA: JSONSchema7 = {
  type: "object",
  properties: {},
  additionalProperties: false,
};

const NAVIGATE_SCHEMA: JSONSchema7 = {
  type: "object",
  properties: {
    url: {
      type: "string",
      minLength: 1,
      maxLength: 2_048,
      description: "完整的 http(s) 地址或可补全协议的网址；不接受搜索词。",
    },
  },
  required: ["url"],
  additionalProperties: false,
};

const REF_SCHEMA: JSONSchema7 = {
  type: "object",
  properties: {
    ref: {
      type: "string",
      pattern: "^e[1-9][0-9]*$",
      description: "最近一次 browser_snapshot 里的元素 ref，例如 e3。",
    },
    label: {
      type: "string",
      maxLength: BROWSER_ELEMENT_LABEL_MAX_CHARS,
      description: "快照中该元素的标签；执行前复核，页面已变则拒绝，防止误点。",
    },
  },
  required: ["ref"],
  additionalProperties: false,
};

const FILL_SCHEMA: JSONSchema7 = {
  type: "object",
  properties: {
    ...REF_SCHEMA.properties,
    value: {
      type: "string",
      maxLength: BROWSER_FILL_VALUE_MAX_CHARS,
      description: "要填入的内容。",
    },
  },
  required: ["ref", "value"],
  additionalProperties: false,
};

const SNAPSHOT_DESCRIPTION = [
  "Read the current browser tab as a bounded DOM observation.",
  "Returns the URL, title, visible text and interactable elements with stable refs (e1..eN).",
  "Always take a fresh snapshot before choosing a ref; never guess refs from memory.",
].join("\n");

const NAVIGATE_DESCRIPTION = [
  "Navigate the current browser tab to an http(s) URL and return the resulting snapshot.",
  "Search terms are not URLs: type a search query into the page instead of passing it here.",
].join("\n");

const CLICK_DESCRIPTION = [
  "Click an element by the ref from the most recent browser snapshot.",
  "Include label from that snapshot so a changed page is rejected instead of mis-clicked.",
  "After the action, take a new snapshot before choosing another ref; do not retry the same ref on failure.",
].join("\n");

const FILL_DESCRIPTION = [
  "Fill an input or textarea by the ref from the most recent browser snapshot.",
  "Include label from that snapshot so a changed page is rejected instead of filling the wrong field.",
].join("\n");

function metadata(name: string, description: string, readOnly: boolean) {
  return {
    name,
    description,
    readOnly,
    destructive: !readOnly,
    concurrentSafe: false,
    sideEffectScope: readOnly ? ("none" as const) : ("userInteraction" as const),
    timeoutMs: BROWSER_TOOL_TIMEOUT_MS,
    maxOutputBytes: BROWSER_OUTPUT_MAX_BYTES,
    resultBudget: { strategy: "truncate" as const, maxModelChars: BROWSER_OUTPUT_MAX_CHARS },
  };
}

function invalid(message: string): ToolHandlerFailure {
  return { ok: false, code: "invalid-input", message };
}

function checkRef(input: RefInput): ToolHandlerFailure | undefined {
  if (!BROWSER_REF_PATTERN.test(input.ref)) return invalid(`非法元素 ref：${input.ref}`);
  if (input.label !== undefined && input.label.length > BROWSER_ELEMENT_LABEL_MAX_CHARS)
    return invalid("元素标签超出上限");
  return undefined;
}

async function active(port: BrowserExecutionPort, signal: AbortSignal): Promise<BrowserTabId> {
  assertNotAborted(signal);
  return requireActiveTab(port);
}

/** 四个工具共用一个端口；工具注册表只登记返回的条目，不直接依赖桌面实现。 */
export function createBrowserTools(
  port: BrowserExecutionPort,
): readonly ToolEntry<unknown, unknown>[] {
  const snapshot = defineTool<EmptyInput, BrowserToolOutput>({
    id: BROWSER_SNAPSHOT_TOOL_ID,
    metadata: metadata(BROWSER_SNAPSHOT_TOOL_NAME, SNAPSHOT_DESCRIPTION, true),
    inputSchema: EMPTY_SCHEMA,
    handler: async (_input, context) => ({
      snapshot: await port.snapshot(await active(port, context.signal)),
    }),
    formatModelContent: (output) => formatBrowserSnapshot(output.snapshot),
  });

  const navigate = defineTool<NavigateInput, BrowserToolOutput>({
    id: BROWSER_NAVIGATE_TOOL_ID,
    metadata: metadata(BROWSER_NAVIGATE_TOOL_NAME, NAVIGATE_DESCRIPTION, false),
    inputSchema: NAVIGATE_SCHEMA,
    handler: async (input, context) => {
      const url = parseBrowserUrl(input.url);
      if (url === undefined) return invalid(`不是可导航的 http(s) 网址：${input.url}`);
      const tabId = await active(port, context.signal);
      return {
        snapshot: await port.navigate(tabId, url),
        action: `已导航到 ${url}`,
      };
    },
    formatModelContent: (output) => formatBrowserSnapshot(output.snapshot, output.action),
  });

  const click = defineTool<RefInput, BrowserToolOutput>({
    id: BROWSER_CLICK_TOOL_ID,
    metadata: metadata(BROWSER_CLICK_TOOL_NAME, CLICK_DESCRIPTION, false),
    inputSchema: REF_SCHEMA,
    handler: async (input, context) => {
      const failure = checkRef(input);
      if (failure !== undefined) return failure;
      const tabId = await active(port, context.signal);
      return {
        snapshot: await port.click(tabId, input.ref, input.label),
        action: `已点击 ${input.ref}`,
      };
    },
    formatModelContent: (output) => formatBrowserSnapshot(output.snapshot, output.action),
  });

  const fill = defineTool<FillInput, BrowserToolOutput>({
    id: BROWSER_FILL_TOOL_ID,
    metadata: metadata(BROWSER_FILL_TOOL_NAME, FILL_DESCRIPTION, false),
    inputSchema: FILL_SCHEMA,
    handler: async (input, context) => {
      const failure = checkRef(input);
      if (failure !== undefined) return failure;
      if (input.value.length > BROWSER_FILL_VALUE_MAX_CHARS) return invalid("填写内容超出上限");
      const tabId = await active(port, context.signal);
      return {
        snapshot: await port.fill(tabId, input.ref, input.value, input.label),
        action: `已填写 ${input.ref}`,
      };
    },
    formatModelContent: (output) => formatBrowserSnapshot(output.snapshot, output.action),
  });

  return [snapshot, navigate, click, fill] as readonly ToolEntry<unknown, unknown>[];
}
