import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export interface PetPosition {
  x: number;
  y: number;
}

interface PetStateFile {
  enabled?: boolean;
  position?: PetPosition;
}

export interface PersistedPetState {
  enabled: boolean;
  position?: PetPosition;
}

/** 只持久化桌宠开关与窗口位置；状态、动画与业务内容一律不落盘。 */
export function createPetStateStore(resolvePath: () => string) {
  let cache: PersistedPetState | undefined;

  function load(): PersistedPetState {
    if (cache) return cache;
    try {
      const parsed = JSON.parse(readFileSync(resolvePath(), "utf8")) as PetStateFile;
      cache = {
        enabled: parsed.enabled === true,
        ...(isPosition(parsed.position) ? { position: parsed.position } : {}),
      };
    } catch {
      // 文件不存在、JSON 损坏或不可读都回落到「默认关闭、默认落位」。
      cache = { enabled: false };
    }
    return cache;
  }

  function update(patch: Partial<PersistedPetState>): void {
    const next: PersistedPetState = { ...load(), ...patch };
    cache = next;
    try {
      const filePath = resolvePath();
      mkdirSync(dirname(filePath), { recursive: true });
      writeFileSync(
        filePath,
        `${JSON.stringify({
          enabled: next.enabled,
          ...(next.position ? { position: next.position } : {}),
        })}\n`,
        "utf8",
      );
    } catch (error) {
      console.warn("[pet] failed to persist state", error);
    }
  }

  return {
    read: load,
    writeEnabled(enabled: boolean) {
      update({ enabled });
    },
    writePosition(position: PetPosition) {
      if (!isPosition(position)) return;
      update({ position });
    },
  };
}

function isPosition(value: unknown): value is PetPosition {
  return (
    typeof value === "object" &&
    value !== null &&
    "x" in value &&
    "y" in value &&
    Number.isSafeInteger(value.x) &&
    Number.isSafeInteger(value.y)
  );
}
