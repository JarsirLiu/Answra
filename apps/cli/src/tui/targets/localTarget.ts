/** 本机执行目标：复用宿主已注入的会话工厂，保持既有行为不变。 */
import type { ModelCredentialStore } from "@answra/credentials";
import type { SessionFrame } from "@answra/shared";
import { REMOTE_CAPABILITIES } from "@answra/shared/schema";
import type { ModelCatalog } from "../../model/catalog";
import type { ModelSettings, ProviderKeyStore } from "../../model/ports";
import { reasoningStatusLabel } from "../../model/reasoning";
import type { CodingSession } from "../../session/codingSession";
import type { TuiViewStore } from "../app/viewStore";
import type { TuiSessionFactory } from "../runController";
import { TuiRunController } from "../runController";
import type { TuiTarget } from "./target";

export interface LocalTargetOptions {
  store: TuiViewStore;
  createSession: TuiSessionFactory;
  readFrames(conversationId: string, afterSeq: number): Promise<SessionFrame[]>;
  workspaceRoot: string;
  modelSettings: ModelSettings;
  modelCredentials: ModelCredentialStore;
  providerKeys?: ProviderKeyStore;
  modelCatalog: ModelCatalog;
  initialSession?: CodingSession;
}

/** 本机目标不拥有宿主生命周期：宿主由组合根创建与释放。 */
export function createLocalTarget({
  store,
  createSession: sessionFactory,
  readFrames,
  workspaceRoot,
  modelSettings,
  modelCredentials,
  providerKeys,
  modelCatalog,
  initialSession,
}: LocalTargetOptions): TuiTarget {
  const createSession: TuiTarget["createSession"] = (model, accessToken, conversationId) =>
    conversationId === undefined
      ? sessionFactory(model, accessToken)
      : sessionFactory(model, accessToken, conversationId);

  const resolveAccessToken = async (): Promise<string | undefined> =>
    (await modelCredentials.read()) ?? undefined;

  const controller = new TuiRunController({
    store,
    createSession,
    resolveAccessToken,
  });
  if (initialSession !== undefined) controller.register(initialSession);

  return {
    kind: "local",
    info: { label: "本机", workspaceRoot },
    // 本机 coding host 实现全部本地能力；能力集与远程目标同形，分派层不需要分支。
    capabilities: new Set(REMOTE_CAPABILITIES),
    modelSettings,
    modelCredentials,
    ...(providerKeys === undefined ? {} : { providerKeys }),
    modelCatalog,
    controller,
    createSession,
    resolveAccessToken,
    readFrames,
    async activate() {
      store.setTarget(undefined);
      const session = controller.activeSession;
      if (session === undefined) {
        store.clearConversation();
        return;
      }
      const settings = await modelSettings.snapshot();
      store.setModelLabel(session.modelConfig.chat.model);
      store.setReasoningLabel(reasoningStatusLabel(settings));
      store.switchConversation(await session.refresh());
    },
    async dispose() {
      // 本机 host 由组合根持有；这里只解除会话引用，避免重复释放。
      controller.activeSession?.close();
    },
  };
}
