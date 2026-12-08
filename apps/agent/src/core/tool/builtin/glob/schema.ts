/** Glob 的模型输入、schema 与共享边界；不执行文件搜索。 */

import type { JSONSchema7 } from "ai";

export interface GlobInput {
  pattern: string;
  path?: string;
}

export const MAX_GLOB_PATTERN_LENGTH = 1024;

export const GLOB_INPUT_SCHEMA: JSONSchema7 = {
  type: "object",
  properties: {
    pattern: {
      type: "string",
      minLength: 1,
      maxLength: MAX_GLOB_PATTERN_LENGTH,
      description: 'Glob pattern to match file paths against, e.g. "**/*.ts" or "src/**/*.tsx".',
    },
    path: {
      type: "string",
      minLength: 1,
      maxLength: 1024,
      description:
        'Directory to search in. Defaults to the workspace root. Must be an existing directory; omit this field instead of passing "undefined" or "null".',
    },
  },
  required: ["pattern"],
  additionalProperties: false,
};
