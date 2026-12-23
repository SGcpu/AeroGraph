import { nanoid } from "nanoid";

export interface DemoTraceResult {
  projectId: string;
  parentTraceId: string;
  eventCount: number;
}

/**
 * Emits a realistic multi-agent RAG + tool-call demo trace (with parallel fan-out,
 * KV prompt-cache hits, reasoning tokens, and replay savings metadata) so developers
 * can explore Trace Graph, Waterfall, Analytics, Topology, and Lineage on first run.
 */
export async function emitDemoTrace(collectorUrl = "http://127.0.0.1:4317"): Promise<DemoTraceResult> {
  const baseUrl = collectorUrl.replace(/\/+$/, "");
  const suffix = nanoid(6);
  const projectId = "demo-rag-agent";
  const environment = "development";
  const traceId = `t_demo_${suffix}`;
  const t0 = Date.now() - 8000;
  const iso = (offsetMs: number) => new Date(t0 + offsetMs).toISOString();

  const rootSpan = `s_root_${suffix}`;
  const retSpan = `s_ret_${suffix}`;
  const rag1Prompt = `s_rag1_p_${suffix}`;
  const rag1Resp = `s_rag1_r_${suffix}`;
  const rag2Prompt = `s_rag2_p_${suffix}`;
  const rag2Resp = `s_rag2_r_${suffix}`;
  const toolCall = `s_tc_${suffix}`;
  const toolRes = `s_tr_${suffix}`;
  const synthPrompt = `s_syn_p_${suffix}`;
  const synthResp = `s_syn_r_${suffix}`;

  const events = [
    {
      schemaVersion: "1.1.0",
      traceId,
      spanId: rootSpan,
      parentSpanId: null,
      occurredAt: iso(0),
      kind: "note",
      actor: { kind: "system", id: "orchestrator", name: "RAG Workflow" },
      status: "ok",
      title: "Workflow Start: Deterministic Replay Research",
      durationMs: 4250,
      projectId,
      environment,
      runSeq: 1,
      payload: {
        summary: "Demo trace emitted by `aerograph demo` showing parallel fan-out, tool call, prompt KV cache hits, and reasoning tokens."
      }
    },
    {
      schemaVersion: "1.1.0",
      traceId,
      spanId: retSpan,
      parentSpanId: rootSpan,
      occurredAt: iso(120),
      kind: "retriever",
      actor: { kind: "tool", id: "chroma-kb", name: "Vector Store" },
      status: "ok",
      title: "Retrieve: deterministic replay docs",
      durationMs: 310,
      projectId,
      environment,
      replaySource: "cache",
      replayLatencyMs: 2.1,
      decision: "cache_hit",
      effectiveClass: "replay_safe",
      runSeq: 2,
      payload: {
        query: "deterministic replay cassette pruning sticky live latch",
        documents: [
          {
            pageContent: "Causal prefix pruning ensures fork cassettes only retain pre-fork steps.",
            metadata: { source: "docs/replay/architecture.md" },
            score: 0.94
          },
          {
            pageContent: "The sticky live latch prevents post-fork steps from matching stale parent cache entries.",
            metadata: { source: "docs/replay/architecture.md" },
            score: 0.91
          }
        ]
      }
    },
    {
      schemaVersion: "1.1.0",
      traceId,
      spanId: rag1Prompt,
      parentSpanId: rootSpan,
      occurredAt: iso(450),
      kind: "prompt",
      actor: { kind: "agent", id: "researcher-sys", name: "Systems Researcher" },
      status: "ok",
      title: "RAG Branch A: Systems Design",
      branchId: "fanout:0",
      localSeq: 1,
      runSeq: 3,
      projectId,
      environment,
      payload: {
        text: "Summarize why sticky live latches prevent cache collisions after a fork.",
        model: { name: "gemini-2.5-flash", provider: "google" }
      }
    },
    {
      schemaVersion: "1.1.0",
      traceId,
      spanId: rag2Prompt,
      parentSpanId: rootSpan,
      occurredAt: iso(460),
      kind: "prompt",
      actor: { kind: "agent", id: "researcher-ci", name: "CI/CD Researcher" },
      status: "ok",
      title: "RAG Branch B: CI Determinism",
      branchId: "fanout:1",
      localSeq: 1,
      runSeq: 4,
      projectId,
      environment,
      payload: {
        text: "Explain how monotonic runSeq eliminates sub-millisecond input() ordering ties.",
        model: { name: "gemini-2.5-flash", provider: "google" }
      }
    },
    {
      schemaVersion: "1.1.0",
      traceId,
      spanId: rag1Resp,
      parentSpanId: rag1Prompt,
      occurredAt: iso(1120),
      kind: "response",
      actor: { kind: "agent", id: "researcher-sys", name: "Systems Researcher" },
      status: "ok",
      title: "Branch A Response (cached)",
      branchId: "fanout:0",
      localSeq: 2,
      runSeq: 5,
      durationMs: 670,
      projectId,
      environment,
      replaySource: "cache",
      tokensSaved: 312,
      replayLatencyMs: 3.4,
      decision: "cache_hit",
      effectiveClass: "replay_safe",
      payload: {
        text: "Once a fork triggers live execution, the sticky latch forces subsequent requests on that branch to execute live even if their request body matches an old parent step.",
        model: { name: "gemini-2.5-flash", provider: "google" },
        usage: {
          inputTokens: 210,
          outputTokens: 102,
          totalTokens: 312,
          cachedInputTokens: 128,
          reasoningTokens: 36
        },
        finishReason: "stop"
      }
    },
    {
      schemaVersion: "1.1.0",
      traceId,
      spanId: rag2Resp,
      parentSpanId: rag2Prompt,
      occurredAt: iso(1280),
      kind: "response",
      actor: { kind: "agent", id: "researcher-ci", name: "CI/CD Researcher" },
      status: "ok",
      title: "Branch B Response (cached)",
      branchId: "fanout:1",
      localSeq: 2,
      runSeq: 6,
      durationMs: 820,
      projectId,
      environment,
      replaySource: "cache",
      tokensSaved: 288,
      replayLatencyMs: 2.8,
      decision: "cache_hit",
      effectiveClass: "replay_safe",
      payload: {
        text: "Attaching a per-run monotonic integer runSeq removes reliance on wall-clock timestamps when separating pre-fork from post-fork human_input turns.",
        model: { name: "gemini-2.5-flash", provider: "google" },
        usage: {
          inputTokens: 194,
          outputTokens: 94,
          totalTokens: 288,
          cachedInputTokens: 96,
          reasoningTokens: 28
        },
        finishReason: "stop"
      }
    },
    {
      schemaVersion: "1.1.0",
      traceId,
      spanId: toolCall,
      parentSpanId: rootSpan,
      occurredAt: iso(1350),
      kind: "tool_call",
      actor: { kind: "tool", id: "verify-metrics", name: "Benchmark Calculator" },
      status: "ok",
      title: "Tool Call: calculate_savings",
      durationMs: 90,
      runSeq: 7,
      projectId,
      environment,
      payload: {
        input: { cachedTokens: 600, liveTokens: 480, baselineLatencyMs: 6200 }
      }
    },
    {
      schemaVersion: "1.1.0",
      traceId,
      spanId: toolRes,
      parentSpanId: toolCall,
      occurredAt: iso(1440),
      kind: "tool_result",
      actor: { kind: "tool", id: "verify-metrics", name: "Benchmark Calculator" },
      status: "ok",
      title: "Tool Result: 55.6% saved",
      durationMs: 12,
      runSeq: 8,
      projectId,
      environment,
      payload: {
        output: { percentSaved: 55.6, estimatedSpeedup: "2.1x" }
      }
    },
    {
      schemaVersion: "1.1.0",
      traceId,
      spanId: synthPrompt,
      parentSpanId: rootSpan,
      occurredAt: iso(1500),
      kind: "prompt",
      actor: { kind: "agent", id: "synthesizer", name: "Executive Synthesizer" },
      status: "ok",
      title: "Synthesize Executive Summary",
      runSeq: 9,
      projectId,
      environment,
      payload: {
        text: "Combine findings from Branch A, Branch B, and Benchmark Calculator into a 2-bullet summary.",
        model: { name: "gemini-2.5-flash", provider: "google" }
      }
    },
    {
      schemaVersion: "1.1.0",
      traceId,
      spanId: synthResp,
      parentSpanId: synthPrompt,
      occurredAt: iso(4250),
      kind: "response",
      actor: { kind: "agent", id: "synthesizer", name: "Executive Synthesizer" },
      status: "ok",
      title: "Executive Summary (live)",
      durationMs: 2750,
      runSeq: 10,
      projectId,
      environment,
      replaySource: "live",
      decision: "live_record",
      payload: {
        text: "• Sticky live latches and monotonic runSeq clocks guarantee deterministic fork isolation across parallel branches and fast human_input turns.\n• Replaying unchanged upstream RAG branches saved 600 tokens (~55.6% savings) in this demo workflow.",
        model: { name: "gemini-2.5-flash", provider: "google" },
        usage: {
          inputTokens: 320,
          outputTokens: 160,
          totalTokens: 480,
          cachedInputTokens: 160,
          reasoningTokens: 74
        },
        finishReason: "stop"
      }
    }
  ];

  const res = await fetch(`${baseUrl}/v1/events`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ events })
  });

  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`Collector rejected demo trace (HTTP ${res.status}): ${body}`);
  }

  return {
    projectId,
    parentTraceId: traceId,
    eventCount: events.length
  };
}
