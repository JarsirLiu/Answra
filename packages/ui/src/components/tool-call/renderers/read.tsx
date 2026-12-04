import { FileText } from "lucide-react";
import { ToolCallCard } from "../ToolCallCard";
import { ToolErrorBlock } from "../ToolCallDetails";
import type { ToolCallRendererProps } from "../toolCallPart";
import {
  asRecord,
  clipText,
  fileName,
  MAX_TOOL_VALUE_CHARS,
  stringField,
  toolFailureText,
} from "../toolCallPresentation";

/** Read: summary only; file contents stay out of the transcript UI, failures show their reason. */
export function ReadToolCall({ part }: ToolCallRendererProps) {
  const input = asRecord(part.input);
  const path = input ? stringField(input, "file_path") : undefined;
  const failure = toolFailureText(part.errorText);
  const error = failure ? clipText(failure, MAX_TOOL_VALUE_CHARS) : undefined;

  return (
    <ToolCallCard
      actionLabel="Read"
      icon={<FileText size={13} />}
      part={part}
      primary={path ? fileName(path) : (part.title ?? "文件")}
    >
      {error ? <ToolErrorBlock text={error.text} /> : undefined}
    </ToolCallCard>
  );
}
