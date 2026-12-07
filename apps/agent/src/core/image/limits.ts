/**
 * 图片预算的单一常量来源：read 图片分支与对话入口归一化共用。
 *
 * 这些数字是产品约束，不是实现细节；改任意一个都会改变模型实际看到的字节，
 * 必须同步更新对应 Note 并重新做验收。
 */

/** 源文件硬拒绝线：超过即拒绝，不再尝试压缩。 */
export const IMAGE_SOURCE_MAX_BYTES = 20 * 1024 * 1024;

/** 源图像素硬拒绝线：解码前拦截图片炸弹。 */
export const IMAGE_SOURCE_MAX_PIXELS = 50_000_000;

/** 送模图片的最长边；超出按比例缩小。 */
export const IMAGE_OUTPUT_MAX_EDGE = 2_000;

/** 单张输出预算（解码后字节，约 5MB base64）。 */
export const IMAGE_OUTPUT_MAX_BYTES = 3_750_000;

/** 单条消息的图片解码字节总预算。 */
export const IMAGE_MESSAGE_MAX_BYTES = 24 * 1024 * 1024;

/** 小图优先用 PNG：像素面积低于该值时不走 JPEG 阶梯，避免文字截图被糊掉。 */
export const PNG_PREFERRED_MAX_PIXELS = 1_000_000;

/** 单张仍超预算时依次尝试的 JPEG 质量。 */
export const JPEG_QUALITY_LADDER = [80, 70, 55, 40] as const;

/** 单轮缩放比例。 */
export const OUTPUT_SHRINK_STEP = 0.75;

/** 最多缩放几轮，防止死循环。 */
export const OUTPUT_SHRINK_ROUNDS = 4;
