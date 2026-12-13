import type { InterviewOnboardingState } from "@answra/shared";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { FloatingBarApp } from "../../src/app/FloatingBarApp";
import { createConversationBridge, resetFloatingBarTestState } from "../support/floatingBarHarness";

const projectA = {
  id: "project-a",
  name: "Answra 桌面助手",
  location: "https://github.com/answra/desktop",
  summary: "负责桌面端引导与面试面板。",
};

const projectB = {
  id: "project-b",
  name: "数据平台",
  location: "D:\\code\\data-platform",
  summary: "负责数据看板和权限模块。",
};

function onboardingState(
  overrides: Partial<InterviewOnboardingState> = {},
): InterviewOnboardingState {
  return {
    version: 2,
    status: "pending",
    step: "resume",
    resume: null,
    projects: [],
    selectedProjectIds: [],
    targetRole: "",
    rehearsalStartedAt: null,
    updatedAt: "2026-11-11T08:00:00.000Z",
    ...overrides,
  };
}

function createOnboardingBridge(initial: InterviewOnboardingState) {
  let current = initial;
  const bridge = createConversationBridge();
  return {
    ...bridge,
    getInterviewOnboardingState: vi.fn(async () => current),
    pickInterviewResume: vi.fn(async () => {
      current = onboardingState({
        step: "projects",
        resume: {
          id: "resume-1",
          fileName: "张三简历.md",
          sourcePath: "D:\\docs\\张三简历.md",
        },
        projects: [projectA, projectB],
        selectedProjectIds: [projectA.id, projectB.id],
      });
      return { cancelled: false, state: current };
    }),
    importInterviewResume: vi.fn(async () => current),
    updateInterviewOnboarding: vi.fn(async (patch) => {
      current = { ...current, ...patch };
      return current;
    }),
    addInterviewOnboardingProject: vi.fn(async () => current),
    completeInterviewOnboarding: vi.fn(async () => {
      current = { ...current, status: "completed" };
      return current;
    }),
    skipInterviewOnboarding: vi.fn(async () => {
      current = { ...current, status: "skipped" };
      return current;
    }),
    startInterviewRehearsal: vi.fn(async () => {
      current = { ...current, rehearsalStartedAt: "2026-11-11T08:30:00.000Z" };
      return current;
    }),
  };
}

function openInterview() {
  fireEvent.click(screen.getByRole("button", { name: "对话" }));
  fireEvent.click(screen.getByRole("menuitemradio", { name: "面试" }));
}

