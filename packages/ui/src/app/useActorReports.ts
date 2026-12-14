import type { AgentConnectionState, DesktopBridge, PetActorReport, PetMode } from "@answra/shared";
import { useEffect, useMemo, useRef } from "react";
import { MODES } from "../model";
import { buildActorReports } from "../pet/actorReports";
import { selectPrimaryActor } from "../pet/actorState";
import { useActivityFacts } from "../session/activityFacts";
import { DEFAULT_ACTOR_BY_MODE, useActorCatalog } from "../session/actorCatalog";
import { useBotDirectory } from "./useBotDirectory";

const MODE_LABELS = Object.fromEntries(MODES.map((mode) => [mode.id, mode.label])) as Record<
  PetMode,
  string
>;

export interface ActorReportsHandle {
  reports: readonly PetActorReport[];
  primaryActorId: string;
}

/**
 * 组合根唯一的 join 点：活动事实 + 占用声明 + bot 目录 + 连接 + 当前模式。
 * UI 不在这里写，IPC 也不在这里发。
 */
export function useActorReports(
  bridge: DesktopBridge | undefined,
  mode: PetMode,
  connection: AgentConnectionState | undefined,
): ActorReportsHandle {
  const activities = useActivityFacts();
  const actors = useActorCatalog();
  const labels = useBotDirectory(bridge);
  const defaultActorId = DEFAULT_ACTOR_BY_MODE[mode];
  const lastActiveRef = useRef<string | undefined>(undefined);

  const reports = useMemo(
    () =>
      buildActorReports({
        activities,
        actors,
        labels,
        modeLabels: MODE_LABELS,
        connection,
        mode,
        defaultActorId,
      }),
    [activities, actors, labels, connection, mode, defaultActorId],
  );

  const primaryActorId = useMemo(
    () =>
      selectPrimaryActor(reports, {
        mode,
        defaultActorId,
        lastActiveActorId: lastActiveRef.current,
      }),
    [reports, mode, defaultActorId],
  );

  // 先选主、再记“最近活跃”，避免本次选择读到自己的结果。
  useEffect(() => {
    const primary = reports.find((report) => report.actorId === primaryActorId);
    if (primary && primary.state !== "idle" && primary.state !== "offline") {
      lastActiveRef.current = primary.actorId;
    }
  }, [reports, primaryActorId]);

  return { reports, primaryActorId };
}
