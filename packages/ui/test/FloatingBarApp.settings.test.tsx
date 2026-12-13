import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { FloatingBarApp } from "../src/app/FloatingBarApp";
import { createConversationBridge, resetFloatingBarTestState } from "./support/floatingBarHarness";

describe("floating bar settings", () => {
  beforeEach(resetFloatingBarTestState);

  it("toggles ambient background following in settings and persists the choice", () => {
    render(<FloatingBarApp />);
    fireEvent.click(screen.getByRole("button", { name: "打开设置" }));

    const toggle = screen.getByRole("checkbox", { name: /跟随背景色/ });
    expect(toggle).not.toBeChecked();
    expect(toggle).not.toBeDisabled();

    fireEvent.click(toggle);
    expect(toggle).toBeChecked();
    expect(localStorage.getItem("answra-ambient-follow")).toBe("on");

    fireEvent.click(toggle);
    expect(localStorage.getItem("answra-ambient-follow")).toBe("off");
  });

  it("does not offer the removed chameleon veil levels in settings", () => {
    render(<FloatingBarApp />);
    fireEvent.click(screen.getByRole("button", { name: "打开设置" }));

    // 「隐蔽强度」四档已移除：文字不再按对比度求解，避免灰雾字
    expect(screen.queryByRole("button", { name: "隐蔽" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "贴合" })).not.toBeInTheDocument();
    // 前景透明度仍在：它是唯一的前景淡化自由度
    expect(screen.getByRole("slider", { name: "前景透明度" })).toBeInTheDocument();
  });

  it("offers local model configuration in development and switches to cloud subscription", async () => {
    const bridge = {
      ...createConversationBridge(),
      getModelSettings: vi.fn().mockResolvedValue({
        source: "local",
        localAvailable: true,
        providerId: "custom",
        baseUrl: "http://127.0.0.1:1234/v1",
        model: "local-model",
        answerModel: "",
        configured: true,
      }),
      revealModelApiKey: vi.fn().mockResolvedValue({ apiKey: "secret-key" }),
      saveModelSettings: vi.fn().mockImplementation(async (settings) => ({
        source: settings.source,
        localAvailable: true,
        providerId: settings.providerId ?? "custom",
        baseUrl: settings.baseUrl,
        model: settings.model,
        answerModel: settings.answerModel ?? "",
        configured: Boolean(settings.baseUrl && settings.model),
      })),
    };
    render(<FloatingBarApp bridge={bridge} />);
    fireEvent.click(screen.getByRole("button", { name: "打开设置" }));

    // 「设置」页先常规后模型：高频开关在更易触达的上方
    await screen.findByRole("heading", { name: "模型" });
    expect(screen.getAllByRole("heading").map((heading) => heading.textContent)).toEqual([
      "常规",
      "模型",
    ]);
    expect(screen.getByPlaceholderText("http://127.0.0.1:1234/v1")).toHaveValue(
      "http://127.0.0.1:1234/v1",
    );
    expect(screen.getByPlaceholderText("必填")).toHaveValue("local-model");
    expect(screen.getByRole("button", { name: "保存" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "云端订阅" }));
    await waitFor(() =>
      expect(bridge.saveModelSettings).toHaveBeenCalledWith(
        expect.objectContaining({ source: "cloud" }),
      ),
    );
    await waitFor(() =>
      expect(screen.queryByPlaceholderText("http://127.0.0.1:1234/v1")).not.toBeInTheDocument(),
    );

    fireEvent.click(screen.getByRole("button", { name: "本地模型" }));
    await waitFor(() =>
      expect(bridge.saveModelSettings).toHaveBeenCalledWith(
        expect.objectContaining({ source: "local", model: "local-model" }),
      ),
    );

    fireEvent.change(screen.getByPlaceholderText("必填"), {
      target: { value: "edited-model" },
    });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() =>
      expect(bridge.saveModelSettings).toHaveBeenCalledWith(
        expect.objectContaining({ source: "local", model: "edited-model" }),
      ),
    );
  });

  it("saves the unified reasoning chosen for the provider", async () => {
    const bridge = {
      ...createConversationBridge(),
      getModelSettings: vi.fn().mockResolvedValue({
        source: "local",
        localAvailable: true,
        providerId: "deepseek",
        baseUrl: "https://api.deepseek.com/v1",
        model: "deepseek-chat",
        answerModel: "",
        configured: true,
      }),
      revealModelApiKey: vi.fn().mockResolvedValue({ apiKey: null }),
      saveModelSettings: vi.fn().mockImplementation(async (settings) => ({
        source: settings.source,
        localAvailable: true,
        providerId: settings.providerId ?? "custom",
        baseUrl: settings.baseUrl,
        model: settings.model,
        answerModel: settings.answerModel ?? "",
        reasoning: settings.reasoning,
        configured: Boolean(settings.baseUrl && settings.model),
      })),
      openExternal: vi.fn(),
    };
    render(<FloatingBarApp bridge={bridge} />);
    fireEvent.click(screen.getByRole("button", { name: "打开设置" }));
    await screen.findByRole("heading", { name: "模型" });

    const reasoning = screen.getByRole("button", { name: "推理强度" });
    expect(reasoning).toHaveTextContent("默认");

    fireEvent.click(reasoning);
    // DeepSeek 文档只有三档强度，不展示「中」。
    expect(screen.queryByRole("option", { name: "中" })).not.toBeInTheDocument();
    expect(screen.getByRole("listbox", { name: "推理强度" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("option", { name: "关闭思考" }));
    expect(reasoning).toHaveTextContent("关闭思考");
    expect(screen.queryByRole("listbox")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "保存" }));

    await waitFor(() =>
      expect(bridge.saveModelSettings).toHaveBeenCalledWith(
        expect.objectContaining({ reasoning: "off" }),
      ),
    );
  });

  it("resets the reasoning choice when the provider changes", async () => {
    const saved: unknown[] = [];
    const bridge = {
      ...createConversationBridge(),
      getModelSettings: vi.fn().mockResolvedValue({
        source: "local",
        localAvailable: true,
        providerId: "deepseek",
        baseUrl: "https://api.deepseek.com/v1",
        model: "deepseek-chat",
        answerModel: "",
        reasoning: "high",
        configured: true,
      }),
      revealModelApiKey: vi.fn().mockResolvedValue({ apiKey: null }),
      saveModelSettings: vi.fn().mockImplementation(async (settings) => {
        saved.push(settings);
        return {
          source: settings.source,
          localAvailable: true,
          providerId: settings.providerId ?? "custom",
          baseUrl: settings.baseUrl,
          model: settings.model,
          answerModel: settings.answerModel ?? "",
          configured: Boolean(settings.baseUrl && settings.model),
        };
      }),
      openExternal: vi.fn(),
    };
    render(<FloatingBarApp bridge={bridge} />);
    fireEvent.click(screen.getByRole("button", { name: "打开设置" }));
    await screen.findByRole("heading", { name: "模型" });
    expect(screen.getByRole("button", { name: "推理强度" })).toHaveTextContent("高");

    fireEvent.click(screen.getByRole("button", { name: "模型供应商" }));
    fireEvent.click(screen.getByRole("option", { name: "智谱 GLM" }));

    // 换厂商就是换存储键：旧档位不能带给目标模型。
    expect(screen.getByRole("button", { name: "推理强度" })).toHaveTextContent("默认");

    fireEvent.change(screen.getByPlaceholderText("必填"), { target: { value: "glm-5" } });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() =>
      expect(bridge.saveModelSettings).toHaveBeenCalledWith(
        expect.objectContaining({ providerId: "zhipu", model: "glm-5" }),
      ),
    );
    expect(saved.at(-1)).not.toHaveProperty("reasoning");
  });

  it("resets the reasoning choice when the model id changes", async () => {
    const saved: unknown[] = [];
    const bridge = {
      ...createConversationBridge(),
      getModelSettings: vi.fn().mockResolvedValue({
        source: "local",
        localAvailable: true,
        providerId: "deepseek",
        baseUrl: "https://api.deepseek.com/v1",
        model: "deepseek-chat",
        answerModel: "",
        reasoning: "high",
        configured: true,
      }),
      revealModelApiKey: vi.fn().mockResolvedValue({ apiKey: null }),
      saveModelSettings: vi.fn().mockImplementation(async (settings) => {
        saved.push(settings);
        return {
          source: settings.source,
          localAvailable: true,
          providerId: settings.providerId ?? "custom",
          baseUrl: settings.baseUrl,
          model: settings.model,
          answerModel: settings.answerModel ?? "",
          configured: Boolean(settings.baseUrl && settings.model),
        };
      }),
      openExternal: vi.fn(),
    };
    render(<FloatingBarApp bridge={bridge} />);
    fireEvent.click(screen.getByRole("button", { name: "打开设置" }));
    await screen.findByRole("heading", { name: "模型" });

    fireEvent.change(screen.getByPlaceholderText("必填"), {
      target: { value: "deepseek-reasoner" },
    });

    expect(screen.getByRole("button", { name: "推理强度" })).toHaveTextContent("默认");

    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() =>
      expect(bridge.saveModelSettings).toHaveBeenCalledWith(
        expect.objectContaining({ model: "deepseek-reasoner" }),
      ),
    );
    expect(saved.at(-1)).not.toHaveProperty("reasoning");
  });

  it("picks a catalog provider, locks the endpoint, and saves the provider id", async () => {
    const bridge = {
      ...createConversationBridge(),
      getModelSettings: vi.fn().mockResolvedValue({
        source: "local",
        localAvailable: true,
        providerId: "custom",
        baseUrl: "http://127.0.0.1:1234/v1",
        model: "local-model",
        answerModel: "",
        configured: true,
      }),
      revealModelApiKey: vi.fn().mockResolvedValue({ apiKey: null }),
      saveModelSettings: vi.fn().mockImplementation(async (settings) => ({
        source: settings.source,
        localAvailable: true,
        providerId: settings.providerId ?? "custom",
        baseUrl: settings.baseUrl,
        model: settings.model,
        answerModel: settings.answerModel ?? "",
        configured: Boolean(settings.baseUrl && settings.model),
      })),
      openExternal: vi.fn(),
    };
    render(<FloatingBarApp bridge={bridge} />);
    fireEvent.click(screen.getByRole("button", { name: "打开设置" }));
    await screen.findByRole("heading", { name: "模型" });

    fireEvent.click(screen.getByRole("button", { name: "模型供应商" }));
    fireEvent.click(screen.getByRole("option", { name: "DeepSeek" }));

    // 选中目录厂商后端点由目录锁定，只有「自定义」才给端点输入框。
    expect(screen.queryByPlaceholderText("http://127.0.0.1:1234/v1")).not.toBeInTheDocument();
    // 未保存过的厂商没有条目可切回：模型名要重新填，也不能沿用上一家的 Key。
    expect(screen.getByPlaceholderText("必填")).toHaveValue("");
    expect(screen.getByLabelText("API Key")).toHaveValue("");
    expect(screen.getByLabelText("API Key")).toHaveAttribute("placeholder", "粘贴 API Key");

    fireEvent.click(screen.getByRole("button", { name: "获取 API Key" }));
    expect(bridge.openExternal).toHaveBeenCalledWith("https://platform.deepseek.com/api_keys");

    fireEvent.change(screen.getByPlaceholderText("必填"), { target: { value: "deepseek-chat" } });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() =>
      expect(bridge.saveModelSettings).toHaveBeenCalledWith(
        expect.objectContaining({
          source: "local",
          providerId: "deepseek",
          baseUrl: "https://api.deepseek.com/v1",
          model: "deepseek-chat",
        }),
      ),
    );
  });

  it("switches back to a saved provider without retyping the model or key", async () => {
    const currentView = {
      source: "local" as const,
      localAvailable: true,
      providerId: "qwen",
      baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
      model: "qwen-max",
      answerModel: "",
      configured: true,
      saved: [
        { providerId: "deepseek", baseUrl: "https://api.deepseek.com/v1", model: "deepseek-chat" },
      ],
    };
    const activatedView = {
      ...currentView,
      providerId: "deepseek",
      baseUrl: "https://api.deepseek.com/v1",
      model: "deepseek-chat",
      saved: [
        {
          providerId: "qwen",
          baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
          model: "qwen-max",
        },
      ],
    };
    const bridge = {
      ...createConversationBridge(),
      getModelSettings: vi.fn().mockResolvedValue(currentView),
      activateModelSaved: vi.fn().mockResolvedValue(activatedView),
      saveModelSettings: vi.fn(),
      revealModelApiKey: vi
        .fn()
        .mockResolvedValueOnce({ apiKey: null })
        .mockResolvedValue({ apiKey: "deepseek-key" }),
    };
    render(<FloatingBarApp bridge={bridge} />);
    fireEvent.click(screen.getByRole("button", { name: "打开设置" }));
    await screen.findByRole("heading", { name: "模型" });

    fireEvent.click(screen.getByRole("button", { name: "模型供应商" }));
    fireEvent.click(screen.getByRole("option", { name: "DeepSeek" }));

    // 已保存的厂商直接切换：模型 ID 与 Key 都由配置带回，不需要保存按钮。
    await waitFor(() =>
      expect(bridge.activateModelSaved).toHaveBeenCalledWith({
        providerId: "deepseek",
        baseUrl: "https://api.deepseek.com/v1",
      }),
    );
    expect(screen.getByPlaceholderText("必填")).toHaveValue("deepseek-chat");
    await waitFor(() => expect(screen.getByLabelText("API Key")).toHaveValue("deepseek-key"));
    expect(screen.getByLabelText("API Key")).toHaveAttribute("type", "password");
    expect(bridge.saveModelSettings).not.toHaveBeenCalled();
  });

  it("restores the active provider when the vendor dropdown returns to it", async () => {
    const currentView = {
      source: "local" as const,
      localAvailable: true,
      providerId: "qwen",
      baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
      model: "qwen-max",
      answerModel: "",
      configured: true,
      saved: [],
    };
    const bridge = {
      ...createConversationBridge(),
      getModelSettings: vi.fn().mockResolvedValue(currentView),
      activateModelSaved: vi.fn(),
      saveModelSettings: vi.fn(),
      revealModelApiKey: vi.fn().mockResolvedValue({ apiKey: null }),
    };
    render(<FloatingBarApp bridge={bridge} />);
    fireEvent.click(screen.getByRole("button", { name: "打开设置" }));
    await screen.findByRole("heading", { name: "模型" });
    expect(screen.getByPlaceholderText("必填")).toHaveValue("qwen-max");

    // 切到未保存的厂商先清空：用户要配置的是新厂商。
    fireEvent.click(screen.getByRole("button", { name: "模型供应商" }));
    fireEvent.click(screen.getByRole("option", { name: "DeepSeek" }));
    expect(screen.getByPlaceholderText("必填")).toHaveValue("");

    // 切回当前厂商不能留下空表单，否则保存会覆盖掉磁盘上的配置。
    fireEvent.click(screen.getByRole("button", { name: "模型供应商" }));
    fireEvent.click(screen.getByRole("option", { name: "通义千问" }));
    expect(screen.getByPlaceholderText("必填")).toHaveValue("qwen-max");
    expect(screen.getByLabelText("API Key")).toHaveAttribute("placeholder", "留空沿用已保存的 Key");
    expect(bridge.activateModelSaved).not.toHaveBeenCalled();
    expect(bridge.saveModelSettings).not.toHaveBeenCalled();
  });

  it("lists endpoint models for the model id field and still accepts a hand-written id", async () => {
    const bridge = {
      ...createConversationBridge(),
      getModelSettings: vi.fn().mockResolvedValue({
        source: "local",
        localAvailable: true,
        providerId: "custom",
        baseUrl: "http://127.0.0.1:1234/v1",
        model: "local-model",
        answerModel: "",
        configured: true,
      }),
      revealModelApiKey: vi.fn().mockResolvedValue({ apiKey: "secret-key" }),
      listModelIds: vi.fn().mockResolvedValue({ models: ["qwen2.5-7b", "llama-3.2-3b"] }),
      saveModelSettings: vi.fn(),
    };
    render(<FloatingBarApp bridge={bridge} />);
    fireEvent.click(screen.getByRole("button", { name: "打开设置" }));
    await screen.findByRole("heading", { name: "模型" });

    fireEvent.click(screen.getByRole("button", { name: "选择模型 ID" }));
    await screen.findByRole("option", { name: "qwen2.5-7b" });
    // 候选从当前端点读取，带上输入框里的 Key；只读列表，不写配置。
    expect(bridge.listModelIds).toHaveBeenCalledWith({
      baseUrl: "http://127.0.0.1:1234/v1",
      apiKey: "secret-key",
    });

    fireEvent.click(screen.getByRole("option", { name: "qwen2.5-7b" }));
    expect(screen.getByPlaceholderText("必填")).toHaveValue("qwen2.5-7b");
    expect(bridge.saveModelSettings).not.toHaveBeenCalled();

    // 手写模型 ID 仍然可用，不被候选列表锁死。
    fireEvent.change(screen.getByPlaceholderText("必填"), { target: { value: "my-local-model" } });
    expect(screen.getByPlaceholderText("必填")).toHaveValue("my-local-model");
  });

  it("switches to cloud without persisting another vendor's draft", async () => {
    const currentView = {
      source: "local" as const,
      localAvailable: true,
      providerId: "qwen",
      baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
      model: "qwen-max",
      answerModel: "",
      configured: true,
    };
    const bridge = {
      ...createConversationBridge(),
      getModelSettings: vi.fn().mockResolvedValue(currentView),
      revealModelApiKey: vi.fn().mockResolvedValue({ apiKey: null }),
      saveModelSettings: vi
        .fn()
        .mockImplementation(async (settings) => ({ ...currentView, source: settings.source })),
    };
    render(<FloatingBarApp bridge={bridge} />);
    fireEvent.click(screen.getByRole("button", { name: "打开设置" }));
    await screen.findByRole("heading", { name: "模型" });

    // 选了一个还没填的新厂商后直接切云端：只切来源，不能把 DeepSeek 的空表单写进配置。
    fireEvent.click(screen.getByRole("button", { name: "模型供应商" }));
    fireEvent.click(screen.getByRole("option", { name: "DeepSeek" }));
    expect(screen.getByPlaceholderText("必填")).toHaveValue("");

    fireEvent.click(screen.getByRole("button", { name: "云端订阅" }));
    await waitFor(() =>
      expect(bridge.saveModelSettings).toHaveBeenCalledWith(
        expect.objectContaining({
          source: "cloud",
          providerId: "qwen",
          baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
          model: "qwen-max",
        }),
      ),
    );
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("does not carry another vendor's typed key across a source switch", async () => {
    const currentView = {
      source: "local" as const,
      localAvailable: true,
      providerId: "qwen",
      baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
      model: "qwen-max",
      answerModel: "",
      configured: true,
    };
    const bridge = {
      ...createConversationBridge(),
      getModelSettings: vi.fn().mockResolvedValue(currentView),
      revealModelApiKey: vi.fn().mockResolvedValue({ apiKey: "qwen-key" }),
      saveModelSettings: vi
        .fn()
        .mockImplementation(async (settings) => ({ ...currentView, source: settings.source })),
    };
    render(<FloatingBarApp bridge={bridge} />);
    fireEvent.click(screen.getByRole("button", { name: "打开设置" }));
    await screen.findByRole("heading", { name: "模型" });

    fireEvent.click(screen.getByRole("button", { name: "模型供应商" }));
    fireEvent.click(screen.getByRole("option", { name: "DeepSeek" }));
    fireEvent.change(screen.getByLabelText("API Key"), { target: { value: "deepseek-key" } });

    fireEvent.click(screen.getByRole("button", { name: "云端订阅" }));
    await waitFor(() =>
      expect(bridge.saveModelSettings).toHaveBeenCalledWith(
        expect.objectContaining({ source: "cloud", providerId: "qwen" }),
      ),
    );
    fireEvent.click(screen.getByRole("button", { name: "本地模型" }));

    // 回到当前厂商后模型恢复为 qwen：DeepSeek 手填的 Key 不能留下，回填 qwen 自己的已存 Key。
    await waitFor(() => expect(screen.getByPlaceholderText("必填")).toHaveValue("qwen-max"));
    await waitFor(() => expect(screen.getByLabelText("API Key")).toHaveValue("qwen-key"));
    expect(screen.getByLabelText("API Key")).not.toHaveValue("deepseek-key");
  });

  it("shows cloud subscription without local model configuration in packaged builds", async () => {
    const bridge = {
      ...createConversationBridge(),
      getModelSettings: vi.fn().mockResolvedValue({
        source: "cloud",
        localAvailable: false,
        providerId: "custom",
        baseUrl: "",
        model: "",
        answerModel: "",
        configured: false,
      }),
    };
    render(<FloatingBarApp bridge={bridge} />);
    fireEvent.click(screen.getByRole("button", { name: "打开设置" }));

    // 禁用本地来源时必须保留「模型」分组，让用户看到当前来源是云端订阅。
    await screen.findByRole("heading", { name: "模型" });
    expect(screen.getByText("云端订阅")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "本地模型" })).not.toBeInTheDocument();
    expect(screen.queryByPlaceholderText("http://127.0.0.1:1234/v1")).not.toBeInTheDocument();
    expect(screen.queryByPlaceholderText("必填")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "保存" })).not.toBeInTheDocument();
  });

  it("keeps local model configuration when the key cannot be read", async () => {
    const bridge = {
      ...createConversationBridge(),
      getModelSettings: vi.fn().mockResolvedValue({
        source: "local",
        localAvailable: true,
        providerId: "custom",
        baseUrl: "http://127.0.0.1:1234/v1",
        model: "local-model",
        answerModel: "",
        configured: true,
      }),
      revealModelApiKey: vi
        .fn()
        .mockRejectedValue(new Error("CredentialStoreUnavailableError: 系统凭据库不可用")),
    };
    render(<FloatingBarApp bridge={bridge} />);
    fireEvent.click(screen.getByRole("button", { name: "打开设置" }));

    // 凭据库读不到 Key 只降级为错误提示，不能把「模型」分组整块丢掉
    await screen.findByRole("heading", { name: "模型" });
    expect(screen.getByPlaceholderText("http://127.0.0.1:1234/v1")).toHaveValue(
      "http://127.0.0.1:1234/v1",
    );
    expect(screen.getByRole("alert")).toHaveTextContent(/无法读取系统中的 API Key/);
  });

  it("shows the read error instead of hiding the model group", async () => {
    const bridge = {
      ...createConversationBridge(),
      getModelSettings: vi.fn().mockRejectedValue(new Error("共享配置不是合法 JSON")),
    };
    render(<FloatingBarApp bridge={bridge} />);
    fireEvent.click(screen.getByRole("button", { name: "打开设置" }));

    // 配置损坏时不能整块消失；用户至少要知道是读取失败，而不是「没有模型设置」。
    expect(await screen.findByRole("heading", { name: "模型" })).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("共享配置不是合法 JSON");
  });

  it("renders only the provider form without saved-provider entries or status text", async () => {
    const view = {
      source: "local" as const,
      localAvailable: true,
      providerId: "nvidia",
      baseUrl: "https://integrate.api.nvidia.com/v1",
      model: "nvidia-model",
      answerModel: "",
      configured: true,
    };
    const bridge = {
      ...createConversationBridge(),
      getModelSettings: vi.fn().mockResolvedValue(view),
      saveModelSettings: vi.fn().mockResolvedValue(view),
      revealModelApiKey: vi.fn().mockResolvedValue({ apiKey: null }),
    };
    render(<FloatingBarApp bridge={bridge} />);
    fireEvent.click(screen.getByRole("button", { name: "打开设置" }));
    await screen.findByRole("heading", { name: "模型" });

    const modelSection = screen.getByRole("heading", { name: "模型" }).closest("section");
    if (modelSection === null) throw new Error("模型设置分组未渲染");
    const model = within(modelSection);

    // 模型分组只保留表单与保存按钮：没有「已保存」列表，也没有保存状态文字。
    // 「已配置 / 尚未配置」在 TTS / ASR 分组仍合法，所以断言必须限定在本分组内。
    expect(model.queryByText("已保存")).not.toBeInTheDocument();
    expect(model.queryByText("已配置")).not.toBeInTheDocument();
    expect(model.queryByText("尚未配置")).not.toBeInTheDocument();
    expect(model.queryByText("已清除本地配置")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() => expect(bridge.saveModelSettings).toHaveBeenCalled());
    expect(model.queryByText("已保存")).not.toBeInTheDocument();
  });

  it("keeps ambient and stealth settings independent", async () => {
    const bridge = {
      close: vi.fn(),
      fitContent: vi.fn(),
      getStealthSupport: vi.fn().mockResolvedValue(true),
      setAmbientFollow: vi.fn(),
      setStealth: vi.fn(),
    };
    render(<FloatingBarApp bridge={bridge} />);
    fireEvent.click(screen.getByRole("button", { name: "打开设置" }));

    const ambientToggle = screen.getByRole("checkbox", { name: "跟随背景色" });
    const stealthToggle = screen.getByRole("checkbox", { name: "会议隐身" });
    await waitFor(() => expect(stealthToggle).not.toBeDisabled());
    bridge.setAmbientFollow.mockClear();
    bridge.setStealth.mockClear();

    fireEvent.click(ambientToggle);
    expect(ambientToggle).toBeChecked();
    expect(stealthToggle).not.toBeChecked();
    expect(localStorage.getItem("answra-ambient-follow")).toBe("on");
    expect(localStorage.getItem("answra-stealth")).toBeNull();
    expect(bridge.setStealth).not.toHaveBeenCalledWith(true);
    await waitFor(() => expect(bridge.setAmbientFollow).toHaveBeenCalledWith(true));

    fireEvent.click(stealthToggle);
    expect(stealthToggle).toBeChecked();
    expect(ambientToggle).toBeChecked();
    expect(localStorage.getItem("answra-stealth")).toBe("on");
    expect(localStorage.getItem("answra-ambient-follow")).toBe("on");
    expect(bridge.setAmbientFollow).toHaveBeenCalledWith(true);
    await waitFor(() => expect(bridge.setStealth).toHaveBeenCalledWith(true));
  });

  it("adjusts global opacity from settings and persists the choice", () => {
    render(<FloatingBarApp />);
    fireEvent.click(screen.getByRole("button", { name: "打开设置" }));

    const slider = screen.getByRole("slider", { name: "前景透明度" });
    // 缺省不透明（1）：0.8 会把面板玻璃 alpha 压到发灰，可读性靠 blur 承担
    expect(slider).toHaveValue("1");

    fireEvent.change(slider, { target: { value: "0.6" } });
    expect(slider).toHaveValue("0.6");
    // fade 写在 :root（感知令牌在 :root 声明并求值），驱动全部令牌同步缩放
    expect(document.documentElement.style.getPropertyValue("--fade")).toBe("0.6");
    expect(localStorage.getItem("answra-opacity")).toBe("0.6");
  });

  it("toggles meeting stealth in settings, persists the choice, and notifies the bridge", async () => {
    const bridge = {
      close: vi.fn(),
      fitContent: vi.fn(),
      getStealthSupport: vi.fn().mockResolvedValue(true),
      setStealth: vi.fn(),
    };
    render(<FloatingBarApp bridge={bridge} />);
    fireEvent.click(screen.getByRole("button", { name: "打开设置" }));

    const toggle = screen.getByRole("checkbox", { name: /会议隐身/ });
    await waitFor(() => expect(toggle).not.toBeDisabled());
    expect(toggle).not.toBeChecked();
    expect(document.querySelector(".overlay-root")).not.toHaveAttribute("data-stealth");
    expect(document.documentElement).not.toHaveAttribute("data-stealth");

    fireEvent.click(toggle);
    expect(toggle).toBeChecked();
    expect(document.querySelector(".overlay-root")).toHaveAttribute("data-stealth", "true");
    expect(document.documentElement).toHaveAttribute("data-stealth", "true");
    expect(localStorage.getItem("answra-stealth")).toBe("on");
    await waitFor(() => expect(bridge.setStealth).toHaveBeenCalledWith(true));

    fireEvent.click(toggle);
    expect(toggle).not.toBeChecked();
    expect(document.querySelector(".overlay-root")).not.toHaveAttribute("data-stealth");
    expect(document.documentElement).not.toHaveAttribute("data-stealth");
    expect(localStorage.getItem("answra-stealth")).toBe("off");
    await waitFor(() => expect(bridge.setStealth).toHaveBeenCalledWith(false));
  });

  it("enables meeting stealth by default in packaged builds unless the user turned it off", async () => {
    const bridge = {
      close: vi.fn(),
      fitContent: vi.fn(),
      getStealthSupport: vi.fn().mockResolvedValue(true),
      isPackaged: true,
      setStealth: vi.fn(),
    };
    const { unmount } = render(<FloatingBarApp bridge={bridge} />);
    fireEvent.click(screen.getByRole("button", { name: "打开设置" }));

    const toggle = screen.getByRole("checkbox", { name: "会议隐身" });
    expect(toggle).toBeChecked();
    expect(document.documentElement).toHaveAttribute("data-stealth", "true");
    expect(localStorage.getItem("answra-stealth")).toBeNull();
    await waitFor(() => expect(bridge.setStealth).toHaveBeenCalledWith(true));

    unmount();
    localStorage.setItem("answra-stealth", "off");
    const secondBridge = { ...bridge, setStealth: vi.fn() };
    render(<FloatingBarApp bridge={secondBridge} />);
    fireEvent.click(screen.getByRole("button", { name: "打开设置" }));
    expect(screen.getByRole("checkbox", { name: "会议隐身" })).not.toBeChecked();
    expect(document.documentElement).not.toHaveAttribute("data-stealth");
    await waitFor(() => expect(secondBridge.setStealth).toHaveBeenCalledWith(false));
  });

  it("disables meeting stealth when the system does not support content protection", async () => {
    const bridge = {
      close: vi.fn(),
      fitContent: vi.fn(),
      getStealthSupport: vi.fn().mockResolvedValue(false),
      setStealth: vi.fn(),
    };
    render(<FloatingBarApp bridge={bridge} />);
    fireEvent.click(screen.getByRole("button", { name: "打开设置" }));

    const toggle = screen.getByRole("checkbox", { name: /会议隐身/ });
    await waitFor(() => expect(toggle).toBeDisabled());
    // 不支持时不向主进程发送隐身指令
    expect(bridge.setStealth).not.toHaveBeenCalled();
  });

  it("treats a failed stealth capability query as unsupported", async () => {
    const bridge = {
      close: vi.fn(),
      fitContent: vi.fn(),
      getStealthSupport: vi.fn().mockRejectedValue(new Error("IPC unavailable")),
      setStealth: vi.fn(),
    };
    render(<FloatingBarApp bridge={bridge} />);
    fireEvent.click(screen.getByRole("button", { name: "打开设置" }));

    await waitFor(() => expect(screen.getByRole("checkbox", { name: /会议隐身/ })).toBeDisabled());
    expect(bridge.setStealth).not.toHaveBeenCalledWith(true);
    expect(bridge.setStealth).not.toHaveBeenCalled();
  });

  it("allows disabling a persisted stealth state when support detection fails", async () => {
    localStorage.setItem("answra-stealth", "on");
    const bridge = {
      close: vi.fn(),
      fitContent: vi.fn(),
      getStealthSupport: vi.fn().mockRejectedValue(new Error("IPC unavailable")),
      setStealth: vi.fn(),
    };
    render(<FloatingBarApp bridge={bridge} />);
    fireEvent.click(screen.getByRole("button", { name: "打开设置" }));

    const toggle = screen.getByRole("checkbox", { name: "会议隐身" });
    await waitFor(() => expect(toggle).not.toBeDisabled());
    expect(toggle).toBeChecked();

    fireEvent.click(toggle);
    expect(toggle).not.toBeChecked();
    expect(localStorage.getItem("answra-stealth")).toBe("off");
    await waitFor(() => expect(bridge.setStealth).toHaveBeenCalledWith(false));
  });
});
