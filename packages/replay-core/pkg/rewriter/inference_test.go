package rewriter_test

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"testing"

	"aerograph.dev/replay-core/pkg/core"
	"aerograph.dev/replay-core/pkg/interceptor"
	"aerograph.dev/replay-core/pkg/rewriter"
)

func intPtr(v int) *int { return &v }

func TestDetectDialect_HostAgnostic(t *testing.T) {
	// 1. Custom localhost gateway with messages array -> openai_chat
	d := rewriter.DetectDialect(http.Header{}, "/proxy/v1/llm", map[string]any{"messages": []any{}})
	if d != rewriter.DialectOpenAIChat {
		t.Fatalf("expected openai_chat, got %s", d)
	}
	// 2. Anthropic header wins regardless of host
	h := http.Header{}
	h.Set("anthropic-version", "2026-10-21")
	d = rewriter.DetectDialect(h, "/custom/gateway", map[string]any{"messages": []any{}})
	if d != rewriter.DialectAnthropicMessages {
		t.Fatalf("expected anthropic_messages, got %s", d)
	}
	// 3. Gemini header wins regardless of host
	hg := http.Header{}
	hg.Set("x-goog-api-key", "test-key")
	d = rewriter.DetectDialect(hg, "/custom/gemini", map[string]any{})
	if d != rewriter.DialectGeminiGenerate {
		t.Fatalf("expected gemini_generate, got %s", d)
	}
	// 4. OpenAI Responses body shape (input without messages)
	d = rewriter.DetectDialect(http.Header{}, "/gateway/api", map[string]any{"input": "hello"})
	if d != rewriter.DialectOpenAIResponses {
		t.Fatalf("expected openai_responses, got %s", d)
	}
	// 5. Non-LLM tool HTTP request -> unknown
	d = rewriter.DetectDialect(http.Header{}, "/api/v1/weather", map[string]any{"city": "NYC"})
	if d != rewriter.DialectUnknown {
		t.Fatalf("expected unknown, got %s", d)
	}
}

func TestRewriteInferenceParams_OpenAIChatMirroringAndOpenRouter(t *testing.T) {
	// Parent uses max_completion_tokens on a custom localhost OpenRouter-like URL
	body := []byte(`{"model":"openai/gpt-5","max_completion_tokens":1024,"temperature":0.9,"messages":[{"role":"user","content":"hi"}]}`)
	req, _ := http.NewRequest("POST", "http://localhost:4000/api/v1/chat/completions", bytes.NewReader(body))

	var ovr rewriter.InferenceOverrides
	if err := json.Unmarshal([]byte(`{"model":"google/gemini-3.5-flash-lite","maxTokens":2048,"temperature":null,"reasoningEffort":"low"}`), &ovr); err != nil {
		t.Fatalf("unmarshal overrides: %v", err)
	}

	_, newBody, applied, err := rewriter.RewriteInferenceParams(req, body, ovr)
	if err != nil {
		t.Fatalf("rewrite failed: %v", err)
	}
	var out map[string]any
	if err := json.Unmarshal(newBody, &out); err != nil {
		t.Fatalf("unmarshal newBody: %v", err)
	}
	if out["model"] != "google/gemini-3.5-flash-lite" {
		t.Fatalf("expected swapped model, got %v", out["model"])
	}
	if out["max_completion_tokens"] != float64(2048) {
		t.Fatalf("expected mirrored max_completion_tokens=2048, got %v", out["max_completion_tokens"])
	}
	if _, exists := out["max_tokens"]; exists {
		t.Fatalf("must NOT add max_tokens when parent used max_completion_tokens")
	}
	if _, exists := out["temperature"]; exists {
		t.Fatalf("expected temperature stripped when override is null")
	}
	if out["reasoning_effort"] != "low" {
		t.Fatalf("expected reasoning_effort=low, got %v", out["reasoning_effort"])
	}
	if applied["maxTokensField"] != "max_completion_tokens" {
		t.Fatalf("expected applied maxTokensField=max_completion_tokens, got %v", applied["maxTokensField"])
	}
}

