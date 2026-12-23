import { describe, expect, it } from "vitest";
import { detectApiDialect, extractSpanRequestConfigFromStep } from "./requestConfig";

describe("replay: requestConfig (host-agnostic dialect detection)", () => {
  it("detects dialects strictly by headers, body shape, and URL path", () => {
    expect(detectApiDialect({ "anthropic-version": "2026-10-21" }, "/custom", { messages: [] })).toBe(
      "anthropic_messages"
    );
    expect(detectApiDialect({ "x-goog-api-key": "k" }, "/custom", {})).toBe("gemini_generate");
    expect(detectApiDialect({}, "/gw/llm", { contents: [] })).toBe("gemini_generate");
    expect(detectApiDialect({}, "/gw/llm", { input: "hi" })).toBe("openai_responses");
    expect(detectApiDialect({}, "/gw/llm", { messages: [{ role: "user", content: "hi" }] })).toBe(
      "openai_chat"
    );
    expect(detectApiDialect({}, "/api/weather", { city: "Goa" })).toBe("unknown");
  });

  it("extracts capabilities and baseline params including Anthropic >= 2026-10-21 guard", () => {
    const cfg = extractSpanRequestConfigFromStep({
      request: {
        url: "https://proxy.corp.local/v1/messages",
        headers: { "anthropic-version": "2026-10-21" },
        body: Buffer.from(
          JSON.stringify({
            model: "claude-sonnet-4",
            max_tokens: 4096,
            messages: [{ role: "user", content: "hi" }]
          })
        ).toString("base64")
      }
    });
    expect(cfg.available).toBe(true);
    expect(cfg.dialect).toBe("anthropic_messages");
    expect(cfg.model).toBe("claude-sonnet-4");
    expect(cfg.maxTokens).toBe(4096);
    expect(cfg.capabilities?.supportsTemperature).toBe(false);
    expect(cfg.capabilities?.supportsTopP).toBe(false);
    expect(cfg.capabilities?.supportsThinkingBudget).toBe(true);
  });

  it("extracts Gemini model from path and maxOutputTokens from generationConfig", () => {
    const cfg = extractSpanRequestConfigFromStep({
      request: {
        url: "https://gateway.local/v1beta/models/gemini-2.5-pro:generateContent",
        headers: { "x-goog-api-key": "x" },
        body: JSON.stringify({
          contents: [{ parts: [{ text: "hi" }] }],
          generationConfig: { temperature: 0.3, maxOutputTokens: 1024, thinkingConfig: { thinkingBudget: 256 } }
        })
      }
    });
    expect(cfg.dialect).toBe("gemini_generate");
    expect(cfg.model).toBe("gemini-2.5-pro");
    expect(cfg.maxTokensField).toBe("generationConfig.maxOutputTokens");
    expect(cfg.thinkingBudget).toBe(256);
    expect(cfg.capabilities?.supportsTemperature).toBe(true);
  });
});