describe("interview onboarding panel", () => {
  beforeEach(resetFloatingBarTestState);

  it("does not open the guide until the user switches to interview mode", async () => {
    const bridge = createOnboardingBridge(onboardingState());
    render(<FloatingBarApp bridge={bridge} />);

    expect(screen.queryByRole("heading", { name: "先让面试分身认识你" })).not.toBeInTheDocument();
    expect(bridge.getInterviewOnboardingState).not.toHaveBeenCalled();

    openInterview();

    expect(await screen.findByRole("heading", { name: "先让面试分身认识你" })).toBeInTheDocument();
    expect(bridge.getInterviewOnboardingState).toHaveBeenCalledOnce();
  });

  it("opens the resume guide before the interview modes", async () => {
    const bridge = createOnboardingBridge(onboardingState());
    render(<FloatingBarApp bridge={bridge} />);
    openInterview();

    expect(await screen.findByRole("heading", { name: "先让面试分身认识你" })).toBeInTheDocument();
    expect(screen.queryByLabelText("输入消息")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "上传简历" }));

    await waitFor(() => expect(bridge.pickInterviewResume).toHaveBeenCalledOnce());
    expect(
      await screen.findByRole("heading", { name: "挑出你想重点讲的项目" }),
    ).toBeInTheDocument();
  });

  it("advances from the resume step without requiring a resume", async () => {
    const bridge = createOnboardingBridge(onboardingState());
    render(<FloatingBarApp bridge={bridge} />);
    openInterview();

    fireEvent.click(await screen.findByRole("button", { name: "下一步" }));

    await waitFor(() =>
      expect(bridge.updateInterviewOnboarding).toHaveBeenCalledWith({ step: "projects" }),
    );
    expect(
      await screen.findByRole("heading", { name: "挑出你想重点讲的项目" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "上一步" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "手动添加" })).toBeInTheDocument();
  });

  it("adds a manual project with location from the empty state", async () => {
    const bridge = createOnboardingBridge(
      onboardingState({
        step: "projects",
        resume: { id: "resume-1", fileName: "空简历.md", sourcePath: "D:\\docs\\空简历.md" },
        projects: [],
      }),
    );
    render(<FloatingBarApp bridge={bridge} />);
    openInterview();

    expect(
      await screen.findByRole("heading", { name: "挑出你想重点讲的项目" }),
    ).toBeInTheDocument();
    expect(screen.getByText("还没有项目")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "换份简历" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "下一步" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "手动添加" }));
    fireEvent.change(await screen.findByLabelText("项目名称"), {
      target: { value: "项目 A" },
    });
    fireEvent.change(screen.getByLabelText("位置（仓库地址或本地路径，可选）"), {
      target: { value: "D:\\code\\a" },
    });
    fireEvent.click(screen.getByRole("button", { name: "添加项目" }));

    await waitFor(() =>
      expect(bridge.addInterviewOnboardingProject).toHaveBeenCalledWith({
        name: "项目 A",
        location: "D:\\code\\a",
      }),
    );
  });

  it("selects projects, saves the target role, and completes onboarding", async () => {
    const bridge = createOnboardingBridge(
      onboardingState({
        step: "projects",
        resume: {
          id: "resume-1",
          fileName: "张三简历.md",
          sourcePath: "D:\\docs\\张三简历.md",
        },
        projects: [projectA, projectB],
        selectedProjectIds: [projectA.id, projectB.id],
      }),
    );
    render(<FloatingBarApp bridge={bridge} />);
    openInterview();

    const checkboxes = await screen.findAllByRole("checkbox");
    const secondProject = checkboxes[1];
    if (!secondProject) throw new Error("second project checkbox missing");
    fireEvent.click(secondProject);
    // 不持有点击前的节点引用：effect/重渲染可能替换节点，轮询时重新查询。
    await waitFor(() => expect(screen.getAllByRole("checkbox")[1]).not.toBeChecked());
    fireEvent.click(screen.getByRole("button", { name: "下一步" }));

    await waitFor(() =>
      expect(bridge.updateInterviewOnboarding).toHaveBeenCalledWith({
        step: "ready",
        selectedProjectIds: [projectA.id],
      }),
    );
    expect(await screen.findByRole("heading", { name: "开始制作面试分身" })).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("目标岗位（可选）"), {
      target: { value: "高级前端工程师" },
    });
    fireEvent.click(screen.getByRole("button", { name: "开始制作面试分身" }));

    await waitFor(() =>
      expect(bridge.updateInterviewOnboarding).toHaveBeenLastCalledWith({
        step: "ready",
        selectedProjectIds: [projectA.id],
        targetRole: "高级前端工程师",
      }),
    );
    expect(bridge.completeInterviewOnboarding).toHaveBeenCalledOnce();
    expect(await screen.findByRole("heading", { name: "制作面试分身" })).toBeInTheDocument();
    await waitFor(() => expect(bridge.openInterviewIntake).toHaveBeenCalledOnce());
    expect(bridge.openInterviewRehearsal).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "开始面试演练" }));
    await waitFor(() => expect(bridge.startInterviewRehearsal).toHaveBeenCalledOnce());
    // 进入演练只建空会话，不请求模型。
    await waitFor(() => expect(bridge.newInterviewConversation).toHaveBeenCalledOnce());
    const rehearsalId = bridge.newInterviewConversation.mock.calls[0]?.[0];
    expect(rehearsalId).toMatch(/^iv-rehearsal-/u);
    expect(await screen.findByRole("heading", { name: "面试演练" })).toBeInTheDocument();
    expect(bridge.beginInterviewRehearsal).not.toHaveBeenCalled();
    expect(
      screen.queryByText("我们先从自我介绍开始，请讲讲你最近负责的项目。"),
    ).not.toBeInTheDocument();

    // 对话区的按钮才是用户确认开始的动作。
    fireEvent.click(await screen.findByRole("button", { name: "开始面试演练" }));
    await waitFor(() => expect(bridge.beginInterviewRehearsal).toHaveBeenCalledWith(rehearsalId));
    expect(
      await screen.findByText("我们先从自我介绍开始，请讲讲你最近负责的项目。"),
    ).toBeInTheDocument();
  });

  it("shows a notice when the explicit rehearsal begin fails", async () => {
    const bridge = createOnboardingBridge(onboardingState({ status: "completed", step: "ready" }));
    bridge.beginInterviewRehearsal = vi.fn(async () => {
      throw new Error("开场失败");
    });
    render(<FloatingBarApp bridge={bridge} />);
    openInterview();

    // 从资料页进入演练：此时还不应触发开场，失败 mock 保持未调用。
    await waitFor(() => expect(screen.getByRole("button", { name: "开始面试演练" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "开始面试演练" }));
    expect(await screen.findByRole("heading", { name: "面试演练" })).toBeInTheDocument();
    expect(bridge.beginInterviewRehearsal).not.toHaveBeenCalled();

    // 对话区按钮才提交开场；失败不回退阶段，但必须让用户看到原因。
    fireEvent.click(await screen.findByRole("button", { name: "开始面试演练" }));
    expect(await screen.findByText("开场失败")).toBeInTheDocument();
    expect(await screen.findByRole("heading", { name: "面试演练" })).toBeInTheDocument();
  });

  it("navigates back with previous and forward with next", async () => {
    const bridge = createOnboardingBridge(
      onboardingState({
        step: "projects",
        resume: {
          id: "resume-1",
          fileName: "张三简历.md",
          sourcePath: "D:\\docs\\张三简历.md",
        },
        projects: [projectA, projectB],
        selectedProjectIds: [projectA.id, projectB.id],
      }),
    );
    render(<FloatingBarApp bridge={bridge} />);
    openInterview();

    expect(
      await screen.findByRole("heading", { name: "挑出你想重点讲的项目" }),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "上一步" }));
    await waitFor(() =>
      expect(bridge.updateInterviewOnboarding).toHaveBeenCalledWith({ step: "resume" }),
    );
    expect(await screen.findByRole("heading", { name: "先让面试分身认识你" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "下一步" }));
    await waitFor(() =>
      expect(bridge.updateInterviewOnboarding).toHaveBeenLastCalledWith({ step: "projects" }),
    );
    expect(
      await screen.findByRole("heading", { name: "挑出你想重点讲的项目" }),
    ).toBeInTheDocument();
  });

  it("skips one step at a time and enters rehearsal after the guide", async () => {
    const bridge = createOnboardingBridge(
      onboardingState({
        resume: {
          id: "resume-1",
          fileName: "张三简历.md",
          sourcePath: "D:\\docs\\张三简历.md",
        },
        projects: [projectA],
      }),
    );
    render(<FloatingBarApp bridge={bridge} />);
    openInterview();

    fireEvent.click(await screen.findByRole("button", { name: "跳过这一步" }));
    await waitFor(() =>
      expect(bridge.updateInterviewOnboarding).toHaveBeenCalledWith({ step: "projects" }),
    );
    expect(
      await screen.findByRole("heading", { name: "挑出你想重点讲的项目" }),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "跳过这一步" }));
    await waitFor(() =>
      expect(bridge.updateInterviewOnboarding).toHaveBeenLastCalledWith({
        step: "ready",
        selectedProjectIds: [],
      }),
    );
    expect(await screen.findByRole("heading", { name: "开始制作面试分身" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "跳过引导" }));
    await waitFor(() => expect(bridge.skipInterviewOnboarding).toHaveBeenCalledOnce());
    expect(await screen.findByRole("heading", { name: "制作面试分身" })).toBeInTheDocument();
  });

  it("does not offer skip-all or a local-only hint on the resume step", async () => {
    const bridge = createOnboardingBridge(onboardingState());
    render(<FloatingBarApp bridge={bridge} />);
    openInterview();

    expect(await screen.findByRole("heading", { name: "先让面试分身认识你" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "上传简历" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "下一步" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "跳过引导" })).not.toBeInTheDocument();
    expect(screen.queryByText("只保存在本机")).not.toBeInTheDocument();
  });

  it("restores the saved step when the panel is reopened", async () => {
    const bridge = createOnboardingBridge(
      onboardingState({
        step: "ready",
        resume: {
          id: "resume-1",
          fileName: "张三简历.md",
          sourcePath: "D:\\docs\\张三简历.md",
        },
        projects: [projectA],
        selectedProjectIds: [projectA.id],
      }),
    );
    render(<FloatingBarApp bridge={bridge} />);
    openInterview();

    expect(await screen.findByRole("heading", { name: "开始制作面试分身" })).toBeInTheDocument();
    expect(screen.getByText("候选人档案")).toBeInTheDocument();
    expect(screen.getByText("张三简历.md")).toBeInTheDocument();
    expect(screen.getByText("1 个")).toBeInTheDocument();
    expect(screen.getByText(projectA.name)).toBeInTheDocument();
  });

  it("opens preparation instead of rehearsal after the guide is completed", async () => {
    const bridge = createOnboardingBridge(
      onboardingState({
        status: "completed",
        step: "ready",
        resume: {
          id: "resume-1",
          fileName: "张三简历.md",
          sourcePath: "D:\\docs\\张三简历.md",
        },
        projects: [projectA],
        selectedProjectIds: [projectA.id],
      }),
    );
    render(<FloatingBarApp bridge={bridge} />);
    openInterview();

    expect(await screen.findByRole("heading", { name: "制作面试分身" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "开始面试演练" })).toBeInTheDocument();
    expect(screen.queryByText("先让面试分身认识你")).not.toBeInTheDocument();
    await waitFor(() => expect(bridge.openInterviewIntake).toHaveBeenCalledOnce());
    expect(bridge.openInterviewRehearsal).not.toHaveBeenCalled();
  });

  it("enters preparation after the guide is skipped", async () => {
    const bridge = createOnboardingBridge(
      onboardingState({
        status: "skipped",
        step: "ready",
        resume: {
          id: "resume-1",
          fileName: "张三简历.md",
          sourcePath: "D:\\docs\\张三简历.md",
        },
        projects: [projectA],
        selectedProjectIds: [projectA.id],
      }),
    );
    render(<FloatingBarApp bridge={bridge} />);
    openInterview();

    expect(await screen.findByRole("heading", { name: "制作面试分身" })).toBeInTheDocument();
    expect(screen.queryByText("资料已保存")).not.toBeInTheDocument();
    await waitFor(() => expect(bridge.openInterviewIntake).toHaveBeenCalledOnce());
    expect(bridge.openInterviewRehearsal).not.toHaveBeenCalled();
  });

  it("starts preparation even without saved material", async () => {
    const bridge = createOnboardingBridge(onboardingState({ status: "completed", step: "ready" }));
    render(<FloatingBarApp bridge={bridge} />);
    openInterview();

    expect(await screen.findByRole("heading", { name: "制作面试分身" })).toBeInTheDocument();
    await waitFor(() => expect(bridge.openInterviewIntake).toHaveBeenCalledOnce());
    expect(screen.queryByText("还没有面试资料")).not.toBeInTheDocument();
  });

  it("opens rehearsal directly once the user has started it", async () => {
    const bridge = createOnboardingBridge(
      onboardingState({
        status: "completed",
        step: "ready",
        rehearsalStartedAt: "2026-11-11T08:30:00.000Z",
      }),
    );
    render(<FloatingBarApp bridge={bridge} />);
    openInterview();

    expect(await screen.findByRole("heading", { name: "面试演练" })).toBeInTheDocument();
    await waitFor(() => expect(bridge.openInterviewRehearsal).toHaveBeenCalledOnce());
    expect(bridge.openInterviewIntake).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "继续完善资料" })).not.toBeInTheDocument();
  });
});