func TestRewriteInferenceParams_OpenAIResponses(t *testing.T) {
	body := []byte(`{"model":"gpt-5","input":"Summarize this","max_output_tokens":512}`)
	req, _ := http.NewRequest("POST", "https://custom.gateway.internal/v1/responses", bytes.NewReader(body))

	var ovr rewriter.InferenceOverrides
	json.Unmarshal([]byte(`{"maxTokens":1024,"reasoningEffort":"high","verbosity":"low"}`), &ovr) //nolint:errcheck

	_, newBody, _, err := rewriter.RewriteInferenceParams(req, body, ovr)
	if err != nil {
		t.Fatalf("rewrite failed: %v", err)
	}
	var out map[string]any
	json.Unmarshal(newBody, &out) //nolint:errcheck
	if out["max_output_tokens"] != float64(1024) {
		t.Fatalf("expected max_output_tokens=1024, got %v", out["max_output_tokens"])
	}
	if out["reasoning"].(map[string]any)["effort"] != "high" {
		t.Fatalf("expected reasoning.effort=high, got %v", out["reasoning"])
	}
	if out["text"].(map[string]any)["verbosity"] != "low" {
		t.Fatalf("expected text.verbosity=low, got %v", out["text"])
	}
}

func TestRewriteInferenceParams_AnthropicSafetyGuardAndThinkingBudget(t *testing.T) {
	body := []byte(`{"model":"claude-sonnet-4","max_tokens":4096,"messages":[{"role":"user","content":"think"}]}`)
	req, _ := http.NewRequest("POST", "https://proxy.corp.local/v1/messages", bytes.NewReader(body))
	req.Header.Set("anthropic-version", "2026-10-21")

	var ovr rewriter.InferenceOverrides
	json.Unmarshal([]byte(`{"temperature":0.7,"topP":0.9,"thinkingBudget":1024,"reasoningEffort":"medium"}`), &ovr) //nolint:errcheck

	_, newBody, _, err := rewriter.RewriteInferenceParams(req, body, ovr)
	if err != nil {
		t.Fatalf("rewrite failed: %v", err)
	}
	var out map[string]any
	json.Unmarshal(newBody, &out) //nolint:errcheck
	if _, exists := out["temperature"]; exists {
		t.Fatalf("CRITICAL: temperature MUST NOT be injected when anthropic-version >= 2026-10-21")
	}
	if _, exists := out["top_p"]; exists {
		t.Fatalf("CRITICAL: top_p MUST NOT be injected when anthropic-version >= 2026-10-21")
	}
	thinking := out["thinking"].(map[string]any)
	if thinking["type"] != "enabled" || thinking["budget_tokens"] != float64(1024) {
		t.Fatalf("unexpected thinking block: %v", thinking)
	}
	if out["output_config"].(map[string]any)["effort"] != "medium" {
		t.Fatalf("unexpected output_config: %v", out["output_config"])
	}

	// Also verify validation when thinkingBudget >= max_tokens
	var badOvr rewriter.InferenceOverrides
	json.Unmarshal([]byte(`{"thinkingBudget":8192}`), &badOvr) //nolint:errcheck
	if _, _, _, err := rewriter.RewriteInferenceParams(req, body, badOvr); err == nil {
		t.Fatalf("expected validation error when thinking.budget_tokens >= max_tokens")
	}
}

func TestRewriteInferenceParams_GeminiModelPathAndPreserveFields(t *testing.T) {
	body := []byte(`{"systemInstruction":{"parts":[{"text":"Be brief"}]},"tools":[{"functionDeclarations":[]}],"contents":[{"role":"user","parts":[{"text":"Hi","thoughtSignature":"sig_123"}]}],"generationConfig":{"maxOutputTokens":256}}`)
	req, _ := http.NewRequest("POST", "https://gateway.local/v1beta/models/gemini-2.5-pro:generateContent", bytes.NewReader(body))
	req.Header.Set("x-goog-api-key", "secret")

	var ovr rewriter.InferenceOverrides
	json.Unmarshal([]byte(`{"model":"gemini-3.5-flash-lite","maxTokens":512,"temperature":0.2,"thinkingBudget":128}`), &ovr) //nolint:errcheck

	newPath, newBody, _, err := rewriter.RewriteInferenceParams(req, body, ovr)
	if err != nil {
		t.Fatalf("rewrite failed: %v", err)
	}
	if newPath != "/v1beta/models/gemini-3.5-flash-lite:generateContent" {
		t.Fatalf("expected rewritten Gemini model path, got %s", newPath)
	}
	raw := string(newBody)
	if !strings.Contains(raw, "thoughtSignature") || !strings.Contains(raw, "systemInstruction") || !strings.Contains(raw, "functionDeclarations") {
		t.Fatalf("Gemini systemInstruction/tools/thoughtSignature must be preserved: %s", raw)
	}
	var out map[string]any
	json.Unmarshal(newBody, &out) //nolint:errcheck
	genCfg := out["generationConfig"].(map[string]any)
	if genCfg["maxOutputTokens"] != float64(512) || genCfg["temperature"] != float64(0.2) {
		t.Fatalf("unexpected generationConfig: %v", genCfg)
	}
	if genCfg["thinkingConfig"].(map[string]any)["thinkingBudget"] != float64(128) {
		t.Fatalf("unexpected thinkingConfig: %v", genCfg["thinkingConfig"])
	}
}

