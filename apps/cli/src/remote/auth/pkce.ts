/** CLI 公共客户端的 PKCE S256；verifier 只存在内存，不落盘。 */
import { createHash, randomBytes } from "node:crypto";

const VERIFIER_BYTES = 32;

export interface PkceChallenge {
  verifier: string;
  challenge: string;
}

/** RFC 7636 无填充 base64url。 */
export function base64Url(buffer: Buffer): string {
  return buffer.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function createPkceChallenge(): PkceChallenge {
  const verifier = base64Url(randomBytes(VERIFIER_BYTES));
  return {
    verifier,
    challenge: base64Url(createHash("sha256").update(verifier, "ascii").digest()),
  };
}
