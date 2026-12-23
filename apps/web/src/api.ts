import {
  traceForkRequestSchema,
  traceForkResponseSchema,
  traceListResponseSchema,
  traceLineageGraphSchema,
  traceWithMetaSchema,
  traceDiffResultSchema,
  traceAnalysisSchema,
  traceStatsSchema,
  getRunResponseSchema,
  forkAndResumeResponseSchema,
  type TraceForkRequest,
  type TraceForkResponse,
  type TraceListResponse,
  type TraceLineageGraph,
  type TraceWithMeta,
  type TraceDiffResult,
  type TraceAnalysis,
  type TraceStats,
  type GetRunResponse,
  type ForkAndResumeResponse,
  type InferenceOverrides,
  type SpanRequestConfig
} from "@aerograph/contracts";

const DEFAULT_COLLECTOR = "http://localhost:4317";
const DEFAULT_ORCHESTRATOR = "http://localhost:4318";

function resolveDefaultCollectorUrl(): string {
  if (typeof window !== "undefined" && window.location && window.location.port !== "5173") {
    return window.location.origin;
  }
  return DEFAULT_COLLECTOR;
}

function resolveDefaultOrchestratorUrl(): string {
  if (typeof window !== "undefined" && window.location && window.location.port !== "5173") {
    const protocol = window.location.protocol || "http:";
    const host = window.location.hostname || "127.0.0.1";
    return `${protocol}//${host}:4318`;
  }
  return DEFAULT_ORCHESTRATOR;
}

export type ReplayRunResponse = {
  runId: string;
  traceId: string;
  status: string;
};

export type Api = {
  listTraces(filters?: { projectId?: string; environment?: string }): Promise<TraceListResponse>;
  getTrace(traceId: string): Promise<TraceWithMeta>;
  forkTrace(traceId: string, body: TraceForkRequest): Promise<TraceForkResponse>;
  getLineage(traceId: string): Promise<TraceLineageGraph>;
  getDiff(aId: string, bId: string): Promise<TraceDiffResult>;
  getAnalysis(traceId: string): Promise<TraceAnalysis>;
  getStats(traceId: string): Promise<TraceStats>;
  deleteTrace(traceId: string): Promise<void>;
  startRecordRun(options?: {
    command?: string[];
    projectRoot?: string;
    virtualEnv?: string | null;
    executablePath?: string | null;
  }): Promise<{ runId: string; traceId: string; status: string }>;
  getInputWait(runId: string): Promise<{ waiting: boolean; turn: number | null; prompt: string | null }>;
  submitInput(runId: string, turn: number, payload: string): Promise<{ ok: boolean }>;
  replayTrace(
    traceId: string,
    cassetteRunId?: string,
    options?: { skipTransientErrors?: boolean; fastForwardSleeps?: boolean }
  ): Promise<ReplayRunResponse>;
  getRun(runId: string): Promise<GetRunResponse>;
  cancelRun(runId: string): Promise<{ success: boolean; message: string }>;
  forkAndResume(
    traceId: string,
    forkFromSpanId: string,
    overrides?: { promptText?: string },
    options?: {
      command?: string | string[];
      projectConfigYaml?: string;
      projectRoot?: string;
      virtualEnv?: string;
      executablePath?: string;
      mode?: "fork" | "record";
      inboundOverrides?: Record<string, string>;
      skipTransientErrors?: boolean;
      fastForwardSleeps?: boolean;
      inferenceOverrides?: InferenceOverrides;
    }
  ): Promise<ForkAndResumeResponse>;
  getSpanRequestConfig(traceId: string, spanId: string): Promise<SpanRequestConfig>;
  getRuntimeMetadata(traceId: string): Promise<{
    traceId?: string;
    projectRoot?: string;
    virtualEnv?: string | null;
    executablePath?: string | null;
    entrypoint?: string | null;
    command?: string[] | null;
    cassetteRunId?: string | null;
    hasCassette?: boolean;
  } | null>;
  getProjectConfig(projectId?: string): Promise<{ config: any; projectRoot?: string }>;
  saveProjectConfig(payload: { yamlContent?: string; command?: string | string[]; projectId?: string; projectRoot?: string }): Promise<{ ok: boolean; path: string }>;
};

