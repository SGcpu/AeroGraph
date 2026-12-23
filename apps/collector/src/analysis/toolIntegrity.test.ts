import { describe, expect, it } from "vitest";
import { analyzeToolIntegrity } from "./toolIntegrity";
import { analyzeTrace } from "./index";
import Database from "better-sqlite3";
import { runMigrations } from "../sqlite/migrate";
import { SqliteTraceStore } from "../sqliteStore";
import { extractProviderUsage } from "@aerograph/sdk";

describe("v0.5.4: Tool-call integrity & prompt-cache/reasoning telemetry", () => {
  it("flags orphaned tool calls and malformed JSON tool arguments", () => {
    const events: any[] = [
      {
        schemaVersion: "1.1.0",
        traceId: "t_integrity",
        spanId: "s_tc_ok",
        parentSpanId: null,
        occurredAt: "2026-12-23T10:00:00.000Z",
        kind: "tool_call",
        actor: { kind: "tool", id: "weather", name: "get_weather" },
        status: "ok",
        links: [],
        payload: { input: { tool_call_id: "call_1", arguments: '{"city":"NYC"}' } }
      },
      {
        schemaVersion: "1.1.0",
        traceId: "t_integrity",
        spanId: "s_tr_ok",
        parentSpanId: "s_tc_ok",
        occurredAt: "2026-12-23T10:00:01.000Z",
        kind: "tool_result",
        actor: { kind: "tool", id: "weather", name: "get_weather" },
        status: "ok",
        links: [],
        payload: { output: { tool_call_id: "call_1", temp: 72 } }
      },
      {
        schemaVersion: "1.1.0",
        traceId: "t_integrity",
        spanId: "s_tc_orphan",
        parentSpanId: null,
        occurredAt: "2026-12-23T10:00:02.000Z",
        kind: "tool_call",
        actor: { kind: "tool", id: "flight_search", name: "flight_search" },
        status: "ok",
        links: [],
        payload: { input: { tool_call_id: "call_2", arguments: "{bad json" } }
      }
    ];

    const report = analyzeToolIntegrity(events);
    expect(report.orphanedToolCalls).toEqual([
      { toolCallId: "call_2", toolName: "flight_search", spanId: "s_tc_orphan" }
    ]);
    expect(report.malformedToolArgs).toHaveLength(1);
    expect(report.malformedToolArgs[0].toolCallId).toBe("call_2");
    expect(report.malformedToolArgs[0].error).toContain("Malformed JSON tool arguments");

    const fullAnalysis = analyzeTrace(events);
    expect(fullAnalysis.toolIntegrity?.orphanedToolCalls).toHaveLength(1);
    expect(fullAnalysis.toolIntegrity?.malformedToolArgs).toHaveLength(1);
  });

  it("extracts cachedInputTokens and reasoningTokens from OpenAI, Anthropic, and Gemini payloads", () => {
    const openai = extractProviderUsage({
      usage: {
        prompt_tokens: 1000,
        completion_tokens: 200,
        total_tokens: 1200,
        prompt_tokens_details: { cached_tokens: 750 },
        completion_tokens_details: { reasoning_tokens: 120 }
      }
    });
    expect(openai?.cachedInputTokens).toBe(750);
    expect(openai?.reasoningTokens).toBe(120);

    const anthropic = extractProviderUsage({
      usage: {
        input_tokens: 800,
        output_tokens: 150,
        cache_read_input_tokens: 600,
        thinking_tokens: 90
      }
    });
    expect(anthropic?.cachedInputTokens).toBe(600);
    expect(anthropic?.reasoningTokens).toBe(90);

    const gemini = extractProviderUsage({
      usageMetadata: {
        promptTokenCount: 500,
        candidatesTokenCount: 100,
        totalTokenCount: 600,
        cachedContentTokenCount: 400,
        thoughtsTokenCount: 50
      }
    });
    expect(gemini?.cachedInputTokens).toBe(400);
    expect(gemini?.reasoningTokens).toBe(50);

    // Infer hidden reasoning tokens when OpenAI-compat omits completion_tokens_details
    const geminiCompat = extractProviderUsage({
      usage: {
        prompt_tokens: 177,
        completion_tokens: 7,
        total_tokens: 373
      }
    });
    expect(geminiCompat?.reasoningTokens).toBe(189);
  });

  it("aggregates promptCacheHitRate, totalReasoningTokens, and schemaDriftWarnings in SqliteTraceStore", () => {
    const db = new Database(":memory:");
    runMigrations(db);
    const store = new SqliteTraceStore(db);
    try {
      store.appendEvent({
        schemaVersion: "1.1.0",
        traceId: "t_cache_stats",
        spanId: "s_resp_1",
        parentSpanId: null,
        occurredAt: "2026-12-23T10:00:00.000Z",
        kind: "response",
        actor: { kind: "agent", id: "agent-1" },
        status: "ok",
        links: [],
        payload: {
          text: "done",
          model: { name: "o3-mini", provider: "openai" },
          usage: {
            inputTokens: 1000,
            outputTokens: 300,
            totalTokens: 1300,
            cachedInputTokens: 600,
            reasoningTokens: 180
          }
        }
      } as any);

      store.appendReplayAnnotation("t_cache_stats", "s_resp_1", {
        replaySource: "cache",
        requestKey: "req_abc",
        toolSchemaDrift: true,
        recordedToolsHash: "aaaa1111bbbb2222",
        currentToolsHash: "cccc3333dddd4444"
      });

      const stats = store.getTraceStats("t_cache_stats");
      expect(stats.promptCacheHitTokens).toBe(600);
      expect(stats.promptCacheHitRate).toBe(60);
      expect(stats.totalReasoningTokens).toBe(180);
      expect(stats.modelBreakdown[0].reasoningTokens).toBe(180);

      const analysis = store.analyzeTrace("t_cache_stats");
      expect(analysis.toolIntegrity?.schemaDriftWarnings).toHaveLength(1);
      expect(analysis.toolIntegrity?.schemaDriftWarnings?.[0].recordedHash).toBe("aaaa1111bbbb2222");
    } finally {
      db.close();
    }
  });
});
