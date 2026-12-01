/** `answra config` 用例：只依赖 ModelSettings 端口，不读文件、不解析 argv。 */
import type { CliOptions } from "../config/cliOptions";
import { formatModelSummary } from "../presentation/modelSummary";
import type { CliDependencies } from "./dependencies";

type ConfigOptions = Extract<CliOptions, { kind: "config" }>;

export async function runConfigCommand(
  options: ConfigOptions,
  deps: CliDependencies,
): Promise<number> {
  switch (options.action) {
    case "show":
      deps.output.write(formatModelSummary(await deps.modelSettings.snapshot()));
      return 0;
    case "set": {
      // 先写配置再写 Key：Key 端口按配置里的 providerId 选 account，
      // 顺序反了会把 Key 写到上一家厂商名下。
      const model = await deps.modelSettings.addLocal({
        baseUrl: options.baseUrl,
        chatModel: options.model,
        ...(options.answerModel === undefined ? {} : { answerModel: options.answerModel }),
      });
      if (options.apiKey !== undefined) {
        if (options.apiKey.trim() === "") {
          await deps.modelCredentials.clear();
        } else {
          await deps.modelCredentials.write(options.apiKey);
        }
      }
      deps.output.write(`已保存本地模型：${model.chat.model}\n`);
      return 0;
    }
    case "unset":
      await deps.modelCredentials.clear();
      await deps.modelSettings.clearLocal();
      deps.output.write("已清除共享本地模型配置。\n");
      return 0;
  }
}
