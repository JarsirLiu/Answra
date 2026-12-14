import type { DesktopBridge } from "@answra/shared";
import { PetStateGallery } from "../../pet/PetStateGallery";
import { usePetController } from "../../pet/usePetController";
import { Switch } from "../controls/Switch";

interface PetSettingsGroupProps {
  bridge?: DesktopBridge;
}

/**
 * 「桌面形象」开关：开关事实由主进程持久化并广播，
 * 这里只镜像；未提供 pet 桥的宿主（浏览器预览/测试）不显示该分组。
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
      <p className="setting-status">
        开启后，助手会在桌面角色上显示空闲、思考、执行工具、回复和出错等状态：执行工具时敲电脑，回复时记笔记。默认关闭，不影响悬浮条。
      </p>
      <p className="setting-status">下面是全部状态的样子，只用于审阅形象，不会改变桌宠当前状态。</p>
      <PetStateGallery />
    </section>
  );
}
