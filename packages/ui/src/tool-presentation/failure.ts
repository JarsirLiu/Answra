/** 执行器写给模型的失败前缀；宿主展示只保留失败原因，避免看起来像异常堆栈。 */

const TOOL_FAILURE_PREFIX = /^工具调用失败(?:（[^）]*）)?：/;

export function toolFailureText(text: string | undefined): string | undefined {
  if (text === undefined) return undefined;
  return text.replace(TOOL_FAILURE_PREFIX, "");
}
