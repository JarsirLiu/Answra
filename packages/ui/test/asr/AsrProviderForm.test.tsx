import { ASR_PROVIDER_CATALOG, type AsrProviderConfig } from "@answra/shared";
import { fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { type AsrProviderFormState, blankProviderForm } from "../../src/asr/providerDraft";
import { AsrProviderForm as AsrProviderFormView } from "../../src/components/panels/AsrProviderForm";

function preset(id: string) {
  const found = ASR_PROVIDER_CATALOG.find((item) => item.id === id);
  if (found === undefined) throw new Error(`目录缺少 ${id}`);
  return found;
}

function provider(overrides: Partial<AsrProviderConfig> = {}): AsrProviderConfig {
  return {
    id: "mimo",
    label: "MiMo ASR",
    protocol: "mimo-chat-audio",
    baseUrl: "https://api.xiaomimimo.com/v1",
    model: "mimo-v2.5-asr",
    hasApiKey: false,
    capabilities: {
      streaming: false,
      languages: ["auto", "zh", "en"],
      maxBytes: 10 * 1024 * 1024,
      supportsLanguageHint: true,
    },
    ...overrides,
  };
}

interface HarnessProps {
  initial: AsrProviderFormState;
  saved?: AsrProviderConfig | null;
  onOpenApiKey?: (url: string) => void;
}

function Harness({ initial, saved = null, onOpenApiKey }: HarnessProps) {
  const [form, setForm] = useState(initial);
  return (
    <AsrProviderFormView
      busy={false}
      form={form}
      notice=""
      onChange={setForm}
      onClear={vi.fn()}
      onOpenApiKey={onOpenApiKey}
      onRevealKey={vi.fn()}
      onSave={vi.fn()}
      provider={saved}
      revealed={false}
    />
  );
}

describe("AsrProviderForm", () => {
  it("links to the vendor API key page only for a known vendor", () => {
    const onOpenApiKey = vi.fn();
    render(<Harness initial={blankProviderForm()} onOpenApiKey={onOpenApiKey} />);

    expect(document.querySelector('[data-vendor-icon="mimo"]')).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "获取 API Key" }));
    expect(onOpenApiKey).toHaveBeenCalledWith(preset("mimo").apiKeyUrl);

    fireEvent.click(screen.getByRole("button", { name: "ASR 供应商" }));
    expect(document.querySelectorAll('[data-vendor-icon="openai"]').length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole("option", { name: "自定义" }));
    expect(screen.queryByRole("button", { name: "获取 API Key" })).toBeNull();
    expect(document.querySelector('[data-vendor-icon="custom"]')).not.toBeNull();
  });

  it("hides the link when the host cannot open external links", () => {
    render(<Harness initial={blankProviderForm()} />);
    expect(screen.queryByRole("button", { name: "获取 API Key" })).toBeNull();
  });

  it("shows the saved key state for the configured provider", () => {
    render(<Harness initial={blankProviderForm()} saved={provider({ hasApiKey: true })} />);
    expect(screen.getByText(/API Key（已保存）/)).toBeInTheDocument();
    expect(screen.getByLabelText(/API Key/)).toHaveAttribute("placeholder", "留空沿用已保存的 Key");
  });
});
