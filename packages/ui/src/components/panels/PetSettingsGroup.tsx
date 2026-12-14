import type { DesktopBridge } from "@answra/shared";
import { usePetController } from "../../pet/usePetController";
import { Switch } from "../controls/Switch";

interface PetSettingsGroupProps {
  bridge?: DesktopBridge;
}

/**
 * 「桌面形象」开关：开关事实由主进程持久化并广播，这里只镜像。
 * 设置页只放这一个开关，不铺状态图鉴；未提供 pet 桥的宿主不显示该分组。
 */
export function PetSettingsGroup({ bridge }: PetSettingsGroupProps) {
  const pet = usePetController(bridge);
  if (!pet.available) return null;

  return (
    <section className="settings-group">
      <h2>桌面形象</h2>
      <div className="setting-row">
        <span>
          <strong>显示桌面形象</strong>
        </span>
        <Switch ariaLabel="显示桌面形象" checked={pet.enabled} onChange={pet.setEnabled} />
      </div>
    </section>
  );
}