export function createApi(
  baseUrl = (typeof import.meta !== "undefined" && (import.meta as any).env?.VITE_COLLECTOR_URL) || resolveDefaultCollectorUrl(),
  orchestratorUrl = (typeof import.meta !== "undefined" && (import.meta as any).env?.VITE_ORCHESTRATOR_URL) || resolveDefaultOrchestratorUrl()
): Api {
  const base = baseUrl.replace(/\/$/, "");
  const orchBase = orchestratorUrl.replace(/\/$/, "");

  return {
    async listTraces(filters) {
      const params = new URLSearchParams();
      if (filters?.projectId) params.set("projectId", filters.projectId);
      if (filters?.environment) params.set("environment", filters.environment);
      const queryString = params.toString() ? `?${params.toString()}` : "";
      const res = await fetch(`${base}/v1/traces${queryString}`);
      if (!res.ok) throw new Error(await res.text());
      const json = await res.json();
      return traceListResponseSchema.parse(json) as TraceListResponse;
    },

    async getTrace(traceId) {
      const res = await fetch(`${base}/v1/traces/${encodeURIComponent(traceId)}`);
      if (!res.ok) throw new Error(await res.text());
      const json = await res.json();
      return traceWithMetaSchema.parse(json) as TraceWithMeta;
    },

    async forkTrace(traceId, body) {
      const validated = traceForkRequestSchema.parse(body) as TraceForkRequest;
      const res = await fetch(`${base}/v1/traces/${encodeURIComponent(traceId)}/fork`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(validated)
      });
      if (!res.ok) throw new Error(await res.text());
      const json = await res.json();
      return traceForkResponseSchema.parse(json) as TraceForkResponse;
    },

    async getLineage(traceId) {
      const res = await fetch(`${base}/v1/traces/${encodeURIComponent(traceId)}/lineage`);
      if (!res.ok) throw new Error(await res.text());
      const json = await res.json();
      return traceLineageGraphSchema.parse(json) as TraceLineageGraph;
    },

    async getDiff(aId, bId) {
      const res = await fetch(
        `${base}/v1/traces/${encodeURIComponent(aId)}/diff/${encodeURIComponent(bId)}`
      );
      if (!res.ok) throw new Error(await res.text());
      const json = await res.json();
      return traceDiffResultSchema.parse(json) as TraceDiffResult;
    },

    async getAnalysis(traceId) {
      const res = await fetch(`${base}/v1/traces/${encodeURIComponent(traceId)}/analysis`);
      if (!res.ok) throw new Error(await res.text());
      const json = await res.json();
      return traceAnalysisSchema.parse(json) as TraceAnalysis;
    },

    async getStats(traceId) {
      const res = await fetch(`${base}/v1/traces/${encodeURIComponent(traceId)}/stats`);
      if (!res.ok) throw new Error(await res.text());
      const json = await res.json();
      return traceStatsSchema.parse(json) as TraceStats;
    },

    async deleteTrace(traceId) {
      const res = await fetch(`${base}/v1/traces/${encodeURIComponent(traceId)}`, {
        method: "DELETE"
      });
      if (!res.ok) throw new Error(await res.text());
    },

    async replayTrace(traceId, cassetteRunId, options) {
      const res = await fetch(`${base}/v1/traces/${encodeURIComponent(traceId)}/replay`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          cassetteRunId,
          skipTransientErrors: options?.skipTransientErrors,
          fastForwardSleeps: options?.fastForwardSleeps
        })
      });
      if (!res.ok) throw new Error(await res.text());
      return await res.json();
    },

    async getRun(runId) {
      const res = await fetch(`${orchBase}/v1/runs/${encodeURIComponent(runId)}`);
      if (!res.ok) throw new Error(await res.text());
      const json = await res.json();
      return getRunResponseSchema.parse(json) as GetRunResponse;
    },

    async cancelRun(runId: string) {
      const res = await fetch(`${orchBase}/v1/runs/${encodeURIComponent(runId)}/cancel`, {
        method: "POST"
      });
      if (!res.ok) throw new Error(await res.text());
      return await res.json();
    },

    async getProjectConfig(projectId?: string) {
      try {
        const qs = projectId ? `?projectId=${encodeURIComponent(projectId)}` : "";
        const res = await fetch(`${base}/v1/project/config${qs}`);
        if (!res.ok) return { config: null };
        return await res.json();
      } catch {
        return { config: null };
      }
    },

    async saveProjectConfig(payload) {
      const res = await fetch(`${base}/v1/project/config`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload)
      });
      if (!res.ok) throw new Error(await res.text());
      return await res.json();
    },

    async getRuntimeMetadata(traceId: string) {
      try {
        const res = await fetch(`${base}/v1/traces/${encodeURIComponent(traceId)}/runtime-metadata`);
        if (!res.ok) return null;
        return await res.json();
      } catch {
        return null;
      }
    },

    async startRecordRun(options) {
      const res = await fetch(`${orchBase}/v1/runs`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          mode: "record",
          command: options?.command,
          projectRoot: options?.projectRoot,
          virtualEnv: options?.virtualEnv,
          executablePath: options?.executablePath,
          stdinMode: "pipe"
        })
      });
      if (!res.ok) throw new Error(await res.text());
      return await res.json();
    },

    async getInputWait(runId: string) {
      try {
        const res = await fetch(`${orchBase}/v1/runs/${encodeURIComponent(runId)}/input-wait`);
        if (!res.ok) return { waiting: false, turn: null, prompt: null };
        return await res.json();
      } catch {
        return { waiting: false, turn: null, prompt: null };
      }
    },

    async submitInput(runId: string, turn: number, payload: string) {
      const res = await fetch(`${orchBase}/v1/runs/${encodeURIComponent(runId)}/input-submit`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ turn, payload })
      });
      if (!res.ok) throw new Error(await res.text());
      return await res.json();
    },

    async forkAndResume(traceId, forkFromSpanId, overrides, options) {
      const res = await fetch(`${base}/v1/traces/${encodeURIComponent(traceId)}/fork-and-resume`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          forkFromSpanId,
          overrides,
          command: options?.command,
          projectConfigYaml: options?.projectConfigYaml,
          projectRoot: options?.projectRoot,
          virtualEnv: options?.virtualEnv,
          executablePath: options?.executablePath,
          mode: options?.mode,
          inboundOverrides: options?.inboundOverrides,
          skipTransientErrors: options?.skipTransientErrors,
          fastForwardSleeps: options?.fastForwardSleeps,
          inferenceOverrides: options?.inferenceOverrides
        })
      });
      if (!res.ok) throw new Error(await res.text());
      const json = await res.json();
      return forkAndResumeResponseSchema.parse(json) as ForkAndResumeResponse;
    },

    async getSpanRequestConfig(traceId: string, spanId: string) {
      try {
        const res = await fetch(
          `${base}/v1/traces/${encodeURIComponent(traceId)}/spans/${encodeURIComponent(spanId)}/request-config`
        );
        if (!res.ok) return { available: false };
        return (await res.json()) as SpanRequestConfig;
      } catch {
        return { available: false };
      }
    }
  };
}

