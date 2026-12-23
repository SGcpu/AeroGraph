package rewriter

import (
	"encoding/json"
	"fmt"
	"net/http"
	"regexp"
	"strings"
)

// Dialect identifies the LLM wire-protocol format without relying on hardcoded hostnames.
type Dialect string

const (
	DialectOpenAIChat        Dialect = "openai_chat"
	DialectOpenAIResponses   Dialect = "openai_responses"
	DialectAnthropicMessages Dialect = "anthropic_messages"
	DialectGeminiGenerate    Dialect = "gemini_generate"
	DialectUnknown           Dialect = "unknown"
)

// InferenceOverrides specifies model swapping and inference parameter tuning overrides.
// Pointer fields distinguish between omitted (leave unchanged), explicit null (strip), and set value.
// For nullable parameters where JSON `null` means strip, we use OptionalValue helpers populated by custom unmarshaling.
type OptionalFloat struct {
	Set   bool
	Null  bool
	Value float64
}

func (o *OptionalFloat) UnmarshalJSON(data []byte) error {
	o.Set = true
	if string(data) == "null" {
		o.Null = true
		return nil
	}
	o.Null = false
	return json.Unmarshal(data, &o.Value)
}

func (o OptionalFloat) MarshalJSON() ([]byte, error) {
	if !o.Set || o.Null {
		return []byte("null"), nil
	}
	return json.Marshal(o.Value)
}

type OptionalInt struct {
	Set   bool
	Null  bool
	Value int
}

func (o *OptionalInt) UnmarshalJSON(data []byte) error {
	o.Set = true
	if string(data) == "null" {
		o.Null = true
		return nil
	}
	o.Null = false
	return json.Unmarshal(data, &o.Value)
}

func (o OptionalInt) MarshalJSON() ([]byte, error) {
	if !o.Set || o.Null {
		return []byte("null"), nil
	}
	return json.Marshal(o.Value)
}

type OptionalString struct {
	Set   bool
	Null  bool
	Value string
}

func (o *OptionalString) UnmarshalJSON(data []byte) error {
	o.Set = true
	if string(data) == "null" {
		o.Null = true
		return nil
	}
	o.Null = false
	return json.Unmarshal(data, &o.Value)
}

func (o OptionalString) MarshalJSON() ([]byte, error) {
	if !o.Set || o.Null {
		return []byte("null"), nil
	}
	return json.Marshal(o.Value)
}

type OptionalStringSlice struct {
	Set   bool
	Null  bool
	Value []string
}

func (o *OptionalStringSlice) UnmarshalJSON(data []byte) error {
	o.Set = true
	if string(data) == "null" {
		o.Null = true
		return nil
	}
	o.Null = false
	return json.Unmarshal(data, &o.Value)
}

func (o OptionalStringSlice) MarshalJSON() ([]byte, error) {
	if !o.Set || o.Null {
		return []byte("null"), nil
	}
	return json.Marshal(o.Value)
}

// InferenceOverrides defines model swapping and parameter tuning rules sent in --override-file.
type InferenceOverrides struct {
	Model           string              `json:"model,omitempty"`
	Temperature     OptionalFloat       `json:"temperature,omitempty"`
	TopP            OptionalFloat       `json:"topP,omitempty"`
	MaxTokens       *int                `json:"maxTokens,omitempty"`
	ReasoningEffort OptionalString      `json:"reasoningEffort,omitempty"`
	ThinkingBudget  OptionalInt         `json:"thinkingBudget,omitempty"`
	Verbosity       OptionalString      `json:"verbosity,omitempty"`
	StopSequences   OptionalStringSlice `json:"stopSequences,omitempty"`
	Scope           string              `json:"scope,omitempty"` // "node_only" | "node_and_downstream"
}

// IsEmpty returns true when no model or parameter override is specified.
func (o *InferenceOverrides) IsEmpty() bool {
	if o == nil {
		return true
	}
	return o.Model == "" &&
		!o.Temperature.Set &&
		!o.TopP.Set &&
		o.MaxTokens == nil &&
		!o.ReasoningEffort.Set &&
		!o.ThinkingBudget.Set &&
		!o.Verbosity.Set &&
		!o.StopSequences.Set
}

// EffectiveScope returns "node_and_downstream" or defaults to "node_only".
func (o *InferenceOverrides) EffectiveScope() string {
	if o != nil && o.Scope == "node_and_downstream" {
		return "node_and_downstream"
	}
	return "node_only"
}

var geminiModelPathRE = regexp.MustCompile(`(/models/)([^/:]+)(:(?:streamG|g)enerateContent)`)

