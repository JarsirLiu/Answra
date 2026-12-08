import { jsonSchema, type ToolSet, tool } from "ai";
import { describe, expect, it } from "vitest";
import { modelToolSet } from "../../../src/core/agent/modelToolSet";

describe("modelToolSet", () => {
  it("strips the local executor but keeps the model-visible declaration", () => {
    const execute = async (): Promise<string> => "done";
    const tools: ToolSet = {
      Read: tool({
        description: "read a file",
        inputSchema: jsonSchema({ type: "object", properties: {} }),
        execute,
      }),
    };

    const declarations = modelToolSet(tools);

    expect(declarations?.Read?.description).toBe("read a file");
    expect(declarations?.Read).not.toHaveProperty("execute");
    expect(declarations?.Read?.inputSchema).toBeDefined();
    // 投影不能改动原集合：本地执行器仍然需要它。
    expect(tools.Read?.execute).toBe(execute);
  });

  it("returns undefined when no tools are declared", () => {
    expect(modelToolSet(undefined)).toBeUndefined();
  });
});
