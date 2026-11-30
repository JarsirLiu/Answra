/** WebFetch presenter: URL as the target, fetched size and HTTP status as the result. */
import { clipDetailText } from "../limits";
import type { ToolPresentation, ToolPresenterContext } from "../types";
import { asRecord, formatByteSize, numberField, stringField } from "../value";

interface WebFetchMetadata {
  readonly text: string;
  readonly bytes: number;
  readonly status: number;
  readonly statusText: string;
}

function metadataOf(output: unknown): WebFetchMetadata | undefined {
  const record = asRecord(output);
  if (record === undefined) return undefined;
  const text = stringField(record, "text");
  const bytes = numberField(record, "bytes");
  const status = numberField(record, "status");
  if (text === undefined || bytes === undefined || status === undefined) return undefined;
  return {
    text,
    bytes,
    status,
    statusText: stringField(record, "statusText") ?? "",
  };
}

export function presentWebFetch(context: ToolPresenterContext): ToolPresentation {
  const input = asRecord(context.input);
  const url = input ? stringField(input, "url") : undefined;
  const metadata = metadataOf(context.output);
  const legacyOutput = typeof context.output === "string" ? context.output : undefined;
  const body = metadata?.text ?? legacyOutput ?? "";
  const clipped = body.length > 0 ? clipDetailText(body) : undefined;

  let resultLine: string | undefined;
  if (context.state === "running" || context.state === "pending") {
    resultLine = "Fetching…";
  } else if (metadata !== undefined && context.state === "completed") {
    const status = [metadata.status, metadata.statusText.trim()].filter(Boolean).join(" ");
    resultLine = `Received ${formatByteSize(metadata.bytes)} (${status})`;
  } else if (
    legacyOutput !== undefined &&
    context.state === "completed" &&
    legacyOutput.length > 0
  ) {
    resultLine = `Received ${legacyOutput.length} chars`;
  }

  return {
    toolName: context.toolName,
    action: "fetch",
    category: "web",
    state: context.state,
    primary: url ?? context.title ?? "web page",
    ...(resultLine ? { resultLine } : {}),
    ...(context.errorText ? { errorText: context.errorText } : {}),
    details: clipped
      ? [
          {
            kind: "text" as const,
            label: "正文",
            text: clipped.text,
            wrap: false,
            truncated: clipped.truncated,
            totalLines: clipped.totalLines,
          },
        ]
      : [],
    expandable: clipped !== undefined,
  };
}