// DetectDialect detects the LLM API dialect strictly from headers, JSON body shape, and URL path.
// NEVER hardcodes provider hostnames (works with OpenRouter, LiteLLM, Azure, Ollama, vLLM, etc.).
func DetectDialect(headers http.Header, urlPath string, body map[string]any) Dialect {
	lowerPath := strings.ToLower(urlPath)

	// 1. Headers (highest priority)
	if headers != nil {
		if strings.TrimSpace(headers.Get("anthropic-version")) != "" {
			return DialectAnthropicMessages
		}
		if strings.TrimSpace(headers.Get("x-goog-api-key")) != "" {
			return DialectGeminiGenerate
		}
	}

	// 2. JSON Body Shape
	if body != nil {
		if _, hasContents := body["contents"].([]any); hasContents {
			return DialectGeminiGenerate
		}
		if _, hasGenCfg := body["generationConfig"]; hasGenCfg {
			return DialectGeminiGenerate
		}
		if _, hasSysInst := body["systemInstruction"]; hasSysInst {
			return DialectGeminiGenerate
		}
		_, hasInput := body["input"]
		_, hasMessages := body["messages"]
		if (hasInput && !hasMessages) || strings.HasSuffix(lowerPath, "/responses") {
			return DialectOpenAIResponses
		}
		if _, ok := body["messages"].([]any); ok {
			return DialectOpenAIChat
		}
	}

	// 3. URL Path Tie-Breaker
	if strings.Contains(lowerPath, ":generatecontent") || strings.Contains(lowerPath, ":streamgeneratecontent") {
		return DialectGeminiGenerate
	}
	if strings.HasSuffix(lowerPath, "/messages") || strings.Contains(lowerPath, "/messages?") {
		return DialectAnthropicMessages
	}
	if strings.HasSuffix(lowerPath, "/responses") || strings.Contains(lowerPath, "/responses?") {
		return DialectOpenAIResponses
	}
	if strings.HasSuffix(lowerPath, "/chat/completions") || strings.Contains(lowerPath, "/chat/completions?") {
		return DialectOpenAIChat
	}

	return DialectUnknown
}

// isAnthropicStrictSampling returns true if anthropic-version >= "2026-10-21"
// or if extended thinking is enabled (temperature/top_p/top_k must NOT be injected).
func isAnthropicStrictSampling(headers http.Header, body map[string]any) bool {
	if headers != nil {
		ver := strings.TrimSpace(headers.Get("anthropic-version"))
		if ver != "" && ver >= "2026-10-21" {
			return true
		}
	}
	if body != nil {
		if thinking, ok := body["thinking"].(map[string]any); ok {
			if t, ok := thinking["type"].(string); ok && strings.ToLower(t) == "enabled" {
				return true
			}
		}
	}
	return false
}

func getNestedMap(root map[string]any, key string) map[string]any {
	if m, ok := root[key].(map[string]any); ok {
		return m
	}
	m := make(map[string]any)
	root[key] = m
	return m
}

