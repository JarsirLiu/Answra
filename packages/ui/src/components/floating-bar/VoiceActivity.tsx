/**
 * 悬浮条中间的语音活动段：与空闲入口同一位置、同一图标。
 *
 * 监听时不是另画一套波形，而是让 `AudioLines` 里既有的柱子按真实电平纵向起伏；
 * 旁边常驻停止键，点波形本身仍然打开面试面板。
 */
import { AudioLines, Square } from "lucide-react";
import type { CSSProperties } from "react";
import { toDisplayLevel } from "../../voice/levels";
import { IconButton } from "../controls/IconButton";
import "./VoiceActivity.css";

interface VoiceActivityProps {
  /** 正在采集：波形按真实电平波动，右侧出现停止键。 */
  listening: boolean;
  /** 正在建立会话：入口禁用，避免重复点击。 */
  starting: boolean;
  /** 原始 0..1 电平；显示增益只在这里应用，采集侧保持真实值。 */
  level: number;
  /** 打开面试面板看完整转写与回答。 */
  onOpen: () => void;
  /** 结束监听并打断当前朗读。 */
  onStop: () => void;
}

export function VoiceActivity({ listening, starting, level, onOpen, onStop }: VoiceActivityProps) {
  const label = listening ? "面试分身（正在监听）" : starting ? "面试分身（正在启动）" : "面试分身";
  return (
    <div className="feature-actions voice-activity">
      <IconButton
        className={`feature-action voice-activity__meter${listening ? " is-listening" : ""}`}
        disabled={starting}
        icon={AudioLines}
        label={label}
        onClick={onOpen}
        style={
          listening ? ({ "--voice-level": toDisplayLevel(level) } as CSSProperties) : undefined
        }
      />
      {listening ? (
        <IconButton
          icon={Square}
          iconProps={{ fill: "currentColor" }}
          label="停止监听"
          onClick={onStop}
          size="sm"
          title="停止监听"
          variant="quiet"
        />
      ) : null}
    </div>
  );
}
