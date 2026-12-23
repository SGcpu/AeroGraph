import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { AereplClient, AereplError } from "./client.js";
import { createProgram, handleSessionCommand } from "./cli.js";

describe("aerorepl CLI (T073)", () => {
  let mockClient: AereplClient;

  beforeEach(() => {
    mockClient = new AereplClient();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("record subcommand calls startRun with mode: record and command array", async () => {
    const startRunSpy = vi.spyOn(mockClient, "startRun").mockResolvedValue({
      runId: "run-rec-1",
      traceId: "t-rec-1",
      status: "running"
    });

    const program = createProgram(mockClient);
    await program.parseAsync(["node", "aerorepl", "record", "python", "agent.py"]);

    expect(startRunSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        mode: "record",
        command: ["python", "agent.py"]
      })
    );
  });

  it("replay subcommand calls startRun with mode: replay and cassetteRunId", async () => {
    const startRunSpy = vi.spyOn(mockClient, "startRun").mockResolvedValue({
      runId: "run-rep-2",
      traceId: "t-rep-2",
      status: "running"
    });

    const program = createProgram(mockClient);
    await program.parseAsync(["node", "aerorepl", "replay", "run-rec-1"]);

    expect(startRunSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        mode: "replay",
        cassetteRunId: "run-rec-1"
      })
    );
  });

  it("list subcommand calls listRuns and formats output", async () => {
    const listRunsSpy = vi.spyOn(mockClient, "listRuns").mockResolvedValue([
      {
        runId: "run-1",
        traceId: "trace-1",
        status: "completed",
        mode: "record",
        parentTraceId: null,
        cassetteRunId: null,
        startedAt: "2026-09-05T00:00:00.000Z",
        completedAt: "2026-09-05T00:01:00.000Z",
        exitCode: 0,
        errorMessage: null
      }
    ]);

    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});

    const program = createProgram(mockClient);
    await program.parseAsync(["node", "aerorepl", "list"]);

    expect(listRunsSpy).toHaveBeenCalledTimes(1);
    expect(logSpy).toHaveBeenCalled();
  });

  it("exits with non-zero on Orchestrator 5xx", async () => {
    vi.spyOn(mockClient, "startRun").mockRejectedValue(
      new AereplError(500, { error: "Internal Server Error" })
    );

    const exitSpy = vi.spyOn(process, "exit").mockImplementation((() => {
      throw new Error("process.exit called");
    }) as any);

    const program = createProgram(mockClient);
    await expect(
      program.parseAsync(["node", "aerorepl", "record", "python", "agent.py"])
    ).rejects.toThrow("process.exit called");

    expect(exitSpy).toHaveBeenCalledWith(1);
  });

  it("renders landing screen when invoked with no arguments", async () => {
    vi.spyOn(mockClient, "listRuns").mockResolvedValue([]);
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});

    const program = createProgram(mockClient);
    await program.parseAsync(["node", "aerorepl"]);

    expect(logSpy).toHaveBeenCalled();
    const calls = logSpy.mock.calls.map((c) => c[0]).join("\n");
    expect(calls).toContain("Flight Recorder for Autonomous AI Workflows");
    expect(calls).toContain("System Health:");
    expect(calls).toContain("Quick Commands:");
    expect(calls).not.toContain("localhost:5173");
  });

  it("replay passes --skip-transient-errors and --fast-forward-sleeps", async () => {
    const startRunSpy = vi.spyOn(mockClient, "startRun").mockResolvedValue({
      runId: "run-rep-3",
      traceId: "t-rep-3",
      status: "running"
    });

    const program = createProgram(mockClient);
    await program.parseAsync([
      "node",
      "aerorepl",
      "replay",
      "run-rec-1",
      "--skip-transient-errors",
      "--fast-forward-sleeps"
    ]);

    expect(startRunSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        mode: "replay",
        cassetteRunId: "run-rec-1",
        skipTransientErrors: true,
        fastForwardSleeps: true
      })
    );
  });

  it("traces filters by --errors, --loops, --forks and prints summary metrics", async () => {
    vi.spyOn(mockClient, "listTraces").mockResolvedValue({
      traces: [
        {
          traceId: "t_ok",
          projectId: "proj-a",
          eventCount: 4,
          updatedAt: "2026-12-23T18:00:00.000Z",
          summary: { errorCount: 0, loopCount: 0, totalTokens: 200, cachedTokens: 0, totalDurationMs: 1200 }
        },
        {
          traceId: "t_err",
          projectId: "proj-a",
          eventCount: 6,
          updatedAt: "2026-12-23T18:01:00.000Z",
          replayRun: { runId: "run_err", mode: "fork" },
          summary: { errorCount: 1, loopCount: 2, totalTokens: 500, cachedTokens: 150, totalDurationMs: 3400, primaryModel: "gpt-4o-mini" }
        }
      ]
    });

    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    const program = createProgram(mockClient);
    await program.parseAsync(["node", "aerorepl", "traces", "--errors", "--loops", "--forks"]);
    const out = logSpy.mock.calls.map((c) => c[0]).join("\n");
    expect(out).toContain("t_err");
    expect(out).not.toContain("t_ok");
    expect(out).toContain("500");
  });

  it("diff prints traceDiffResultSchema fields and --sdk python snippet", async () => {
    vi.spyOn(mockClient, "getDiff").mockResolvedValue({
      changed: [{ index: 1, aSpanId: "s1", bSpanId: "s2", reason: "modified" }],
      divergence: { forkPointSpanId: "s1" },
      statsDelta: { totalTokensDelta: -120, inputTokensDelta: -80, outputTokensDelta: -40, durationDeltaMs: -1500, savingsPercentageB: 45 },
      loopDelta: { aLoopCount: 1, bLoopCount: 0, resolved: true },
      configDiff: [{ param: "model", from: "gpt-4o", to: "gpt-4o-mini" }],
      appliedInferenceOverrides: { model: "gpt-4o-mini", temperature: 0.2, scope: "node_only" }
    });

    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    const program = createProgram(mockClient);
    await program.parseAsync(["node", "aerorepl", "diff", "t_a", "t_b", "--sdk", "python"]);
    const out = logSpy.mock.calls.map((c) => c[0]).join("\n");
    expect(out).toContain("1 span change");
    expect(out).toContain("gpt-4o");
    expect(out).toContain("gpt-4o-mini");
    expect(out).toContain("45% saved");
    expect(out).toContain("Resolved 1 loop");
    expect(out).toContain('model="gpt-4o-mini",');
    expect(out).toContain("temperature=0.2,");
  });

  it("stats prints token distribution, cache hit %, reasoning tokens, and silent failures", async () => {
    vi.spyOn(mockClient, "getStats").mockResolvedValue({
      traceId: "t_stats",
      eventCount: 4,
      actorCount: 1,
      executionMode: "fork",
      totalInputTokens: 1000,
      totalOutputTokens: 200,
      totalTokens: 1200,
      liveInputTokens: 500,
      liveOutputTokens: 100,
      cachedTotalTokens: 600,
      promptCacheHitRate: 40,
      promptCacheHitTokens: 400,
      totalReasoningTokens: 80,
      savingsPercentage: 50,
      totalDurationMs: 2500,
      modelBreakdown: [
        { modelName: "gpt-4o-mini", spanCount: 2, inputTokens: 1000, outputTokens: 200, totalTokens: 1200, liveTokens: 600, cachedTokens: 600 }
      ]
    });
    vi.spyOn(mockClient, "getAnalysis").mockResolvedValue({
      loops: [],
      failures: [],
      routingSummary: { cacheHits: 1, liveCalls: 1, unclassifiedWarnings: 0 },
      toolIntegrity: {
        orphanedToolCalls: [{ toolCallId: "c1", toolName: "fetch_price", spanId: "s_tc" }],
        malformedToolArgs: []
      }
    });
    vi.spyOn(mockClient, "getTrace").mockResolvedValue({
      meta: {},
      events: [
        {
          spanId: "s_r",
          kind: "response",
          title: "Summary",
          payload: { text: "cut", finishReason: "max_tokens" }
        }
      ] as any
    });

    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    const program = createProgram(mockClient);
    await program.parseAsync(["node", "aerorepl", "stats", "t_stats"]);
    const out = logSpy.mock.calls.map((c) => c[0]).join("\n");
    expect(out).toContain("Token Distribution");
    expect(out).toContain("40%");
    expect(out).toContain("80");
    expect(out).toContain("TRUNCATED");
    expect(out).toContain("ORPHAN_TOOL");
    expect(out).toContain("gpt-4o-mini");
  });

  it("config-span prints dialect, model, and Anthropic sampling guard", async () => {
    vi.spyOn(mockClient, "getSpanRequestConfig").mockResolvedValue({
      available: true,
      dialect: "anthropic_messages",
      model: "claude-sonnet-4",
      maxTokens: 1024,
      maxTokensField: "max_tokens",
      capabilities: {
        supportsTemperature: false,
        supportsTopP: false,
        supportsThinkingBudget: true,
        disabledReason: "anthropic-version >= 2026-10-21 disallows temperature/top_p"
      }
    });

    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    const program = createProgram(mockClient);
    await program.parseAsync(["node", "aerorepl", "config-span", "t_1", "s_1"]);
    const out = logSpy.mock.calls.map((c) => c[0]).join("\n");
    expect(out).toContain("anthropic_messages");
    expect(out).toContain("claude-sonnet-4");
    expect(out).toContain("temperature disabled");
    expect(out).toContain("2026-10-21");
  });

  it("delete --yes calls deleteTrace", async () => {
    const delSpy = vi.spyOn(mockClient, "deleteTrace").mockResolvedValue(undefined);
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    const program = createProgram(mockClient);
    await program.parseAsync(["node", "aerorepl", "delete", "t_old", "--yes"]);
    expect(delSpy).toHaveBeenCalledWith("t_old");
    expect(logSpy.mock.calls.map((c) => c[0]).join("\n")).toContain("Deleted trace");
  });
});

