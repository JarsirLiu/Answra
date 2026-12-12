/**
 * 麦克风采集 worklet：把任意设备采样率压到 16 kHz PCM16，并按 credit 发出 100 ms 帧。
 * 设备采样率常是 44.1/48 kHz；这里用分数相位重采样，避免把 48k 样本当 16k 送给 VAD/ASR。
 *
 * 第二路输入是 TTS 播放参考：只用于估算“麦克风里有多少是 AI 自己的声音”，
 * 不进入 PCM 帧、不参与电平展示。两路信号共享同一个 AudioContext 时钟，
 * 因此只需搜索声学延迟，不需要处理设备采样率漂移。
 */
const FRAME_SAMPLES = 1_600;
const ECHO_HISTORY_SAMPLES = 16_000; // 1 s 环形历史，覆盖 100 ms 评估窗 + 100 ms 延迟搜索
const ECHO_WINDOW_SAMPLES = 1_600; // 100 ms 评估窗
const ECHO_MAX_LAG_SAMPLES = 1_600; // 0–100 ms 声学延迟搜索范围
const ECHO_DECIMATION = 8; // 降到 2 kHz 做相关搜索，减少每个窗口的乘法次数
const REFERENCE_ACTIVE_RMS = 0.001; // 低于它视为没有朗读，可更新底噪
const NOISE_FLOOR_RISE = 0.001; // 无朗读时底噪缓慢向上跟随，避免被一段连续说话抬高

class AnswraPcmFrameProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.active = false;
    this.credits = 0;
    this.maxCredits = 0;
    this.sequence = 0;
    this.startSample = 0;
    this.source = "interviewer";
    this.samples = new Int16Array(FRAME_SAMPLES);
    this.offset = 0;
    this.squareSum = 0;
    this.levelCount = 0;

    // 麦克风与参考各自保留一份重采样状态；两路输入共享同一个块长与比率。
    this.micRatio = 1;
    this.micPhase = 0;
    this.micAccumulator = 0;
    this.micCount = 0;
    this.refRatio = 1;
    this.refPhase = 0;
    this.refAccumulator = 0;
    this.refCount = 0;

    this.micHistory = new Float32Array(ECHO_HISTORY_SAMPLES);
    this.micHistoryIndex = 0;
    this.micHistoryCount = 0;
    this.refHistory = new Float32Array(ECHO_HISTORY_SAMPLES);
    this.refHistoryIndex = 0;
    this.refHistoryCount = 0;
    this.echoSamples = 0;
    this.micWindow = new Float32Array(ECHO_WINDOW_SAMPLES);
    this.refWindow = new Float32Array(ECHO_WINDOW_SAMPLES + ECHO_MAX_LAG_SAMPLES);
    this.micDecimated = new Float32Array(ECHO_WINDOW_SAMPLES / ECHO_DECIMATION);
    this.refDecimated = new Float32Array(
      (ECHO_WINDOW_SAMPLES + ECHO_MAX_LAG_SAMPLES) / ECHO_DECIMATION,
    );
    this.noiseFloor = 0;
    this.noiseInitialized = false;

    this.port.onmessage = ({ data }) => {
      if (data?.type === "start") {
        this.startSession(data);
      }
      if (data?.type === "credit") {
        this.credits = Math.max(0, Math.min(this.maxCredits, this.credits + (data.count | 0)));
      }
      if (data?.type === "stop") {
        this.flush();
        this.active = false;
        this.port.postMessage({ type: "stopped" });
      }
    };
  }

  startSession(data) {
    this.source = data.source === "candidate" ? "candidate" : "interviewer";
    this.maxCredits = Math.max(0, data.maxCredits | 0);
    this.credits = Math.max(0, Math.min(this.maxCredits, data.credits | 0));
    this.micRatio = computeResampleRatio(data.sampleRate);
    this.refRatio = this.micRatio;
    this.micPhase = 0;
    this.micAccumulator = 0;
    this.micCount = 0;
    this.refPhase = 0;
    this.refAccumulator = 0;
    this.refCount = 0;
    this.sequence = 0;
    this.startSample = 0;
    this.samples = new Int16Array(FRAME_SAMPLES);
    this.offset = 0;
    this.squareSum = 0;
    this.levelCount = 0;
    this.micHistory.fill(0);
    this.micHistoryIndex = 0;
    this.micHistoryCount = 0;
    this.refHistory.fill(0);
    this.refHistoryIndex = 0;
    this.refHistoryCount = 0;
    this.echoSamples = 0;
    this.noiseFloor = 0;
    this.noiseInitialized = false;
    this.active = true;
  }

  process(inputs, outputs) {
    const output = outputs[0];
    if (output) {
      for (const channel of output) channel.fill(0);
    }
    if (!this.active) return true;

    // 输入 0 是麦克风，输入 1 是 TTS 参考；未连接的输入可能是 undefined 或空数组。
    const micChannels = inputs[0]?.length ? inputs[0] : undefined;
    const refChannels = inputs[1]?.length ? inputs[1] : undefined;
    const micLength = micChannels?.[0]?.length ?? 0;
    const refLength = refChannels?.[0]?.length ?? 0;
    const length = Math.max(micLength, refLength);
    if (length === 0) return true;

    // 两路始终一起推进：参考暂时没接上时也补 0，历史和麦克风保持同一时间轴。
    for (let index = 0; index < length; index += 1) {
      let micSample = 0;
      if (micChannels) {
        for (const channel of micChannels) micSample += channel[index] ?? 0;
        micSample /= micChannels.length;
      }
      let refSample = 0;
      if (refChannels) {
        for (const channel of refChannels) refSample += channel[index] ?? 0;
        refSample /= refChannels.length;
      }
      this.pushMicSample(micSample);
      this.pushRefSample(refSample);
    }
    // 在整块两路都写完之后再评估，避免麦克风比参考多推进一个样本导致对齐偏 1。
    if (this.echoSamples >= ECHO_WINDOW_SAMPLES) {
      this.echoSamples = 0;
      this.publishEcho();
    }
    return true;
  }

  pushMicSample(sample) {
    const bounded = clampSample(sample);
    this.micAccumulator += bounded;
    this.micCount += 1;
    this.micPhase += 1;
    if (this.micPhase < this.micRatio) return;

    // 分数相位重采样：44.1k 之类的输入平均落在 16k，而不是被整数比拖慢。
    this.micPhase -= this.micRatio;
    const resampled = this.micAccumulator / this.micCount;
    this.micAccumulator = 0;
    this.micCount = 0;

    this.micHistory[this.micHistoryIndex] = resampled;
    this.micHistoryIndex = (this.micHistoryIndex + 1) % ECHO_HISTORY_SAMPLES;
    if (this.micHistoryCount < ECHO_HISTORY_SAMPLES) this.micHistoryCount += 1;

    this.squareSum += resampled * resampled;
    this.levelCount += 1;
    this.samples[this.offset++] =
      resampled < 0 ? Math.round(resampled * 32768) : Math.round(resampled * 32767);

    this.echoSamples += 1;
    if (this.offset === this.samples.length) this.flush();
  }

  pushRefSample(sample) {
    const bounded = clampSample(sample);
    this.refAccumulator += bounded;
    this.refCount += 1;
    this.refPhase += 1;
    if (this.refPhase < this.refRatio) return;

    this.refPhase -= this.refRatio;
    const resampled = this.refAccumulator / this.refCount;
    this.refAccumulator = 0;
    this.refCount = 0;

    this.refHistory[this.refHistoryIndex] = resampled;
    this.refHistoryIndex = (this.refHistoryIndex + 1) % ECHO_HISTORY_SAMPLES;
    if (this.refHistoryCount < ECHO_HISTORY_SAMPLES) this.refHistoryCount += 1;
  }

  /**
   * 每 100 ms 评估一次：在 0–100 ms 延迟里找麦克风与参考相关性最高的对齐，
   * 最小二乘回声增益化简后，`echoScore` 就是归一化互相关的平方。
   * 设备增益、扬声器音量与麦克风灵敏度都被吸收，不需要按机器调阈值。
   */
  publishEcho() {
    if (this.micHistoryCount < ECHO_WINDOW_SAMPLES) return;

    copyRecent(this.micWindow, this.micHistory, this.micHistoryIndex, this.micHistoryCount);
    copyRecent(this.refWindow, this.refHistory, this.refHistoryIndex, this.refHistoryCount);

    let micSquare = 0;
    for (let index = 0; index < this.micWindow.length; index += 1) {
      micSquare += this.micWindow[index] * this.micWindow[index];
    }
    const micEnergy = Math.min(1, Math.sqrt(micSquare / this.micWindow.length));

    const micLength = decimateInto(this.micWindow, this.micDecimated, ECHO_DECIMATION);
    const refLength = decimateInto(this.refWindow, this.refDecimated, ECHO_DECIMATION);

    let micDecEnergy = 0;
    for (let index = 0; index < micLength; index += 1) {
      micDecEnergy += this.micDecimated[index] * this.micDecimated[index];
    }

    let echoScore = 0;
    if (micDecEnergy > 1e-9) {
      const maxLag = Math.min(
        Math.floor(ECHO_MAX_LAG_SAMPLES / ECHO_DECIMATION),
        Math.max(0, refLength - micLength),
      );
      let best = 0;
      for (let lag = 0; lag <= maxLag; lag += 1) {
        const base = refLength - micLength - lag;
        let cross = 0;
        let refEnergy = 0;
        for (let index = 0; index < micLength; index += 1) {
          const reference = this.refDecimated[base + index];
          cross += this.micDecimated[index] * reference;
          refEnergy += reference * reference;
        }
        if (refEnergy <= 1e-9) continue;
        const score = (cross * cross) / (micDecEnergy * refEnergy);
        if (score > best) best = score;
      }
      echoScore = Math.min(1, Math.max(0, best));
    }

    let refSquare = 0;
    for (let index = 0; index < this.refWindow.length; index += 1) {
      refSquare += this.refWindow[index] * this.refWindow[index];
    }
    const referenceRms = Math.sqrt(refSquare / this.refWindow.length);
    this.updateNoiseFloor(micEnergy, referenceRms >= REFERENCE_ACTIVE_RMS);

    this.port.postMessage({
      type: "echo",
      echoScore,
      micEnergy,
      noiseFloor: Math.min(1, Math.max(0, this.noiseFloor)),
    });
  }

  /**
   * 底噪只在没有朗读时更新：向下立即跟随，向上极慢，避免把用户连续说话当成新底噪。
   * 这里不读取 AEC 开关，AEC 是否生效只影响测出来的残差，不影响公式。
   */
  updateNoiseFloor(micEnergy, referenceActive) {
    if (referenceActive) return;
    if (!this.noiseInitialized) {
      this.noiseFloor = micEnergy;
      this.noiseInitialized = true;
      return;
    }
    if (micEnergy < this.noiseFloor) {
      this.noiseFloor = micEnergy;
      return;
    }
    this.noiseFloor += (micEnergy - this.noiseFloor) * NOISE_FLOOR_RISE;
  }

  flush() {
    if (this.offset === 0) return;
    const pcm = this.samples.slice(0, this.offset).buffer;
    const sequence = this.sequence++;
    const startSample = this.startSample;
    this.startSample += this.offset;
    // 电平独立于 credit：丢帧时仍然让 UI 看到麦克风输入是否有效。
    const rms = this.levelCount > 0 ? Math.sqrt(this.squareSum / this.levelCount) : 0;
    this.port.postMessage({ type: "level", level: Math.min(1, rms) });
    if (this.credits > 0) {
      this.credits -= 1;
      this.port.postMessage({ type: "frame", source: this.source, sequence, startSample, pcm }, [
        pcm,
      ]);
    }
    this.samples = new Int16Array(FRAME_SAMPLES);
    this.offset = 0;
    this.squareSum = 0;
    this.levelCount = 0;
  }
}

