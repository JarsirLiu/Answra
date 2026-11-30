/** WebSearch presenter: query as the target, search count and duration as the result. */
import type { ToolPresentation, ToolPresenterContext } from "../types";
import { asRecord, formatDurationMs, stringField } from "../value";

const EMPTY_RESULT = /^未找到与/u;
const SEARCH_NOUN = "search";

export function presentWebSearch(context: ToolPresenterContext): ToolPresentation {
  const input = asRecord(context.input);
  const query = (input ? stringField(input, "query") : undefined) ?? context.title ?? "web";
  const output = typeof context.output === "string" ? context.output : "";

  let resultLine: string | undefined;
  if (context.state === "running" || context.state === "pending") {
    resultLine = `Searching: ${query}`;
  } else if (context.state === "completed" && output.length > 0) {
    const count = EMPTY_RESULT.test(output) ? 0 : 1;
    const duration =
      context.durationMs === undefined ? "" : ` in ${formatDurationMs(context.durationMs)}`;
    resultLine = `Did ${count} ${SEARCH_NOUN}${count === 1 ? "" : "es"}${duration}`;
  }

  return {
    toolName: context.toolName,
    action: "search",
    category: "web",
    state: context.state,
    primary: query,
    searchTerm: "query",
    ...(resultLine ? { resultLine } : {}),
    ...(context.errorText ? { errorText: context.errorText } : {}),
    details: [],
    expandable: false,
  };
}
