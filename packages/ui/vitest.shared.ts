import featureIds from "@answra/shared/release-features.json";

/**
 * 两个 Vitest 配置共享的编译期常量。
 *
 * UI 测试按「功能全开」运行，功能裁剪只由构建的 Profile 决定；单元与布局两个
 * project 必须看到同一组特性开关，否则布局用例会渲染出与单元用例不同的分支。
 */
export const uiFeatureDefines = Object.fromEntries(
  featureIds.map((feature) => [
    `__ANSWRA_FEATURE_${feature.toUpperCase().replaceAll("-", "_")}__`,
    "true",
  ]),
);
