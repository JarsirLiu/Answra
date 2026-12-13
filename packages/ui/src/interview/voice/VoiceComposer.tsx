/**
 * 面试语音输入条：一条真实电平波形 + 右侧麦克风开关。
 *
 * 演练与制作分身共用同一份布局和槽位；面板只传快照，不各自维护波形结构。
 * 静默槽位就是 0 高度，不做额外的「没有声音」说明文字。
 */
import { toDisplayLevel, VOICE_LEVEL_WINDOW } from "../../voice/levels";
import "../chat/chat.css";
import { MicrophoneButton } from "./MicrophoneButton";

/** 槽位固定且顺序稳定，预生成稳定 key，避免用数组下标做元素身份。 */
const WAVE_BAR_KEYS = Array.from({ length: VOICE_LEVEL_WINDOW }, (_, index) => `wave-${index}`);

function waveBarHeight(level: number): string {
  return `${Math.round(toDisplayLevel(level) * 100)}%`;
}

interface VoiceComposerProps {
  /** 真实采集状态；波形是否随电平起伏也由它决定。 */
  active: boolean;
  starting: boolean;
  levels: readonly number[];
  /** 空会话时的开始提示；有消息或已经监听时不显示。 */
  hint?: string;
  offLabel: string;
  onLabel: string;
  onToggle: () => void;
}

export function VoiceComposer({
  active,
  starting,
  levels,
  hint,
  offLabel,
  onLabel,
  onToggle,
}: VoiceComposerProps) {
  return (
    <div className="interview-voice-composer input-surface">
      {hint === undefined ? null : <span className="interview-voice-hint">{hint}</span>}
      <div aria-label="麦克风实时音量" className="interview-audio-wave" role="img">
        {Array.from({ length: VOICE_LEVEL_WINDOW }, (_, index) => {
          const offset = VOICE_LEVEL_WINDOW - levels.length;
          const level = index < offset ? 0 : (levels[index - offset] ?? 0);
          return (
            <span
              aria-hidden="true"
              className="interview-audio-wave-bar"
              key={WAVE_BAR_KEYS[index]}
              style={{ height: waveBarHeight(level) }}
            />
          );
        })}
      </div>
      <MicrophoneButton
        active={active}
        disabled={starting}
        offLabel={offLabel}
        onLabel={onLabel}
        onClick={onToggle}
        size="md"
      />
    </div>
  );
}
