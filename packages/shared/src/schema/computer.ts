/**
 * 桌面操控（computer use）窄命令/结果契约。
 * Agent 工具定义动作语义；desktop main 只执行 OS 平台原语，并返回动作完成时的观察与时间。
 * 输入动作只绑定显示器：模型坐标直接使用最新整屏截图像素，
 * 直接作用于屏幕坐标下的可见内容；窗口列表与 activeWindow 只是只读观察信息，不作为输入目标。
 * 显示器与窗口只使用 desktop 侧生成的不透明 id，跨进程不传播原生句柄。
 */
import { z } from "zod";

/**
 * 模型可见的截图像素坐标上限。截图通常不超过 2,000 px 长边，预留到 10,000
 * 以覆盖未降采样的高分辨率显示器。0,0 是截图左上角。
 */
export const COMPUTER_COORDINATE_MAX = 10_000;
/** 仍用于区域裁剪与内部标注投影的归一化上限。 */
export const COMPUTER_NORMALIZED_COORDINATE_MAX = 1_000;
/** 单次键入文本上限；超出由工具在执行前拒绝，不静默截断。 */
export const COMPUTER_TEXT_MAX_CHARS = 4_096;
/** 单次滚轮增量绝对值上限。 */
export const COMPUTER_SCROLL_DELTA_MAX = 10_000;
/** 滚轮一格的标准增量（Windows WHEEL_DELTA）：增量必须是它的整数倍；正 deltaY 向下，正 deltaX 向右。 */
export const COMPUTER_SCROLL_DELTA_UNIT = 120;
/** 启动目标与参数上限。 */
export const COMPUTER_LAUNCH_TARGET_MAX_CHARS = 1_024;
export const COMPUTER_LAUNCH_ARG_MAX_CHARS = 512;
export const COMPUTER_LAUNCH_ARGS_MAX_COUNT = 16;
/** 滚轮期间可按住的修饰键白名单；用于 Ctrl+滚轮缩放、Shift+滚轮横向滚动等通用屏幕操作。 */
export const COMPUTER_SCROLL_MODIFIERS = ["ctrl", "alt", "shift", "win"] as const;
export const COMPUTER_SCROLL_MODIFIER_MAX_COUNT = COMPUTER_SCROLL_MODIFIERS.length;
export const computerModifierSchema = z.enum(COMPUTER_SCROLL_MODIFIERS);
export type ComputerModifier = z.infer<typeof computerModifierSchema>;

/** 单次快捷键组合最多键数与单个键名上限。 */
export const COMPUTER_KEY_CHORD_MAX_KEYS = 4;
export const COMPUTER_KEY_TOKEN_MAX_CHARS = 32;
/** 一次有序动作序列最多步骤数；只用于可预测短链，不承载长流程。 */
export const COMPUTER_SEQUENCE_MAX_STEPS = 8;
/** 一次只读窗口列表返回上限。 */
export const COMPUTER_MAX_WINDOWS = 64;
/** 截图传输上限与像素边上限；防止大图撑爆上下文。 */
export const COMPUTER_SCREENSHOT_MAX_BYTES = 5 * 1024 * 1024;
export const COMPUTER_SCREENSHOT_MAX_EDGE = 2_000;
/** 一次桌面平台原语的默认等待上限；超时按取消处理，不重试有副作用的动作。 */
export const COMPUTER_EXECUTE_TIMEOUT_MS = 30_000;
export const COMPUTER_GUIDE_MAX_ELEMENTS = 16;
export const COMPUTER_GUIDE_MAX_PATH_POINTS = 32;
export const COMPUTER_GUIDE_TEXT_MAX_CHARS = 160;
export const COMPUTER_GUIDE_TTL_MAX_MS = 30_000;
export const COMPUTER_GUIDE_DEFAULT_TTL_MS = 5_000;

const coordinateSchema = z.number().min(0).max(COMPUTER_COORDINATE_MAX);
const normalizedCoordinateSchema = z.number().min(0).max(COMPUTER_NORMALIZED_COORDINATE_MAX);
const scrollDeltaSchema = z
  .number()
  .int()
  .multipleOf(COMPUTER_SCROLL_DELTA_UNIT)
  .min(-COMPUTER_SCROLL_DELTA_MAX)
  .max(COMPUTER_SCROLL_DELTA_MAX);
