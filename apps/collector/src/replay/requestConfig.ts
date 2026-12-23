import fs from "fs";
import path from "path";
import {
  spanRequestConfigSchema,
  type ApiDialect,
  type SpanRequestConfig
} from "@aerograph/contracts";

function getHeaderCI(headers: Record<string, any> | undefined, name: string): string {
  if (!headers || typeof headers !== "object") return "";
  const lower = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === lower) {
      if (Array.isArray(v)) return String(v[0] ?? "").trim();
      if (v != null) return String(v).trim();
    }
  }
  return "";
}

function decodeBodyJson(rawBody: any): Record<string, any> | null {
  if (!rawBody) return null;
  if (typeof rawBody === "object" && !Buffer.isBuffer(rawBody)) {
    return rawBody as Record<string, any>;
  }
  if (typeof rawBody === "string") {
    const trimmed = rawBody.trim();
    if (!trimmed) return null;
    try {
      return JSON.parse(trimmed);
    } catch {
      try {
        const decoded = Buffer.from(trimmed, "base64").toString("utf-8").trim();
        if (decoded.startsWith("{")) return JSON.parse(decoded);
      } catch {
        // ignore
      }
    }
  }
  return null;
}

/**
 * Host-agnostic LLM wire dialect detector mirroring Go `rewriter.DetectDialect`.
 * Priority: headers -> JSON body shape -> URL path tie-breaker.
 */
export function detectApiDialect(
  headers: Record<string, any> | undefined,
  urlPath: string,
  body: Record<string, any> | null
): ApiDialect {
  const lowerPath = (urlPath || "").toLowerCase();

  // 1. Headers
  if (getHeaderCI(headers, "anthropic-version")) {
    return "anthropic_messages";
  }
  if (getHeaderCI(headers, "x-goog-api-key")) {
    return "gemini_generate";
  }

  // 2. JSON body shape
  if (body) {
    if (Array.isArray(body.contents) || body.generationConfig != null || body.systemInstruction != null) {
      return "gemini_generate";
    }
    const hasInput = body.input !== undefined;
    const hasMessages = body.messages !== undefined;
    if ((hasInput && !hasMessages) || lowerPath.endsWith("/responses")) {
      return "openai_responses";
    }
    if (Array.isArray(body.messages)) {
      return "openai_chat";
    }
  }

  // 3. URL path tie-breaker
  if (lowerPath.includes(":generatecontent") || lowerPath.includes(":streamgeneratecontent")) {
    return "gemini_generate";
  }
  if (lowerPath.endsWith("/messages") || lowerPath.includes("/messages?")) {
    return "anthropic_messages";
  }
  if (lowerPath.endsWith("/responses") || lowerPath.includes("/responses?")) {
    return "openai_responses";
  }
  if (lowerPath.endsWith("/chat/completions") || lowerPath.includes("/chat/completions?")) {
    return "openai_chat";
  }

  return "unknown";
}

function extractGeminiModelFromPath(urlPath: string): string | null {
  const m = urlPath.match(/\/models\/([^/:]+):(?:streamG|g)enerateContent/i);
  return m ? m[1] : null;
}