function clampSample(sample) {
  return Math.max(-1, Math.min(1, sample));
}

/** 把环形缓冲里最近的 `available` 个样本按时间顺序拷进目标数组，不足的前端补 0。 */
function copyRecent(target, ring, nextIndex, available) {
  const length = ring.length;
  const total = Math.min(target.length, available);
  const pad = target.length - total;
  target.fill(0, 0, pad);
  let cursor = (nextIndex - total + length) % length;
  for (let index = 0; index < total; index += 1) {
    target[pad + index] = ring[cursor];
    cursor = (cursor + 1) % length;
  }
}

/** 盒式抽取当作低通；只用于相关搜索，不参与送给 ASR 的 PCM。 */
function decimateInto(source, target, factor) {
  const length = Math.floor(source.length / factor);
  for (let index = 0; index < length; index += 1) {
    let sum = 0;
    const base = index * factor;
    for (let offset = 0; offset < factor; offset += 1) sum += source[base + offset];
    target[index] = sum / factor;
  }
  return length;
}

/** 输入采样率不合法时按 16k 处理；低于 16k 不做上采样，最多保持原速率。 */
function computeResampleRatio(inputSampleRate) {
  const fallback = typeof sampleRate === "number" ? sampleRate : 16_000;
  const rate = Number.isFinite(inputSampleRate) && inputSampleRate > 0 ? inputSampleRate : fallback;
  return Math.max(1, rate / 16_000);
}

registerProcessor("answra-pcm16-capture", AnswraPcmFrameProcessor);
