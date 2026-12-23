import { describe, expect, it, vi } from "vitest";
import React from "react";
import { renderToString } from "react-dom/server";
import type { TraceAnalysis, TraceEvent, TraceStats } from "@aerograph/contracts";
import { estimateTraceCosts, formatUsd, lookupModelRate } from "../pricing";
import {
  computeTimeBreakdown,
  extractSilentFailures,
  fmtDuration,
  fmtDurationCompact,
  isTruncatedFinishReason
} from "../utils";
import { WaterfallView } from "../WaterfallView";
import { TraceAnalyticsPanel } from "../TraceAnalyticsPanel";
import { ForkCompareModal } from "../ForkCompareModal";

describe("web: pricing & formatting utilities", () => {
  it("formats latency cleanly in ms and s", () => {
    expect(fmtDuration(245)).toBe("245 ms");
    expect(fmtDuration(10189.653)).toBe("10.19 s");
    expect(fmtDurationCompact(450)).toBe("450ms");
    expect(fmtDurationCompact(10300)).toBe("10.3s");
    expect(fmtDuration(null)).toBe("—");
  });

  it("resolves known provider pricing and returns null for unknown custom models", () => {
    expect(lookupModelRate("gpt-4o-mini")).not.toBeNull();
    expect(lookupModelRate("anthropic/claude-3-5-sonnet-20241022")).not.toBeNull();
    expect(lookupModelRate("gemini-2.5-flash")).not.toBeNull();
    expect(lookupModelRate("meta-llama/llama-3.3-70b-instruct:free")?.inputPer1M).toBe(0);
    expect(lookupModelRate("my-custom-vllm-finetune")).toBeNull();
    expect(formatUsd(null)).toBe("—");
    expect(formatUsd(0)).toBe("$0.00");
    expect(formatUsd(0.00124)).toBe("$0.0012");
  });

  it("estimates live spend vs saved by replay from events", () => {
    const events = [
      {
        schemaVersion: "1.1.0",
        traceId: "t1",
        spanId: "s1",
        parentSpanId: "p1",
        occurredAt: "2026-12-23T10:00:01.000Z",
        actor: { kind: "agent", id: "a1" },
        kind: "response",
        status: "ok",
        links: [],
        replaySource: "cache",
        payload: {
          text: "cached",
          model: { name: "gpt-4o" },
          usage: { inputTokens: 1000, outputTokens: 500, totalTokens: 1500 }
        }
      },
      {
        schemaVersion: "1.1.0",
        traceId: "t1",
        spanId: "s2",
        parentSpanId: "p2",
        occurredAt: "2026-12-23T10:00:02.000Z",
        actor: { kind: "agent", id: "a1" },
        kind: "response",
        status: "ok",
        links: [],
        replaySource: "live",
        payload: {
          text: "live",
          model: { name: "gpt-4o" },
          usage: { inputTokens: 1000, outputTokens: 500, totalTokens: 1500 }
        }
      }
    ] as TraceEvent[];

    const stats: TraceStats = {
      traceId: "t1",
      traceStartedAt: "2026-12-23T10:00:00.000Z",
      traceEndedAt: "2026-12-23T10:00:02.000Z",
      eventCount: 2,
      actorCount: 1,
      totalInputTokens: 2000,
      totalOutputTokens: 1000,
      totalTokens: 3000,
      executionMode: "fork",
      totalDurationMs: 2000,
      rootSpanDurationMs: null,
      modelBreakdown: []
    };

    const cost = estimateTraceCosts(stats, events);
    expect(cost.hasKnownPricing).toBe(true);
    expect(cost.liveSpendUsd).toBeGreaterThan(0);
    expect(cost.savedByReplayUsd).toBeCloseTo(cost.liveSpendUsd!, 8);
  });

  it("computes time breakdown across LLM, Tool, Retrieval, and Human Input Wait", () => {
    const events = [
      {
        schemaVersion: "1.1.0",
        traceId: "t1",
        spanId: "s0",
        parentSpanId: null,
        occurredAt: "2026-12-23T10:00:00.000Z",
        actor: { kind: "system", id: "sys" },
        kind: "note",
        status: "ok",
        links: [],
        payload: {}
      },
      {
        schemaVersion: "1.1.0",
        traceId: "t1",
        spanId: "s_hi",
        parentSpanId: "s0",
        occurredAt: "2026-12-23T10:00:03.000Z",
        actor: { kind: "system", id: "sys" },
        kind: "human_input",
        status: "ok",
        links: [],
        payload: { channel: "stdin", turn: 0, prompt: "Hi", text: "Goa" }
      },
      {
        schemaVersion: "1.1.0",
        traceId: "t1",
        spanId: "s_resp",
        parentSpanId: "s0",
        occurredAt: "2026-12-23T10:00:05.000Z",
        durationMs: 2000,
        actor: { kind: "agent", id: "a1" },
        kind: "response",
        status: "ok",
        links: [],
        payload: { text: "ok" }
      },
      {
        schemaVersion: "1.1.0",
        traceId: "t1",
        spanId: "s_tc",
        parentSpanId: "s0",
        occurredAt: "2026-12-23T10:00:05.000Z",
        actor: { kind: "tool", id: "tool1" },
        kind: "tool_call",
        status: "ok",
        links: [],
        payload: { input: {} }
      },
      {
        schemaVersion: "1.1.0",
        traceId: "t1",
        spanId: "s_tr",
        parentSpanId: "s_tc",
        occurredAt: "2026-12-23T10:00:06.500Z",
        actor: { kind: "tool", id: "tool1" },
        kind: "tool_result",
        status: "ok",
        links: [],
        payload: { output: {} }
      },
      {
        schemaVersion: "1.1.0",
        traceId: "t1",
        spanId: "s_ret",
        parentSpanId: "s0",
        occurredAt: "2026-12-23T10:00:07.000Z",
        durationMs: 500,
        actor: { kind: "tool", id: "ret1" },
        kind: "retriever",
        status: "ok",
        links: [],
        payload: { query: "q", documents: [] }
      }
    ] as TraceEvent[];

    const bd = computeTimeBreakdown(events);
    expect(bd.humanWaitMs).toBe(3000);
    expect(bd.llmMs).toBe(2000);
    expect(bd.toolMs).toBe(1500);
    expect(bd.retrievalMs).toBe(500);
    expect(bd.totalMs).toBe(7000);
  });

  it("extracts silent failure callouts for max_tokens, empty retrieval, orphan tool calls, and loops", () => {
    expect(isTruncatedFinishReason("max_tokens")).toBe(true);
    expect(isTruncatedFinishReason("length")).toBe(true);
    expect(isTruncatedFinishReason("stop")).toBe(false);

    const events = [
      {
        schemaVersion: "1.1.0",
        traceId: "t1",
        spanId: "s_resp",
        parentSpanId: null,
        occurredAt: "2026-12-23T10:00:01.000Z",
        actor: { kind: "agent", id: "a1" },
        kind: "response",
        status: "ok",
        title: "Summary LLM",
        links: [],
        payload: { text: "cut off...", finishReason: "max_tokens" }
      },
      {
        schemaVersion: "1.1.0",
        traceId: "t1",
        spanId: "s_ret",
        parentSpanId: null,
        occurredAt: "2026-12-23T10:00:02.000Z",
        actor: { kind: "tool", id: "r1" },
        kind: "retriever",
        status: "ok",
        title: "Vector Search",
        links: [],
        payload: { query: "missing docs", documents: [] }
      }
    ] as TraceEvent[];

    const analysis: TraceAnalysis = {
      loops: [{ kind: "repeated_sequence", severity: "high", reason: "3 repeats", spanIds: ["s_loop"] }],
      failures: [],
      stats: { eventCount: 2, actorCount: 2 },
      toolIntegrity: {
        orphanedToolCalls: [{ toolCallId: "call_1", toolName: "fetch_price", spanId: "s_tc" }],
        malformedToolArgs: []
      }
    };

    const callouts = extractSilentFailures(events, analysis);
    expect(callouts.map((c) => c.kind)).toEqual([
      "truncated_output",
      "empty_retrieval",
      "orphaned_tool_call",
      "loop"
    ]);
  });

  it("renders WaterfallView and TraceAnalyticsPanel cleanly", () => {
    const events = [
      {
        schemaVersion: "1.1.0",
        traceId: "t1",
        spanId: "s1",
        parentSpanId: null,
        occurredAt: "2026-12-23T10:00:00.000Z",
        actor: { kind: "agent", id: "a1" },
        kind: "prompt",
        status: "ok",
        title: "Ask",
        links: [],
        payload: { text: "hi" }
      },
      {
        schemaVersion: "1.1.0",
        traceId: "t1",
        spanId: "s2",
        parentSpanId: "s1",
        occurredAt: "2026-12-23T10:00:02.500Z",
        durationMs: 2500,
        actor: { kind: "agent", id: "a1" },
        kind: "response",
        status: "ok",
        title: "Answer",
        replaySource: "cache",
        links: [],
        payload: {
          text: "hello",
          model: { name: "gpt-4o-mini" },
          usage: { inputTokens: 100, outputTokens: 50, totalTokens: 150 },
          finishReason: "max_tokens"
        }
      }
    ] as TraceEvent[];

    const wfHtml = renderToString(
      <WaterfallView events={events} selectedSpanId="s2" onSelectSpan={vi.fn()} />
    );
    expect(wfHtml).toContain("Execution Waterfall");
    expect(wfHtml).toContain("CACHE");
    expect(wfHtml).toContain("2.5s");

    const stats: TraceStats = {
      traceId: "t1",
      traceStartedAt: "2026-12-23T10:00:00.000Z",
      traceEndedAt: "2026-12-23T10:00:02.500Z",
      eventCount: 2,
      actorCount: 1,
      totalInputTokens: 100,
      totalOutputTokens: 50,
      totalTokens: 150,
      executionMode: "replay",
      liveInputTokens: 0,
      liveOutputTokens: 0,
      liveTotalTokens: 0,
      cachedInputTokens: 100,
      cachedOutputTokens: 50,
      cachedTotalTokens: 150,
      savingsPercentage: 100,
      totalDurationMs: 2500,
      rootSpanDurationMs: null,
      modelBreakdown: [{ modelName: "gpt-4o-mini", spanCount: 1, inputTokens: 100, outputTokens: 50, totalTokens: 150, cachedTokens: 150, liveTokens: 0 }]
    };

    const panelHtml = renderToString(
      <TraceAnalyticsPanel stats={stats} events={events} />
    );
    expect(panelHtml).toContain("Token Distribution");
    expect(panelHtml).toContain("Time-Spent Breakdown");
    expect(panelHtml).toContain("Est. Live Spend");
    expect(panelHtml).toContain("Saved by Replay");
    expect(panelHtml).toContain("Truncated Output");

    const cmpHtml = renderToString(
      <ForkCompareModal
        parentTraceId="t_parent"
        childTraceId="t_child"
        parentEvents={[
          {
            schemaVersion: "1.1.0",
            traceId: "t_parent",
            spanId: "p1",
            parentSpanId: null,
            occurredAt: "2026-12-23T10:00:00.000Z",
            actor: { kind: "agent", id: "a1" },
            kind: "prompt",
            title: "RAG 1",
            status: "ok",
            links: [],
            payload: { text: "hello" }
          },
          {
            schemaVersion: "1.1.0",
            traceId: "t_parent",
            spanId: "p2",
            parentSpanId: null,
            occurredAt: "2026-12-23T10:00:01.000Z",
            actor: { kind: "agent", id: "a1" },
            kind: "prompt",
            title: "Synthesize",
            status: "ok",
            links: [],
            payload: { text: "syn" }
          }
        ] as TraceEvent[]}
        childEvents={[
          {
            schemaVersion: "1.1.0",
            traceId: "t_child",
            spanId: "c1",
            parentSpanId: null,
            occurredAt: "2026-12-23T10:01:00.000Z",
            actor: { kind: "agent", id: "a1" },
            kind: "prompt",
            title: "RAG 1",
            replaySource: "live",
            status: "ok",
            links: [],
            payload: { text: "edited" }
          }
        ] as TraceEvent[]}
        diffResult={{
          a: {
            traceId: "t_parent",
            createdAt: "2026-12-23T10:00:00.000Z",
            updatedAt: "2026-12-23T10:00:01.000Z",
            eventCount: 2,
            rootSpanId: "p1"
          },
          b: {
            traceId: "t_child",
            createdAt: "2026-12-23T10:01:00.000Z",
            updatedAt: "2026-12-23T10:01:00.000Z",
            eventCount: 1,
            rootSpanId: "c1"
          },
          divergence: { forkPointSpanId: "p1", aIndex: 0, bIndex: 0, reason: "modified" },
          changed: [{ index: 0, aSpanId: "p1", bSpanId: "c1", reason: "modified" }]
        }}
        onFocusSpan={vi.fn()}
        onClose={vi.fn()}
      />
    );
    expect(cmpHtml).toContain("NOT EXECUTED");
    expect(cmpHtml).toContain("Did not execute in forked trace");
    expect(cmpHtml).toContain("overflow-y:auto");
  });
});
