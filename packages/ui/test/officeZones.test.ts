import type { PetActorView } from "@answra/shared";
import { describe, expect, it } from "vitest";
import { groupOfficeZones } from "../src/pet/office/officeZones";

function actor(actorId: string, mode: PetActorView["mode"], label: string): PetActorView {
  return { actorId, mode, label, state: "idle", conversationCount: 0, revision: 1 };
}

describe("groupOfficeZones", () => {
  it("groups actors into the fixed three offices and keeps empty offices visible", () => {
    const zones = groupOfficeZones([
      actor("conversation.general", "conversation", "通用助手"),
      actor("interview.rehearsal", "interview", "模拟面试"),
      actor("interview.intake", "interview", "资料整理"),
    ]);

    expect(zones.map((zone) => zone.mode)).toEqual(["conversation", "exam", "interview"]);
    expect(zones.map((zone) => zone.label)).toEqual(["对话办公区", "答题办公区", "面试办公区"]);
    expect(zones[0]?.actors.map((item) => item.label)).toEqual(["通用助手"]);
    expect(zones[1]?.actors).toEqual([]);
    expect(zones[2]?.actors.map((item) => item.label)).toEqual(["模拟面试", "资料整理"]);
  });
});