export function extractSpanRequestConfigFromStep(step: any): SpanRequestConfig {
  const req = step?.request;
  if (!req) return { available: false };

  const headers = (req.headers ?? {}) as Record<string, any>;
  const urlStr = String(req.url ?? "");
  let urlPath = urlStr;
  try {
    urlPath = new URL(urlStr).pathname;
  } catch {
    // keep raw string
  }

  const body = decodeBodyJson(req.body);
  const dialect = detectApiDialect(headers, urlPath, body);
  if (dialect === "unknown") {
    return { available: false, dialect: "unknown", requestUrl: urlStr || null };
  }

  const anthropicVersion = getHeaderCI(headers, "anthropic-version") || null;
  const thinkingEnabled =
    body?.thinking && typeof body.thinking === "object" && String(body.thinking.type).toLowerCase() === "enabled";
  const strictAnthropicSampling =
    dialect === "anthropic_messages" &&
    ((anthropicVersion != null && anthropicVersion >= "2026-10-21") || Boolean(thinkingEnabled));

  let model: string | null = null;
  let temperature: number | null = null;
  let topP: number | null = null;
  let maxTokens: number | null = null;
  let maxTokensField: string | null = null;
  let reasoningEffort: any = null;
  let thinkingBudget: number | null = null;
  let verbosity: any = null;
  let stopSequences: string[] | null = null;

  if (dialect === "openai_chat") {
    model = typeof body?.model === "string" ? body.model : null;
    temperature = typeof body?.temperature === "number" ? body.temperature : null;
    topP = typeof body?.top_p === "number" ? body.top_p : null;
    if (typeof body?.max_completion_tokens === "number") {
      maxTokens = body.max_completion_tokens;
      maxTokensField = "max_completion_tokens";
    } else if (typeof body?.max_output_tokens === "number") {
      maxTokens = body.max_output_tokens;
      maxTokensField = "max_output_tokens";
    } else if (typeof body?.max_tokens === "number") {
      maxTokens = body.max_tokens;
      maxTokensField = "max_tokens";
    }
    reasoningEffort = typeof body?.reasoning_effort === "string" ? body.reasoning_effort : null;
    verbosity = typeof body?.verbosity === "string" ? body.verbosity : null;
    stopSequences = Array.isArray(body?.stop) ? body.stop : typeof body?.stop === "string" ? [body.stop] : null;
  } else if (dialect === "openai_responses") {
    model = typeof body?.model === "string" ? body.model : null;
    temperature = typeof body?.temperature === "number" ? body.temperature : null;
    topP = typeof body?.top_p === "number" ? body.top_p : null;
    if (typeof body?.max_output_tokens === "number") {
      maxTokens = body.max_output_tokens;
      maxTokensField = "max_output_tokens";
    }
    reasoningEffort = typeof body?.reasoning?.effort === "string" ? body.reasoning.effort : null;
    verbosity = typeof body?.text?.verbosity === "string" ? body.text.verbosity : null;
  } else if (dialect === "anthropic_messages") {
    model = typeof body?.model === "string" ? body.model : null;
    temperature = typeof body?.temperature === "number" ? body.temperature : null;
    topP = typeof body?.top_p === "number" ? body.top_p : null;
    if (typeof body?.max_tokens === "number") {
      maxTokens = body.max_tokens;
      maxTokensField = "max_tokens";
    }
    thinkingBudget = typeof body?.thinking?.budget_tokens === "number" ? body.thinking.budget_tokens : null;
    reasoningEffort = typeof body?.output_config?.effort === "string" ? body.output_config.effort : null;
    stopSequences = Array.isArray(body?.stop_sequences) ? body.stop_sequences : null;
  } else if (dialect === "gemini_generate") {
    model = extractGeminiModelFromPath(urlPath);
    const gc = body?.generationConfig ?? {};
    temperature = typeof gc.temperature === "number" ? gc.temperature : null;
    topP = typeof gc.topP === "number" ? gc.topP : null;
    if (typeof gc.maxOutputTokens === "number") {
      maxTokens = gc.maxOutputTokens;
      maxTokensField = "generationConfig.maxOutputTokens";
    }
    stopSequences = Array.isArray(gc.stopSequences) ? gc.stopSequences : null;
    thinkingBudget =
      typeof gc.thinkingConfig?.thinkingBudget === "number" ? gc.thinkingConfig.thinkingBudget : null;
  }

  const lowerPath = urlPath.toLowerCase();
  const isOpenAICompatVerbosityUnsupported =
    dialect === "openai_chat" && body?.verbosity === undefined && lowerPath.includes("/openai/");
  const capabilities = {
    supportsTemperature: !strictAnthropicSampling,
    supportsTopP: !strictAnthropicSampling,
    supportsReasoningEffort:
      dialect === "openai_chat" || dialect === "openai_responses" || dialect === "anthropic_messages",
    supportsThinkingBudget: dialect === "anthropic_messages" || dialect === "gemini_generate",
    supportsVerbosity:
      (dialect === "openai_chat" && !isOpenAICompatVerbosityUnsupported) || dialect === "openai_responses",
    ...(strictAnthropicSampling
      ? {
          disabledReason: thinkingEnabled
            ? "Disabled when extended thinking is enabled (Anthropic API rejects sampling params)"
            : `Disabled for anthropic-version ${anthropicVersion} (>= 2026-10-21)`
        }
      : isOpenAICompatVerbosityUnsupported
        ? {
            disabledReason: "verbosity is not supported on this OpenAI-compatible endpoint"
          }
        : {})
  };

  return spanRequestConfigSchema.parse({
    available: true,
    dialect,
    model,
    temperature,
    topP,
    maxTokens,
    maxTokensField,
    reasoningEffort,
    thinkingBudget,
    verbosity,
    stopSequences,
    anthropicVersion,
    requestUrl: urlStr || null,
    capabilities
  });
}

export function loadSpanRequestConfig(
  projectRoot: string,
  candidateCassetteIds: string[],
  spanId: string,
  requestKey?: string | null
): SpanRequestConfig {
  const dirs = [
    path.join(projectRoot, ".aerograph", "cassettes"),
    path.join(projectRoot, ".agent-replay", "runs")
  ];

  for (const cid of candidateCassetteIds) {
    if (!cid || cid.includes("..") || cid.includes("/") || cid.includes("\\")) continue;
    for (const dir of dirs) {
      const p = path.join(dir, `${cid}.json`);
      if (!fs.existsSync(p)) continue;
      try {
        const parsed = JSON.parse(fs.readFileSync(p, "utf-8"));
        const steps: any[] = Array.isArray(parsed?.steps) ? parsed.steps : [];
        const matched = steps.find((s) => {
          const sid = s?.response?.correlatedSpanId || s?.correlatedSpanId || s?.correlated_span_id;
          if (sid && sid === spanId) return true;
          if (requestKey && s?.response?.requestKey === requestKey) return true;
          return false;
        });
        if (matched) {
          return extractSpanRequestConfigFromStep(matched);
        }
      } catch {
        // ignore unreadable cassette
      }
    }
  }

  return { available: false };
}
