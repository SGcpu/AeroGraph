/**
 * packages/schema-exporter/src/export.ts
 *
 * Core JSON Schema export implementation.
 * Converts @aerograph/contracts Zod schemas to JSON Schema artifacts.
 */

import { z } from "zod";
import { readFileSync, writeFileSync, mkdirSync } from "fs";
import {
  traceEventKindSchema,
  traceEventStatusSchema,
  telemetryModelInfoSchema,
  telemetryUsageSchema,
  actorKindSchema,
  actorSchema,
  agentActorSchema,
  toolActorSchema,
  systemActorSchema,
  linkRelSchema,
  traceLinkSchema,
  promptPayloadSchema,
  streamingTelemetrySchema,
  responsePayloadSchema,
  toolCallPayloadSchema,
  toolResultPayloadSchema,
  handoffPayloadSchema,
  errorPayloadSchema,
  stateSnapshotPayloadSchema,
  retrieverDocumentSchema,
  retrieverPayloadSchema,
  checkpointPayloadSchema,
  traceEventSchema,
  traceEventSchemaVersion,
  traceSchema,
  traceMetaSchema,
  traceWithMetaSchema,
  traceListResponseSchema,
  promptEventSchema,
  responseEventSchema,
  toolCallEventSchema,
  toolResultEventSchema,
  handoffEventSchema,
  errorEventSchema,
  noteEventSchema,
  stateSnapshotEventSchema,
  retrieverEventSchema,
  checkpointEventSchema,
  humanInputPayloadSchema,
  humanInputEventSchema,
  apiDialectSchema,
  reasoningEffortSchema,
  verbosityLevelSchema,
  inferenceOverrideScopeSchema,
  inferenceOverridesSchema,
  spanRequestCapabilitiesSchema,
  spanRequestConfigSchema
} from "@aerograph/contracts";
import { artifactsDir, traceEventSchemaPath, manifestPath, TRACE_EVENT_SCHEMA_FILE } from "./paths.js";
import { getCurrentVersionConfig } from "./versions.js";

export interface ExportResult {
  schemaVersion: string;
  traceEventSchemaPath: string;
  manifestPath: string;
}

export interface SchemaArtifact {
  $schema: string;
  title: string;
  description: string;
  schemaVersion: string;
  generatedAt: string;
  traceEventSchema: unknown;
  traceSchema: unknown;
  traceMetaSchema: unknown;
  traceWithMetaSchema: unknown;
  traceListResponseSchema: unknown;
  pythonCodegenSchema: unknown;
}

export interface Manifest {
  schemaVersion: string;
  exporterPackageVersion: string;
  contractsPackageVersion: string;
  generatedAt: string;
  artifacts: string[];
}

const JSON_SCHEMA_OPTIONS = {
  target: "draft-07" as const,
  unrepresentable: "any" as const,
  io: "input" as const,
};

function toDraft07Schema(schema: z.ZodType) {
  return z.toJSONSchema(schema, JSON_SCHEMA_OPTIONS);
}

function buildExportedSchemas() {
  const traceEventJsonSchema = toDraft07Schema(traceEventSchema);
  const traceJsonSchema = toDraft07Schema(traceSchema);
  const traceMetaJsonSchema = toDraft07Schema(traceMetaSchema);
  const traceWithMetaJsonSchema = toDraft07Schema(traceWithMetaSchema);
  const traceListResponseJsonSchema = toDraft07Schema(traceListResponseSchema);

  const namedSchemas = {
    TraceEventKind: traceEventKindSchema,
    TraceEventStatus: traceEventStatusSchema,
    TelemetryModelInfo: telemetryModelInfoSchema,
    TelemetryUsage: telemetryUsageSchema,
    ActorKind: actorKindSchema,
    Actor: actorSchema,
    AgentActor: agentActorSchema,
    ToolActor: toolActorSchema,
    SystemActor: systemActorSchema,
    LinkRel: linkRelSchema,
    TraceLink: traceLinkSchema,
    PromptPayload: promptPayloadSchema,
    StreamingTelemetry: streamingTelemetrySchema,
    ResponsePayload: responsePayloadSchema,
    ToolCallPayload: toolCallPayloadSchema,
    ToolResultPayload: toolResultPayloadSchema,
    HandoffPayload: handoffPayloadSchema,
    ErrorPayload: errorPayloadSchema,
    StateSnapshotPayload: stateSnapshotPayloadSchema,
    RetrieverDocument: retrieverDocumentSchema,
    RetrieverPayload: retrieverPayloadSchema,
    CheckpointPayload: checkpointPayloadSchema,
    PromptEvent: promptEventSchema,
    ResponseEvent: responseEventSchema,
    ToolCallEvent: toolCallEventSchema,
    ToolResultEvent: toolResultEventSchema,
    HandoffEvent: handoffEventSchema,
    ErrorEvent: errorEventSchema,
    NoteEvent: noteEventSchema,
    StateSnapshotEvent: stateSnapshotEventSchema,
    RetrieverEvent: retrieverEventSchema,
    CheckpointEvent: checkpointEventSchema,
    HumanInputPayload: humanInputPayloadSchema,
    HumanInputEvent: humanInputEventSchema,
    ApiDialect: apiDialectSchema,
    ReasoningEffort: reasoningEffortSchema,
    VerbosityLevel: verbosityLevelSchema,
    InferenceOverrideScope: inferenceOverrideScopeSchema,
    InferenceOverrides: inferenceOverridesSchema,
    SpanRequestCapabilities: spanRequestCapabilitiesSchema,
    SpanRequestConfig: spanRequestConfigSchema,
    TraceEvent: traceEventSchema,
    Trace: traceSchema,
    TraceMeta: traceMetaSchema,
    TraceWithMeta: traceWithMetaSchema,
    TraceListResponse: traceListResponseSchema
  };

  const registry = z.registry<{ id: string }>();
  for (const [id, schema] of Object.entries(namedSchemas)) {
    registry.add(schema, { id });
  }

  const rawSchema = z.toJSONSchema(z.object(namedSchemas), {
    ...JSON_SCHEMA_OPTIONS,
    metadata: registry,
    reused: "ref"
  }) as Record<string, unknown>;

  const { $schema: _ignored, definitions: rawDefinitions, ...aeroGraphDef } = rawSchema;
  const pythonCodegenSchema = {
    $schema: "https://json-schema.org/draft-07/schema#",
    definitions: {
      ...(typeof rawDefinitions === "object" && rawDefinitions !== null ? rawDefinitions : {}),
      AeroGraph: aeroGraphDef
    }
  };

  return {
    traceEventJsonSchema,
    traceJsonSchema,
    traceMetaJsonSchema,
    traceWithMetaJsonSchema,
    traceListResponseJsonSchema,
    pythonCodegenSchema
  };
}