const keyTokenSchema = z
  .string()
  .min(1)
  .max(COMPUTER_KEY_TOKEN_MAX_CHARS)
  .regex(/^[A-Za-z0-9+_-]+$/);

/** 滚轮期间按住的修饰键：不重复、至少一个、最多四种；仅 scroll 动作允许。 */
const scrollModifiersSchema = z
  .array(computerModifierSchema)
  .min(1)
  .max(COMPUTER_SCROLL_MODIFIER_MAX_COUNT)
  .refine((values) => new Set(values).size === values.length, {
    message: "修饰键不能重复",
  })
  .readonly();

/** 桌面侧生成的不透明 id（窗口/显示器/观察）；只是引用，不是原生句柄。 */
export const COMPUTER_OPAQUE_ID_MAX_CHARS = 64;
export const COMPUTER_OPAQUE_ID_PATTERN = "^[A-Za-z0-9_.:-]+$";
const opaqueIdSchema = z
  .string()
  .min(1)
  .max(COMPUTER_OPAQUE_ID_MAX_CHARS)
  .regex(/^[A-Za-z0-9_.:-]+$/);

/** 截图帧指纹：固定长度小写十六进制摘要，用于观察绑定与变化判断。 */
const frameFingerprintSchema = z
  .string()
  .length(64)
  .regex(/^[0-9a-f]{64}$/);

/** 窗口边界与显示器边界使用物理屏幕像素；可跨多显示器出现负坐标。 */
export const computerWindowBoundsSchema = z.strictObject({
  x: z.number().int(),
  y: z.number().int(),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
});
export type ComputerWindowBounds = z.infer<typeof computerWindowBoundsSchema>;

export const computerDisplaySchema = z.strictObject({
  id: opaqueIdSchema,
  /** 当前显示器在虚拟桌面里的物理像素边界。 */
  bounds: computerWindowBoundsSchema,
  /** 显示器 DPI 缩放比（截图像素相对逻辑像素），只用于解释尺寸。 */
  scaleFactor: z.number().positive().max(8),
});
export type ComputerDisplay = z.infer<typeof computerDisplaySchema>;

/**
 * 观察区域：相对目标显示器 bounds 的归一化矩形（0~1000），用于裁剪并放大截图细节。
 * 只影响返回的截图范围，不改变动作坐标语义（动作坐标始终相对整块显示器）。
 */
export const computerObservationRegionSchema = z
  .strictObject({
    x: normalizedCoordinateSchema,
    y: normalizedCoordinateSchema,
    width: z.number().positive().max(COMPUTER_NORMALIZED_COORDINATE_MAX),
    height: z.number().positive().max(COMPUTER_NORMALIZED_COORDINATE_MAX),
  })
  .refine(
    (region) =>
      region.x + region.width <= COMPUTER_NORMALIZED_COORDINATE_MAX &&
      region.y + region.height <= COMPUTER_NORMALIZED_COORDINATE_MAX,
    { message: "观察区域不能超出显示器范围" },
  );
export type ComputerObservationRegion = z.infer<typeof computerObservationRegionSchema>;

export const computerWindowSchema = z.strictObject({
  id: opaqueIdSchema,
  title: z.string().max(512),
  processName: z.string().max(256).nullable(),
  bounds: computerWindowBoundsSchema,
  isForeground: z.boolean(),
});
export type ComputerWindow = z.infer<typeof computerWindowSchema>;

/** 当前系统前台归属；Answra 自身窗口会从截图中隐藏，但仍可能拦截输入。 */
export const computerForegroundStateSchema = z.enum(["answra", "other", "none"]);
export type ComputerForegroundState = z.infer<typeof computerForegroundStateSchema>;

/** 截图载荷：base64 字节 + 媒体类型 + 像素尺寸，供 Agent 判断预算并注入下一轮模型请求。 */
export const computerScreenshotSchema = z.strictObject({
  mediaType: z.enum(["image/jpeg", "image/png"]),
  base64: z.string().min(1),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
});
export type ComputerScreenshot = z.infer<typeof computerScreenshotSchema>;

