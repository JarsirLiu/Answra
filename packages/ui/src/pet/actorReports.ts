/**
 * 把“正在做什么”与“开着哪个会话”两套事实合成 main 需要的 report 列表。
 *
 * 纯函数：不认识桥、不发布、不订阅。当前模式的默认工位即使没有会话也产出一条
 * `idle` report，保证关掉面板后桌宠不会整只消失。
 */
import type { AgentConnectionState, PetActorReport, PetMode } from "@answra/shared";
import type { ActivitySnapshot } from "../session/activityFacts";
import { derivePetState } from "./petView";

/** 从 report 契约派生的占用形状；不引用占用层，避免桌宠域反向依赖事实存储。 */
export type ActorOccupancy = Pick<PetActorReport, "actorId" | "mode" | "conversationId">;

export interface ActorReportInput {
  activities: ActivitySnapshot;
  actors: Readonly<Record<string, ActorOccupancy>>;
  /** bot 目录给出的显示名；缺省回落到模式文案。 */
  labels: Readonly<Record<string, string>>;
  modeLabels: Readonly<Record<PetMode, string>>;
  connection?: AgentConnectionState | undefined;
  mode: PetMode;
  defaultActorId: string;
}

export function buildActorReports(input: ActorReportInput): PetActorReport[] {
  const declarations = new Map(Object.entries(input.actors));
  if (!declarations.has(input.defaultActorId)) {
    declarations.set(input.defaultActorId, { actorId: input.defaultActorId, mode: input.mode });
  }

  const reports: PetActorReport[] = [];
  for (const declaration of declarations.values()) {
    const activity = input.activities[declaration.actorId];
    const label = input.labels[declaration.actorId] ?? input.modeLabels[declaration.mode];
    reports.push({
      actorId: declaration.actorId,
      mode: declaration.mode,
      label,
      state: derivePetState(input.connection, activity),
      ...(declaration.conversationId === undefined
        ? {}
        : { conversationId: declaration.conversationId }),
    });
  }
  return reports;
}