/**
 * Export JSON Schema artifacts for the current schemaVersion to disk.
 */
export function exportSchemas(options?: { dryRun?: boolean }): ExportResult {
  const versionConfig = getCurrentVersionConfig();
  const { schemaVersion } = versionConfig;
  const now = new Date().toISOString();

  const {
    traceEventJsonSchema,
    traceJsonSchema,
    traceMetaJsonSchema,
    traceWithMetaJsonSchema,
    traceListResponseJsonSchema,
    pythonCodegenSchema
  } = buildExportedSchemas();

  const artifact: SchemaArtifact = {
    $schema: "https://json-schema.org/draft-07/schema#",
    title: "AeroGraph TraceEvent Schema",
    description:
      "Language-neutral JSON Schema artifact exported from @aerograph/contracts. " +
      "Used to generate and validate non-TypeScript runtime bindings.",
    schemaVersion,
    generatedAt: now,
    traceEventSchema: traceEventJsonSchema,
    traceSchema: traceJsonSchema,
    traceMetaSchema: traceMetaJsonSchema,
    traceWithMetaSchema: traceWithMetaJsonSchema,
    traceListResponseSchema: traceListResponseJsonSchema,
    pythonCodegenSchema
  };

  const manifest: Manifest = {
    schemaVersion,
    exporterPackageVersion: "0.2.0",
    contractsPackageVersion: "0.2.0",
    generatedAt: now,
    artifacts: [TRACE_EVENT_SCHEMA_FILE]
  };

  const outDir = artifactsDir(schemaVersion);
  const schemaPath = traceEventSchemaPath(schemaVersion);
  const mPath = manifestPath(schemaVersion);

  if (!options?.dryRun) {
    mkdirSync(outDir, { recursive: true });
    writeFileSync(schemaPath, JSON.stringify(artifact, null, 2) + "\n", "utf-8");
    writeFileSync(mPath, JSON.stringify(manifest, null, 2) + "\n", "utf-8");
  }

  return {
    schemaVersion,
    traceEventSchemaPath: schemaPath,
    manifestPath: mPath
  };
}

/**
 * Read the committed artifact from disk and return it parsed.
 * Used by the drift check.
 */
export function readCommittedArtifact(schemaVersion: string): SchemaArtifact {
  const schemaPath = traceEventSchemaPath(schemaVersion);
  const raw = readFileSync(schemaPath, "utf-8");
  return JSON.parse(raw) as SchemaArtifact;
}

/**
 * Generate the current artifact in memory (dry-run) and return it.
 * Used for drift detection without touching disk.
 */
export function generateArtifactInMemory(): SchemaArtifact {
  const versionConfig = getCurrentVersionConfig();
  const { schemaVersion } = versionConfig;

  const {
    traceEventJsonSchema,
    traceJsonSchema,
    traceMetaJsonSchema,
    traceWithMetaJsonSchema,
    traceListResponseJsonSchema,
    pythonCodegenSchema
  } = buildExportedSchemas();

  return {
    $schema: "https://json-schema.org/draft-07/schema#",
    title: "AeroGraph TraceEvent Schema",
    description:
      "Language-neutral JSON Schema artifact exported from @aerograph/contracts. " +
      "Used to generate and validate non-TypeScript runtime bindings.",
    schemaVersion,
    generatedAt: "PLACEHOLDER",
    traceEventSchema: traceEventJsonSchema,
    traceSchema: traceJsonSchema,
    traceMetaSchema: traceMetaJsonSchema,
    traceWithMetaSchema: traceWithMetaJsonSchema,
    traceListResponseSchema: traceListResponseJsonSchema,
    pythonCodegenSchema
  };
}