// RewriteInferenceParams rewrites model and inference parameters according to the detected dialect.
// Returns the updated URL path (for Gemini model swaps), updated JSON body, a map of applied changes, and any error.
func RewriteInferenceParams(req *http.Request, body []byte, overrides InferenceOverrides) (string, []byte, map[string]any, error) {
	urlPath := ""
	var headers http.Header
	if req != nil {
		if req.URL != nil {
			urlPath = req.URL.Path
		}
		headers = req.Header
	}

	if overrides.IsEmpty() || len(body) == 0 {
		return urlPath, body, nil, nil
	}

	var parsed map[string]any
	if err := json.Unmarshal(body, &parsed); err != nil {
		return urlPath, body, nil, nil
	}

	dialect := DetectDialect(headers, urlPath, parsed)
	if dialect == DialectUnknown {
		return urlPath, body, nil, nil
	}

	applied := make(map[string]any)
	newURLPath := urlPath

	switch dialect {
	case DialectOpenAIChat:
		if overrides.Model != "" {
			parsed["model"] = overrides.Model
			applied["model"] = overrides.Model
		}
		if overrides.Temperature.Set {
			if overrides.Temperature.Null {
				delete(parsed, "temperature")
				applied["temperature"] = nil
			} else {
				parsed["temperature"] = overrides.Temperature.Value
				applied["temperature"] = overrides.Temperature.Value
			}
		}
		if overrides.TopP.Set {
			if overrides.TopP.Null {
				delete(parsed, "top_p")
				applied["topP"] = nil
			} else {
				parsed["top_p"] = overrides.TopP.Value
				applied["topP"] = overrides.TopP.Value
			}
		}
		if overrides.MaxTokens != nil {
			// Field-name mirroring: prefer existing key in parent body.
			targetKey := "max_tokens"
			if _, ok := parsed["max_completion_tokens"]; ok {
				targetKey = "max_completion_tokens"
			} else if _, ok := parsed["max_output_tokens"]; ok {
				targetKey = "max_output_tokens"
			}
			parsed[targetKey] = *overrides.MaxTokens
			applied["maxTokens"] = *overrides.MaxTokens
			applied["maxTokensField"] = targetKey
		}
		if overrides.ReasoningEffort.Set {
			if overrides.ReasoningEffort.Null {
				delete(parsed, "reasoning_effort")
				applied["reasoningEffort"] = nil
			} else {
				parsed["reasoning_effort"] = overrides.ReasoningEffort.Value
				applied["reasoningEffort"] = overrides.ReasoningEffort.Value
			}
		}
		if overrides.Verbosity.Set {
			_, hasVerbosity := parsed["verbosity"]
			isOpenAICompatPath := strings.Contains(strings.ToLower(urlPath), "/openai/")
			if overrides.Verbosity.Null {
				delete(parsed, "verbosity")
				applied["verbosity"] = nil
			} else if hasVerbosity || !isOpenAICompatPath {
				parsed["verbosity"] = overrides.Verbosity.Value
				applied["verbosity"] = overrides.Verbosity.Value
			}
		}
		if overrides.StopSequences.Set {
			if overrides.StopSequences.Null {
				delete(parsed, "stop")
				applied["stopSequences"] = nil
			} else {
				parsed["stop"] = overrides.StopSequences.Value
				applied["stopSequences"] = overrides.StopSequences.Value
			}
		}

	case DialectOpenAIResponses:
		if overrides.Model != "" {
			parsed["model"] = overrides.Model
			applied["model"] = overrides.Model
		}
		if overrides.Temperature.Set {
			if overrides.Temperature.Null {
				delete(parsed, "temperature")
				applied["temperature"] = nil
			} else {
				parsed["temperature"] = overrides.Temperature.Value
				applied["temperature"] = overrides.Temperature.Value
			}
		}
		if overrides.TopP.Set {
			if overrides.TopP.Null {
				delete(parsed, "top_p")
				applied["topP"] = nil
			} else {
				parsed["top_p"] = overrides.TopP.Value
				applied["topP"] = overrides.TopP.Value
			}
		}
		if overrides.MaxTokens != nil {
			parsed["max_output_tokens"] = *overrides.MaxTokens
			applied["maxTokens"] = *overrides.MaxTokens
			applied["maxTokensField"] = "max_output_tokens"
		}
		if overrides.ReasoningEffort.Set {
			if overrides.ReasoningEffort.Null {
				if r, ok := parsed["reasoning"].(map[string]any); ok {
					delete(r, "effort")
					if len(r) == 0 {
						delete(parsed, "reasoning")
					}
				}
				applied["reasoningEffort"] = nil
			} else {
				r := getNestedMap(parsed, "reasoning")
				r["effort"] = overrides.ReasoningEffort.Value
				applied["reasoningEffort"] = overrides.ReasoningEffort.Value
			}
		}
		if overrides.Verbosity.Set {
			if overrides.Verbosity.Null {
				if txt, ok := parsed["text"].(map[string]any); ok {
					delete(txt, "verbosity")
					if len(txt) == 0 {
						delete(parsed, "text")
					}
				}
				applied["verbosity"] = nil
			} else {
				txt := getNestedMap(parsed, "text")
				txt["verbosity"] = overrides.Verbosity.Value
				applied["verbosity"] = overrides.Verbosity.Value
			}
		}

	case DialectAnthropicMessages:
		if overrides.Model != "" {
			parsed["model"] = overrides.Model
			applied["model"] = overrides.Model
		}
		if overrides.MaxTokens != nil {
			parsed["max_tokens"] = *overrides.MaxTokens
			applied["maxTokens"] = *overrides.MaxTokens
			applied["maxTokensField"] = "max_tokens"
		}
		if overrides.ThinkingBudget.Set {
			if overrides.ThinkingBudget.Null || overrides.ThinkingBudget.Value == 0 {
				delete(parsed, "thinking")
				applied["thinkingBudget"] = nil
			} else {
				if curMax, ok := parsed["max_tokens"].(float64); ok && int(curMax) <= overrides.ThinkingBudget.Value {
					return urlPath, body, nil, fmt.Errorf("anthropic thinking.budget_tokens (%d) must be less than max_tokens (%d)", overrides.ThinkingBudget.Value, int(curMax))
				}
				parsed["thinking"] = map[string]any{
					"type":          "enabled",
					"budget_tokens": overrides.ThinkingBudget.Value,
				}
				applied["thinkingBudget"] = overrides.ThinkingBudget.Value
			}
		}
		// Critical safety guard: after checking thinking updates, if anthropic-version >= "2026-10-21"
		// or thinking.type == "enabled", do NOT inject temperature, top_p, or top_k (strip only if explicitly null).
		strictSampling := isAnthropicStrictSampling(headers, parsed)
		if overrides.Temperature.Set {
			if overrides.Temperature.Null {
				delete(parsed, "temperature")
				applied["temperature"] = nil
			} else if !strictSampling {
				parsed["temperature"] = overrides.Temperature.Value
				applied["temperature"] = overrides.Temperature.Value
			}
		}
		if overrides.TopP.Set {
			if overrides.TopP.Null {
				delete(parsed, "top_p")
				applied["topP"] = nil
			} else if !strictSampling {
				parsed["top_p"] = overrides.TopP.Value
				applied["topP"] = overrides.TopP.Value
			}
		}
		if overrides.ReasoningEffort.Set {
			if overrides.ReasoningEffort.Null {
				if oc, ok := parsed["output_config"].(map[string]any); ok {
					delete(oc, "effort")
					if len(oc) == 0 {
						delete(parsed, "output_config")
					}
				}
				applied["reasoningEffort"] = nil
			} else {
				oc := getNestedMap(parsed, "output_config")
				oc["effort"] = overrides.ReasoningEffort.Value
				applied["reasoningEffort"] = overrides.ReasoningEffort.Value
			}
		}
		if overrides.StopSequences.Set {
			if overrides.StopSequences.Null {
				delete(parsed, "stop_sequences")
				applied["stopSequences"] = nil
			} else {
				parsed["stop_sequences"] = overrides.StopSequences.Value
				applied["stopSequences"] = overrides.StopSequences.Value
			}
		}

	case DialectGeminiGenerate:
		if overrides.Model != "" && geminiModelPathRE.MatchString(urlPath) {
			newURLPath = geminiModelPathRE.ReplaceAllString(urlPath, "${1}"+overrides.Model+"${3}")
			applied["model"] = overrides.Model
		}
		genCfg := getNestedMap(parsed, "generationConfig")
		if overrides.Temperature.Set {
			if overrides.Temperature.Null {
				delete(genCfg, "temperature")
				applied["temperature"] = nil
			} else {
				genCfg["temperature"] = overrides.Temperature.Value
				applied["temperature"] = overrides.Temperature.Value
			}
		}
		if overrides.TopP.Set {
			if overrides.TopP.Null {
				delete(genCfg, "topP")
				applied["topP"] = nil
			} else {
				genCfg["topP"] = overrides.TopP.Value
				applied["topP"] = overrides.TopP.Value
			}
		}
		if overrides.MaxTokens != nil {
			genCfg["maxOutputTokens"] = *overrides.MaxTokens
			applied["maxTokens"] = *overrides.MaxTokens
			applied["maxTokensField"] = "generationConfig.maxOutputTokens"
		}
		if overrides.StopSequences.Set {
			if overrides.StopSequences.Null {
				delete(genCfg, "stopSequences")
				applied["stopSequences"] = nil
			} else {
				genCfg["stopSequences"] = overrides.StopSequences.Value
				applied["stopSequences"] = overrides.StopSequences.Value
			}
		}
		if overrides.ThinkingBudget.Set {
			if overrides.ThinkingBudget.Null {
				if tc, ok := genCfg["thinkingConfig"].(map[string]any); ok {
					delete(tc, "thinkingBudget")
					if len(tc) == 0 {
						delete(genCfg, "thinkingConfig")
					}
				}
				applied["thinkingBudget"] = nil
			} else {
				tc := getNestedMap(genCfg, "thinkingConfig")
				tc["thinkingBudget"] = overrides.ThinkingBudget.Value
				applied["thinkingBudget"] = overrides.ThinkingBudget.Value
			}
		}
		if len(genCfg) == 0 {
			delete(parsed, "generationConfig")
		}
	}

	if len(applied) == 0 {
		return newURLPath, body, nil, nil
	}

	applied["dialect"] = string(dialect)
	newBody, err := json.Marshal(parsed)
	if err != nil {
		return urlPath, body, nil, err
	}
	return newURLPath, newBody, applied, nil
}