export const computerClickButtonSchema = z.enum(["left", "right", "middle"]);
export type ComputerClickButton = z.infer<typeof computerClickButtonSchema>;
export const computerClickCountSchema = z.union([z.literal(1), z.literal(2)]);
export type ComputerClickCount = z.infer<typeof computerClickCountSchema>;

export const COMPUTER_ACTION_METHODS = ["move", "click", "scroll", "type", "key"] as const;
export const computerActionMethodSchema = z.enum(COMPUTER_ACTION_METHODS);
export type ComputerActionMethod = z.infer<typeof computerActionMethodSchema>;

export const computerGuideColorSchema = z.enum(["amber", "blue", "red"]);
export type ComputerGuideColor = z.infer<typeof computerGuideColorSchema>;
const guidePointSchema = z.strictObject({ x: coordinateSchema, y: coordinateSchema });
const guideBaseSchema = { color: computerGuideColorSchema.optional() };
export const computerGuideElementSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("circle"),
    ...guideBaseSchema,
    x: coordinateSchema,
    y: coordinateSchema,
    radius: z.number().positive().max(COMPUTER_COORDINATE_MAX),
  }),
  z
    .strictObject({
      kind: z.literal("rect"),
      ...guideBaseSchema,
      x: coordinateSchema,
      y: coordinateSchema,
      width: z.number().positive().max(COMPUTER_COORDINATE_MAX),
      height: z.number().positive().max(COMPUTER_COORDINATE_MAX),
    })
    .refine(
      (v) => v.x + v.width <= COMPUTER_COORDINATE_MAX && v.y + v.height <= COMPUTER_COORDINATE_MAX,
      { message: "标注矩形不能超出显示器范围" },
    ),
  z.strictObject({
    kind: z.literal("arrow"),
    ...guideBaseSchema,
    from: guidePointSchema,
    to: guidePointSchema,
  }),
  z.strictObject({
    kind: z.literal("path"),
    ...guideBaseSchema,
    points: z.array(guidePointSchema).min(2).max(COMPUTER_GUIDE_MAX_PATH_POINTS).readonly(),
  }),
  z.strictObject({
    kind: z.literal("label"),
    ...guideBaseSchema,
    x: coordinateSchema,
    y: coordinateSchema,
    text: z.string().min(1).max(COMPUTER_GUIDE_TEXT_MAX_CHARS),
  }),
]);
export type ComputerGuideElement = z.infer<typeof computerGuideElementSchema>;
export const computerGuideCommandSchema = z.strictObject({
  method: z.literal("guide"),
  displayId: opaqueIdSchema,
  coordinateSpace: z.literal("pixel").optional(),
  /** 空数组会清除当前引导层。 */
  elements: z.array(computerGuideElementSchema).max(COMPUTER_GUIDE_MAX_ELEMENTS).readonly(),
  ttlMs: z.number().int().positive().max(COMPUTER_GUIDE_TTL_MAX_MS).optional(),
});
export type ComputerGuideCommand = z.infer<typeof computerGuideCommandSchema>;
const normalizedGuidePointSchema = z.strictObject({
  x: normalizedCoordinateSchema,
  y: normalizedCoordinateSchema,
});
const normalizedGuideElementSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("circle"),
    ...guideBaseSchema,
    x: normalizedCoordinateSchema,
    y: normalizedCoordinateSchema,
    radius: z.number().positive().max(COMPUTER_NORMALIZED_COORDINATE_MAX),
  }),
  z.strictObject({
    kind: z.literal("rect"),
    ...guideBaseSchema,
    x: normalizedCoordinateSchema,
    y: normalizedCoordinateSchema,
    width: z.number().positive().max(COMPUTER_NORMALIZED_COORDINATE_MAX),
    height: z.number().positive().max(COMPUTER_NORMALIZED_COORDINATE_MAX),
  }),
  z.strictObject({
    kind: z.literal("arrow"),
    ...guideBaseSchema,
    from: normalizedGuidePointSchema,
    to: normalizedGuidePointSchema,
  }),
  z.strictObject({
    kind: z.literal("path"),
    ...guideBaseSchema,
    points: z
      .array(normalizedGuidePointSchema)
      .min(2)
      .max(COMPUTER_GUIDE_MAX_PATH_POINTS)
      .readonly(),
  }),
  z.strictObject({
    kind: z.literal("label"),
    ...guideBaseSchema,
    x: normalizedCoordinateSchema,
    y: normalizedCoordinateSchema,
    text: z.string().min(1).max(COMPUTER_GUIDE_TEXT_MAX_CHARS),
  }),
]);
export const computerGuideStateSchema = z.strictObject({
  displayId: opaqueIdSchema,
  elements: z.array(normalizedGuideElementSchema).max(COMPUTER_GUIDE_MAX_ELEMENTS).readonly(),
  ttlMs: z.number().int().positive().max(COMPUTER_GUIDE_TTL_MAX_MS),
});
export type ComputerGuideState = z.infer<typeof computerGuideStateSchema>;

