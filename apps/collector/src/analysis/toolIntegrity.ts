import type { TraceEvent } from "@aerograph/contracts";

export interface OrphanedToolCall {
  toolCallId: string;
  toolName?: string;
  spanId: string;
}

export interface MalformedToolArg {
  toolCallId?: string;
  toolName?: string;
  spanId: string;
  error: string;
}

export interface ToolIntegrityReport {
  orphanedToolCalls: OrphanedToolCall[];
  malformedToolArgs: MalformedToolArg[];
}

function extractToolCallId(obj: Record<string, unknown> | undefined | null): string | null {
  if (!obj || typeof obj !== "object") return null;
  const candidate = obj.toolCallId ?? obj.tool_call_id ?? obj.callId ?? obj.call_id ?? obj.id;
  return typeof candidate === "string" && candidate.trim().length > 0 ? candidate.trim() : null;
}

function extractToolName(event: TraceEvent, obj?: Record<string, unknown> | null): string | undefined {
  const fromObj = obj?.toolName ?? obj?.name ?? (obj?.function as Record<string, unknown> | undefined)?.name;
  if (typeof fromObj === "string" && fromObj.trim().length > 0) return fromObj.trim();
  if (event.actor?.kind === "tool" && event.actor.id) return event.actor.id;
  return event.title || undefined;
}

function checkRawArgsString(
  raw: unknown,
  info: { toolCallId?: string; toolName?: string; spanId: string },
  malformed: MalformedToolArg[]
): void {
  if (typeof raw !== "string") return;
  const trimmed = raw.trim();
  if (!trimmed) return;
  try {
    JSON.parse(trimmed);
  } catch (err: any) {
    malformed.push({
      ...(info.toolCallId ? { toolCallId: info.toolCallId } : {}),
      ...(info.toolName ? { toolName: info.toolName } : {}),
      spanId: info.spanId,
      error: `Malformed JSON tool arguments: ${err?.message || "parse error"}`
    });
  }
}

/**
 * Pairs LLM `tool_call` IDs with `tool_result` IDs across a trace, flagging:
 *  - orphaned tool calls (emitted by the LLM / tool_call event, never matched by a tool_result)
 *  - malformed JSON tool arguments
 */
export function analyzeToolIntegrity(events: readonly TraceEvent[]): ToolIntegrityReport {
  const emittedCalls = new Map<string, OrphanedToolCall>();
  const completedCallIds = new Set<string>();
  const malformedToolArgs: MalformedToolArg[] = [];

  for (const event of events) {
    const payload = (event as any).payload as Record<string, unknown> | undefined;

    if (event.kind === "tool_call") {
      const input = (payload?.input as Record<string, unknown> | undefined) ?? undefined;
      const callId = extractToolCallId(input) ?? extractToolCallId(payload);
      const toolName = extractToolName(event, input);

      if (callId && !emittedCalls.has(callId)) {
        emittedCalls.set(callId, {
          toolCallId: callId,
          ...(toolName ? { toolName } : {}),
          spanId: event.spanId
        });
      }

      if (input) {
        if (typeof input.jsonParseError === "string" && input.jsonParseError.trim()) {
          malformedToolArgs.push({
            ...(callId ? { toolCallId: callId } : {}),
            ...(toolName ? { toolName } : {}),
            spanId: event.spanId,
            error: input.jsonParseError
          });
        } else {
          checkRawArgsString(
            input.argumentsJson ?? input.rawArguments ?? input.arguments ?? input.args,
            { toolCallId: callId ?? undefined, toolName, spanId: event.spanId },
            malformedToolArgs
          );
        }
      }
    } else if (event.kind === "tool_result") {
      const output = (payload?.output as Record<string, unknown> | undefined) ?? undefined;
      const callId = extractToolCallId(output) ?? extractToolCallId(payload);
      if (callId) {
        completedCallIds.add(callId);
      }
    } else if (event.kind === "response" && payload) {
      // Also inspect embedded provider tool_calls on response payloads if adapters attach them
      const rawCalls = payload.toolCalls ?? payload.tool_calls;
      if (Array.isArray(rawCalls)) {
        for (const tc of rawCalls) {
          if (!tc || typeof tc !== "object") continue;
          const tcObj = tc as Record<string, unknown>;
          const callId = extractToolCallId(tcObj);
          const fnObj = tcObj.function as Record<string, unknown> | undefined;
          const toolName = extractToolName(event, tcObj);
          if (callId && !emittedCalls.has(callId)) {
            emittedCalls.set(callId, {
              toolCallId: callId,
              ...(toolName ? { toolName } : {}),
              spanId: event.spanId
            });
          }
          checkRawArgsString(
            fnObj?.arguments ?? tcObj.arguments ?? tcObj.args,
            { toolCallId: callId ?? undefined, toolName, spanId: event.spanId },
            malformedToolArgs
          );
        }
      }
    }
  }

  const orphanedToolCalls: OrphanedToolCall[] = [];
  for (const [id, info] of emittedCalls.entries()) {
    if (!completedCallIds.has(id)) {
      orphanedToolCalls.push(info);
    }
  }

  return { orphanedToolCalls, malformedToolArgs };
}