describe("aerorepl REPL session subcommands (T074)", () => {
  let mockClient: AereplClient;
  let session: any;

  beforeEach(() => {
    mockClient = new AereplClient();
    session = {
      sessionId: "sess-123",
      runId: "run-1",
      traceId: "trace-abc",
      currentStep: 2,
      overrides: {}
    };
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("/step maps to stepSession(sessionId)", async () => {
    const stepSpy = vi.spyOn(mockClient, "stepSession").mockResolvedValue({
      step: 3,
      spanSummary: { spanId: "s3", kind: "tool_call", status: "ok" }
    });

    const res = await handleSessionCommand("/step", session, mockClient);
    expect(stepSpy).toHaveBeenCalledWith("sess-123");
    expect(res).toContain("Step 3");
  });

  it("/inspect <spanId> maps to inspectSpan(traceId, spanId)", async () => {
    const inspectSpy = vi.spyOn(mockClient, "inspectSpan").mockResolvedValue({
      schemaVersion: "1.1.0",
      eventId: "e1",
      traceId: "trace-abc",
      spanId: "s-test",
      timestamp: "2026-09-05T00:00:00.000Z",
      kind: "prompt",
      status: "ok",
      actor: { kind: "agent", id: "a1" }
    } as any);

    const res = await handleSessionCommand("/inspect s-test", session, mockClient);
    expect(inspectSpy).toHaveBeenCalledWith("trace-abc", "s-test");
    expect(res).toContain("s-test");
  });

  it("/override <spanId> <json> maps to overrideSpan(sessionId, spanId, parsedValue)", async () => {
    const overrideSpy = vi.spyOn(mockClient, "overrideSpan").mockResolvedValue({
      ok: true,
      spanId: "s-test",
      overridden: true
    });

    const res = await handleSessionCommand(
      '/override s-test {"promptText":"new text"}',
      session,
      mockClient
    );
    expect(overrideSpy).toHaveBeenCalledWith("sess-123", "s-test", {
      promptText: "new text"
    });
    expect(res).toContain("Overridden");
  });

  it("/rewind <N> maps to rewindSession(sessionId, N)", async () => {
    const rewindSpy = vi.spyOn(mockClient, "rewindSession").mockResolvedValue({
      newTraceId: "trace-forked",
      sessionId: "sess-123",
      currentStep: 1
    });

    const res = await handleSessionCommand("/rewind 1", session, mockClient);
    expect(rewindSpy).toHaveBeenCalledWith("sess-123", 1);
    expect(session.traceId).toBe("trace-forked");
    expect(session.currentStep).toBe(1);
    expect(res).toContain("Rewound");
  });

  it("/override extracts payload.text when full event JSON is provided", async () => {
    const overrideSpy = vi.spyOn(mockClient, "overrideSpan").mockResolvedValue({
      ok: true,
      spanId: "s-test",
      overridden: true
    });

    const fullEventJson = JSON.stringify({
      schemaVersion: "1.1.0",
      traceId: "t-1",
      spanId: "s-test",
      payload: {
        text: "custom prompt from event payload"
      }
    });

    const res = await handleSessionCommand(
      `/override s-test ${fullEventJson}`,
      session,
      mockClient
    );
    expect(overrideSpy).toHaveBeenCalledWith("sess-123", "s-test", {
      promptText: "custom prompt from event payload"
    });
    expect(res).toContain("custom prompt from event payload");
  });

  it("/inspect reflects active session overrides", async () => {
    vi.spyOn(mockClient, "inspectSpan").mockResolvedValue({
      spanId: "s-test",
      kind: "prompt",
      status: "ok",
      payload: { text: "original prompt" }
    } as any);

    // Set override in session
    (session as any).overrides = {
      "s-test": { promptText: "updated prompt text" }
    };

    const res = await handleSessionCommand("/inspect s-test", session, mockClient);
    const parsed = JSON.parse(res);
    expect(parsed.payload.text).toBe("updated prompt text");
    expect(parsed.override.active).toBe(true);
    expect(parsed.override.promptText).toBe("updated prompt text");
  });

  it("/config <spanId> and /failures work inside REPL session", async () => {
    vi.spyOn(mockClient, "getSpanRequestConfig").mockResolvedValue({
      available: true,
      dialect: "openai_chat",
      model: "gpt-4o-mini",
      temperature: 0.4,
      maxTokens: 512,
      maxTokensField: "max_tokens"
    });
    const cfgOut = await handleSessionCommand("/config s-1", session, mockClient);
    expect(cfgOut).toContain("openai_chat");
    expect(cfgOut).toContain("gpt-4o-mini");

    vi.spyOn(mockClient, "getAnalysis").mockResolvedValue({
      loops: [{ kind: "repeated_sequence", severity: "high", reason: "3x repeat", spanIds: ["s-9"] }],
      failures: [],
      toolIntegrity: { orphanedToolCalls: [], malformedToolArgs: [] }
    });
    vi.spyOn(mockClient, "getTrace").mockResolvedValue({ meta: {}, events: [] });
    const failOut = await handleSessionCommand("/failures", session, mockClient);
    expect(failOut).toContain("LOOP");
    expect(failOut).toContain("s-9");
  });
});