/** 一个状态变更动作步骤（坐标相对外层命令绑定的最新整屏截图；键盘动作作用于当前前台焦点）。 */
export const computerActionStepSchema = z.discriminatedUnion("method", [
  z.strictObject({
    method: z.literal("move"),
    x: coordinateSchema,
    y: coordinateSchema,
  }),
  z.strictObject({
    method: z.literal("click"),
    x: coordinateSchema,
    y: coordinateSchema,
    button: computerClickButtonSchema.optional(),
    count: computerClickCountSchema.optional(),
  }),
  z.strictObject({
    method: z.literal("scroll"),
    x: coordinateSchema.optional(),
    y: coordinateSchema.optional(),
    deltaX: scrollDeltaSchema.optional(),
    deltaY: scrollDeltaSchema,
    modifiers: scrollModifiersSchema.optional(),
  }),
  z.strictObject({
    method: z.literal("type"),
    text: z.string().min(1).max(COMPUTER_TEXT_MAX_CHARS),
  }),
  z.strictObject({
    method: z.literal("key"),
    keys: z.array(keyTokenSchema).min(1).max(COMPUTER_KEY_CHORD_MAX_KEYS).readonly(),
  }),
]);
export type ComputerActionStep = z.infer<typeof computerActionStepSchema>;

/** 单步时序：批次中每个已执行步骤的动作开始/完成时间。 */
export const computerStepTimingSchema = z.strictObject({
  index: z
    .number()
    .int()
    .nonnegative()
    .max(COMPUTER_SEQUENCE_MAX_STEPS - 1),
  method: computerActionMethodSchema,
  actionStartedAt: z.number().int().nonnegative(),
  actionCompletedAt: z.number().int().nonnegative(),
});
export type ComputerStepTiming = z.infer<typeof computerStepTimingSchema>;

/** 状态变更输入命令只绑定显示器；不绑定窗口，也不要求或改变窗口前台归属。 */
const displayBindingFields = {
  displayId: opaqueIdSchema,
  coordinateSpace: z.literal("pixel").optional(),
};

/**
 * Agent → desktop 的窄反向请求：只承载桌面观察与输入原语，不是通用 RPC。
 * 不承载任意脚本、shell 命令或应用实现细节。
 */
export const computerExecuteCommandSchema = z.discriminatedUnion("method", [
  computerGuideCommandSchema,
  z.strictObject({
    method: z.literal("observe"),
    listWindows: z.boolean().optional(),
    region: computerObservationRegionSchema.optional(),
  }),
  z.strictObject({
    method: z.literal("move"),
    ...displayBindingFields,
    x: coordinateSchema,
    y: coordinateSchema,
  }),
  z.strictObject({
    method: z.literal("click"),
    ...displayBindingFields,
    x: coordinateSchema,
    y: coordinateSchema,
    button: computerClickButtonSchema.optional(),
    count: computerClickCountSchema.optional(),
  }),
  z.strictObject({
    method: z.literal("scroll"),
    ...displayBindingFields,
    x: coordinateSchema.optional(),
    y: coordinateSchema.optional(),
    deltaX: scrollDeltaSchema.optional(),
    deltaY: scrollDeltaSchema,
    modifiers: scrollModifiersSchema.optional(),
  }),
  z.strictObject({
    method: z.literal("type"),
    ...displayBindingFields,
    text: z.string().min(1).max(COMPUTER_TEXT_MAX_CHARS),
  }),
  z.strictObject({
    method: z.literal("key"),
    ...displayBindingFields,
    keys: z.array(keyTokenSchema).min(1).max(COMPUTER_KEY_CHORD_MAX_KEYS).readonly(),
  }),
  z.strictObject({
    method: z.literal("sequence"),
    ...displayBindingFields,
    steps: z.array(computerActionStepSchema).min(1).max(COMPUTER_SEQUENCE_MAX_STEPS).readonly(),
  }),
  z.strictObject({
    method: z.literal("launch-app"),
    target: z.string().min(1).max(COMPUTER_LAUNCH_TARGET_MAX_CHARS),
    args: z
      .array(z.string().max(COMPUTER_LAUNCH_ARG_MAX_CHARS))
      .max(COMPUTER_LAUNCH_ARGS_MAX_COUNT)
      .readonly()
      .optional(),
  }),
]);
export type ComputerExecuteCommand = z.infer<typeof computerExecuteCommandSchema>;

