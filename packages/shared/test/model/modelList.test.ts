import { describe, expect, it } from "vitest";
import { parseModelIds } from "../../src/model/modelList";

describe("parseModelIds", () => {
  it("keeps string ids, trims empties, removes duplicates and sorts", () => {
    expect(
      parseModelIds({
        data: [{ id: "b-model" }, { id: " a-model " }, { id: "b-model" }, { id: "  " }],
      }),
    ).toEqual(["a-model", "b-model"]);
  });

  it("rejects payloads that are not an OpenAI model list", () => {
    expect(parseModelIds({ models: ["a"] })).toBeUndefined();
    expect(parseModelIds({ data: [{ model: "a" }] })).toBeUndefined();
    expect(parseModelIds("data")).toBeUndefined();
  });
});
