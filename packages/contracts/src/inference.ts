import { z } from "zod";

export const apiDialectSchema = z.enum([
  "openai_chat",
  "openai_responses",
  "anthropic_messages",
  "gemini_generate",
  "unknown"
]);
export type ApiDialect = z.infer<typeof apiDialectSchema>;

export const reasoningEffortSchema = z.enum(["none", "low", "medium", "high", "xhigh"]);
export type ReasoningEffort = z.infer<typeof reasoningEffortSchema>;

export const verbosityLevelSchema = z.enum(["low", "medium", "high"]);
export type VerbosityLevel = z.infer<typeof verbosityLevelSchema>;

export const inferenceOverrideScopeSchema = z.enum(["node_only", "node_and_downstream"]);
export type InferenceOverrideScope = z.infer<typeof inferenceOverrideScopeSchema>;

export const inferenceOverridesSchema = z.object({
  model: z.string().min(1).optional(),
  /** null means strip parameter from outbound request body. */
  temperature: z.number().min(0).max(2).nullable().optional(),
  topP: z.number().min(0).max(1).nullable().optional(),
  maxTokens: z.number().int().positive().optional(),
  reasoningEffort: reasoningEffortSchema.nullable().optional(),
  thinkingBudget: z.number().int().nonnegative().nullable().optional(),
  verbosity: verbosityLevelSchema.nullable().optional(),
  stopSequences: z.array(z.string()).nullable().optional(),
  scope: inferenceOverrideScopeSchema.default("node_only").optional()
});
export type InferenceOverrides = z.infer<typeof inferenceOverridesSchema>;

export const spanRequestCapabilitiesSchema = z.object({
  supportsTemperature: z.boolean(),
  supportsTopP: z.boolean(),
  supportsReasoningEffort: z.boolean(),
  supportsThinkingBudget: z.boolean(),
  supportsVerbosity: z.boolean(),
  disabledReason: z.string().optional()
});
export type SpanRequestCapabilities = z.infer<typeof spanRequestCapabilitiesSchema>;

export const spanRequestConfigSchema = z.object({
  available: z.boolean(),
  dialect: apiDialectSchema.optional(),
  model: z.string().nullable().optional(),
  temperature: z.number().nullable().optional(),
  topP: z.number().nullable().optional(),
  maxTokens: z.number().int().nonnegative().nullable().optional(),
  maxTokensField: z.string().nullable().optional(),
  reasoningEffort: reasoningEffortSchema.nullable().optional(),
  thinkingBudget: z.number().int().nonnegative().nullable().optional(),
  verbosity: verbosityLevelSchema.nullable().optional(),
  stopSequences: z.array(z.string()).nullable().optional(),
  anthropicVersion: z.string().nullable().optional(),
  requestUrl: z.string().nullable().optional(),
  capabilities: spanRequestCapabilitiesSchema.optional()
});
export type SpanRequestConfig = z.infer<typeof spanRequestConfigSchema>;