export const COMPUTER_EXECUTE_ERROR_CODES = [
  "invalid-command",
  "unavailable",
  "unsupported-platform",
  "action-failed",
  "capture-failed",
  "launch-failed",
  "timeout",
  "cancelled",
] as const;
export type ComputerExecuteErrorCode = (typeof COMPUTER_EXECUTE_ERROR_CODES)[number];

/**
 * 动作完成时的观察：每次成功命令都返回完整截图、显示器、当前前台窗口与时间信息。
 * `stable` 为 false 表示到有界等待期限时画面仍在变化，返回的仍是最新完整帧；调用方仅需在画面明显不完整时再观察。
 * 观察也带有不透明 `observationId` 与轻量 `frameFingerprint` 用于日志与变化判断，不用于绑定后续动作；
 * 序列命令还会返回每步时序 `steps`。
 */
export const computerObservationSchema = z.strictObject({
  observationId: opaqueIdSchema,
  frameFingerprint: frameFingerprintSchema,
  actionStartedAt: z.number().int().nonnegative(),
  actionCompletedAt: z.number().int().nonnegative(),
  capturedAt: z.number().int().nonnegative(),
  settleWaitMs: z.number().int().nonnegative(),
  captureMs: z.number().int().nonnegative(),
  stable: z.boolean(),
  display: computerDisplaySchema,
  /** 明确区分 Answra 自身在前台与没有任何可见普通窗口。 */
  foreground: computerForegroundStateSchema,
  activeWindow: computerWindowSchema.nullable(),
  /** 仅 observe(region) 返回：截图对应的显示器归一化区域；动作坐标仍相对整块显示器。 */
  region: computerObservationRegionSchema.optional(),
  windows: z.array(computerWindowSchema).max(COMPUTER_MAX_WINDOWS).readonly().optional(),
  steps: z.array(computerStepTimingSchema).max(COMPUTER_SEQUENCE_MAX_STEPS).readonly().optional(),
  screenshot: computerScreenshotSchema,
});
export type ComputerObservation = z.infer<typeof computerObservationSchema>;

/** 失败结果可带批次进度：已完成步骤数、失败步骤下标与已完成步骤时序。 */
export const computerExecuteFailureSchema = z.strictObject({
  ok: z.literal(false),
  code: z.enum(COMPUTER_EXECUTE_ERROR_CODES),
  message: z.string().max(512),
  completedSteps: z.number().int().nonnegative().max(COMPUTER_SEQUENCE_MAX_STEPS).optional(),
  failedStepIndex: z
    .number()
    .int()
    .nonnegative()
    .max(COMPUTER_SEQUENCE_MAX_STEPS - 1)
    .optional(),
  steps: z.array(computerStepTimingSchema).max(COMPUTER_SEQUENCE_MAX_STEPS).readonly().optional(),
});

export const computerExecuteResultSchema = z.union([
  z.strictObject({ ok: z.literal(true), guide: computerGuideStateSchema }),
  z.strictObject({
    ok: z.literal(true),
    observation: computerObservationSchema,
  }),
  computerExecuteFailureSchema,
]);
export type ComputerExecuteResult = z.infer<typeof computerExecuteResultSchema>;