func TestInferenceScope_NodeOnlyVsDownstream_SkipsToolHTTP(t *testing.T) {
	runCase := func(scope string) []string {
		var seenModels []string
		run := &core.Run{RunID: "scope-" + scope, Steps: []core.Step{}}
		inter := interceptor.NewHTTPInterceptor(interceptor.ModeReplay, nil, run)
		inter.Fallback = true
		inter.OverrideConfig = &interceptor.OverrideConfig{
			ForkFromSpanId: "sp_fork",
			InferenceOverrides: &rewriter.InferenceOverrides{
				Model: "swapped-model",
				Scope: scope,
			},
		}
		inter.Transport = &funcRT{fn: func(r *http.Request) (*http.Response, error) {
			b, _ := io.ReadAll(r.Body)
			if strings.Contains(r.URL.Path, "chat/completions") {
				var m map[string]any
				json.Unmarshal(b, &m) //nolint:errcheck
				seenModels = append(seenModels, m["model"].(string))
			} else {
				// Tool HTTP call must stay untouched
				if string(b) != `{"city":"Goa"}` {
					t.Fatalf("non-LLM tool HTTP call was mutated: %s", string(b))
				}
			}
			return &http.Response{
				StatusCode: 200,
				Status:     "200 OK",
				Body:       io.NopCloser(bytes.NewBufferString(`{"ok":true}`)),
				Header:     make(http.Header),
			}, nil
		}}

		// 1. Forked LLM request
		r1, _ := http.NewRequest("POST", "https://openrouter.ai/api/v1/chat/completions", bytes.NewBufferString(`{"model":"parent-model","messages":[{"role":"user","content":"1"}]}`))
		r1.Header.Set("X-AeroGraph-Span-Id", "sp_fork")
		r1.Header.Set("X-AeroGraph-Branch-Id", "root")
		inter.RoundTrip(r1) //nolint:errcheck

		// 2. Non-LLM tool HTTP request
		rt, _ := http.NewRequest("POST", "https://api.weather.local/forecast", bytes.NewBufferString(`{"city":"Goa"}`))
		rt.Header.Set("X-AeroGraph-Branch-Id", "root")
		inter.RoundTrip(rt) //nolint:errcheck

		// 3. Downstream LLM request on same diverged branch
		r2, _ := http.NewRequest("POST", "https://openrouter.ai/api/v1/chat/completions", bytes.NewBufferString(`{"model":"parent-model","messages":[{"role":"user","content":"2"}]}`))
		r2.Header.Set("X-AeroGraph-Span-Id", "sp_next")
		r2.Header.Set("X-AeroGraph-Branch-Id", "root")
		inter.RoundTrip(r2) //nolint:errcheck

		return seenModels
	}

	nodeOnly := runCase("node_only")
	if len(nodeOnly) != 2 || nodeOnly[0] != "swapped-model" || nodeOnly[1] != "parent-model" {
		t.Fatalf("node_only scope mismatch: got %v", nodeOnly)
	}

	downstream := runCase("node_and_downstream")
	if len(downstream) != 2 || downstream[0] != "swapped-model" || downstream[1] != "swapped-model" {
		t.Fatalf("node_and_downstream scope mismatch: got %v", downstream)
	}
}

func TestRewriteInferenceParams_OpenAICompatSkipsVerbosity(t *testing.T) {
	body := []byte(`{"model":"gemini-2.5-flash","messages":[{"role":"user","content":"hi"}]}`)
	req, _ := http.NewRequest("POST", "https://any-gateway.local/v1beta/openai/chat/completions", bytes.NewReader(body))

	var ovr rewriter.InferenceOverrides
	json.Unmarshal([]byte(`{"temperature":0.2,"verbosity":"low"}`), &ovr) //nolint:errcheck

	_, newBody, _, err := rewriter.RewriteInferenceParams(req, body, ovr)
	if err != nil {
		t.Fatalf("rewrite failed: %v", err)
	}
	var out map[string]any
	json.Unmarshal(newBody, &out) //nolint:errcheck
	if _, exists := out["verbosity"]; exists {
		t.Fatalf("must NOT inject verbosity on /openai/ compat endpoint when absent from parent body")
	}
	if out["temperature"] != float64(0.2) {
		t.Fatalf("expected temperature=0.2, got %v", out["temperature"])
	}
}

type funcRT struct {
	fn func(*http.Request) (*http.Response, error)
}

func (f *funcRT) RoundTrip(r *http.Request) (*http.Response, error) {
	return f.fn(r)
}
