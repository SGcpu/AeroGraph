package interceptor_test

import (
	"bytes"
	"crypto/rand"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"aerograph.dev/replay-core/pkg/core"
	"aerograph.dev/replay-core/pkg/interceptor"
	"aerograph.dev/replay-core/pkg/rewriter"
)

// ─── Hashed Matcher Unit Tests (T002 / T003) ──────────────────────────────────

func TestRequestKeyDeterministic(t *testing.T) {
	key1 := interceptor.RequestKey("GET", "https://api.example.com/v1/chat", []byte(`{"model":"gpt-4"}`))
	key2 := interceptor.RequestKey("GET", "https://api.example.com/v1/chat", []byte(`{"model":"gpt-4"}`))
	if key1 != key2 {
		t.Fatalf("RequestKey is not deterministic: %s != %s", key1, key2)
	}
}

func TestRequestKeyMethodNormalization(t *testing.T) {
	keyLower := interceptor.RequestKey("post", "https://api.example.com/v1/chat", nil)
	keyUpper := interceptor.RequestKey("POST", "https://api.example.com/v1/chat", nil)
	if keyLower != keyUpper {
		t.Fatalf("RequestKey should normalize method case: %s != %s", keyLower, keyUpper)
	}
}

func TestRequestKeyEmptyBody(t *testing.T) {
	keyNil := interceptor.RequestKey("GET", "https://example.com/", nil)
	keyEmpty := interceptor.RequestKey("GET", "https://example.com/", []byte{})
	if keyNil != keyEmpty {
		t.Fatalf("nil and empty body should produce same key: %s != %s", keyNil, keyEmpty)
	}
}

func TestRequestKeyDifferentBodies(t *testing.T) {
	key1 := interceptor.RequestKey("POST", "https://example.com/api", []byte(`{"a":1}`))
	key2 := interceptor.RequestKey("POST", "https://example.com/api", []byte(`{"a":2}`))
	if key1 == key2 {
		t.Fatal("Different bodies should produce different keys")
	}
}

func TestRequestKeyURLNormalization(t *testing.T) {
	// URL with ignored query params should produce same key
	key1 := interceptor.NormalizeURLForKey("https://api.example.com/v1?key=abc&timestamp=1234", []string{"timestamp"})
	key2 := interceptor.NormalizeURLForKey("https://api.example.com/v1?key=abc&timestamp=9999", []string{"timestamp"})
	if key1 != key2 {
		t.Fatalf("Ignored query params should not affect normalized URL: %s != %s", key1, key2)
	}
}

func TestRequestKeyURLQuerySortedDeterministic(t *testing.T) {
	// Same params different order should produce same normalized URL
	url1 := interceptor.NormalizeURLForKey("https://api.example.com/v1?b=2&a=1", nil)
	url2 := interceptor.NormalizeURLForKey("https://api.example.com/v1?a=1&b=2", nil)
	if url1 != url2 {
		t.Fatalf("Query param order should not matter: %s != %s", url1, url2)
	}
}

func TestRequestKeyLargeBody(t *testing.T) {
	// 1MB body
	largeBody := make([]byte, 1024*1024)
	rand.Read(largeBody) //nolint:errcheck
	key1 := interceptor.RequestKey("POST", "https://example.com/upload", largeBody)
	key2 := interceptor.RequestKey("POST", "https://example.com/upload", largeBody)
	if key1 != key2 {
		t.Fatal("Large body key should be deterministic")
	}
}

// ─── Hashed Index O(1) Lookup Tests ──────────────────────────────────────────

func makeTestRun(steps int) *core.Run {
	run := &core.Run{RunID: "test-run-001", Steps: make([]core.Step, steps)}
	for i := range run.Steps {
		run.Steps[i] = core.Step{
			Type: core.StepTypeHTTP,
			Request: &core.HTTPRequest{
				Method: "POST",
				URL:    fmt.Sprintf("https://api.example.com/step/%d", i),
				Body:   []byte(fmt.Sprintf(`{"step":%d}`, i)),
			},
			Response: &core.HTTPResponse{
				Status:     "200 OK",
				StatusCode: 200,
				Headers:    http.Header{"Content-Type": []string{"application/json"}},
				Body:       []byte(fmt.Sprintf(`{"result":%d}`, i)),
			},
		}
	}
	return run
}

func TestHashedMatcherReplayHit(t *testing.T) {
	run := makeTestRun(10)
	inter := interceptor.NewHTTPInterceptor(interceptor.ModeReplay, nil, run)

	// Request that matches step 5
	step5 := run.Steps[5].Request
	req, _ := http.NewRequest(step5.Method, step5.URL, bytes.NewReader(step5.Body))

	resp, err := inter.RoundTrip(req)
	if err != nil {
		t.Fatalf("Expected cache hit, got error: %v", err)
	}
	if resp.StatusCode != 200 {
		t.Fatalf("Expected 200, got %d", resp.StatusCode)
	}
}

func TestHashedMatcherReplayMiss(t *testing.T) {
	run := makeTestRun(5)
	inter := interceptor.NewHTTPInterceptor(interceptor.ModeReplay, nil, run)

	req, _ := http.NewRequest("POST", "https://api.example.com/NOT_RECORDED", bytes.NewReader([]byte(`{"x":99}`)))
	_, err := inter.RoundTrip(req)
	if err == nil {
		t.Fatal("Expected error for cache miss (no fallback), got nil")
	}
	if !strings.Contains(err.Error(), "no matching recorded step") {
		t.Fatalf("Unexpected error message: %v", err)
	}
}

func TestHashedMatcherDuplicateRequests(t *testing.T) {
	// Same request recorded twice — should match first, then second
	run := &core.Run{RunID: "dup-run", Steps: []core.Step{
		{
			Type:     core.StepTypeHTTP,
			Request:  &core.HTTPRequest{Method: "GET", URL: "https://api.example.com/ping", Body: nil},
			Response: &core.HTTPResponse{Status: "200 OK", StatusCode: 200, Body: []byte("pong-1")},
		},
		{
			Type:     core.StepTypeHTTP,
			Request:  &core.HTTPRequest{Method: "GET", URL: "https://api.example.com/ping", Body: nil},
			Response: &core.HTTPResponse{Status: "200 OK", StatusCode: 200, Body: []byte("pong-2")},
		},
	}}

	inter := interceptor.NewHTTPInterceptor(interceptor.ModeReplay, nil, run)

	req1, _ := http.NewRequest("GET", "https://api.example.com/ping", nil)
	resp1, err := inter.RoundTrip(req1)
	if err != nil {
		t.Fatalf("First request failed: %v", err)
	}
	body1, _ := io.ReadAll(resp1.Body)

	req2, _ := http.NewRequest("GET", "https://api.example.com/ping", nil)
	resp2, err := inter.RoundTrip(req2)
	if err != nil {
		t.Fatalf("Second request failed: %v", err)
	}
	body2, _ := io.ReadAll(resp2.Body)

	if string(body1) == string(body2) {
		t.Fatal("Duplicate requests should return different (FIFO) recorded responses")
	}
}

// ─── Record Mode Tests ────────────────────────────────────────────────────────

func TestRecordCapturesStep(t *testing.T) {
	// Set up a test server
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(200)
		w.Write([]byte(`{"ok":true}`)) //nolint:errcheck
	}))
	defer server.Close()

	run := &core.Run{RunID: "rec-001", Steps: []core.Step{}}
	inter := interceptor.NewHTTPInterceptor(interceptor.ModeRecord, nil, run)

	req, _ := http.NewRequest("POST", server.URL+"/api", bytes.NewReader([]byte(`{"test":1}`)))
	resp, err := inter.RoundTrip(req)
	if err != nil {
		t.Fatalf("Record failed: %v", err)
	}
	resp.Body.Close()

	if len(run.Steps) != 1 {
		t.Fatalf("Expected 1 recorded step, got %d", len(run.Steps))
	}
	step := run.Steps[0]
	if step.Response.RequestKey == "" {
		t.Fatal("RequestKey should be set on recorded step")
	}
}

// ─── Streaming Round-Trip Tests (T014) ────────────────────────────────────────

func TestStreamingResponsePreserved(t *testing.T) {
	// Server that returns chunked/SSE response
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		w.Header().Set("Cache-Control", "no-cache")
		flusher, ok := w.(http.Flusher)
		if !ok {
			t.Error("ResponseWriter doesn't support flushing")
			return
		}
		for i := 0; i < 5; i++ {
			fmt.Fprintf(w, "data: chunk-%d\n\n", i)
			flusher.Flush()
			time.Sleep(5 * time.Millisecond)
		}
	}))
	defer server.Close()

	run := &core.Run{RunID: "stream-001", Steps: []core.Step{}}
	recInter := interceptor.NewHTTPInterceptor(interceptor.ModeRecord, nil, run)

	req, _ := http.NewRequest("GET", server.URL+"/stream", nil)
	resp, err := recInter.RoundTrip(req)
	if err != nil {
		t.Fatalf("Record streaming failed: %v", err)
	}
	body, _ := io.ReadAll(resp.Body)
	resp.Body.Close()

	if len(run.Steps) != 1 {
		t.Fatalf("Expected 1 step, got %d", len(run.Steps))
	}

	step := run.Steps[0]
	if !strings.Contains(string(body), "chunk-") {
		t.Fatalf("Expected streaming body chunks, got: %s", string(body))
	}

	// StreamingPreserved may be true if we got multiple chunks
	t.Logf("StreamingPreserved: %v, Chunks: %d, Body len: %d",
		step.Response.StreamingPreserved, len(step.Response.Chunks), len(step.Response.Body))
}

func TestStreamingPreservedFlagInAnnotation(t *testing.T) {
	run := &core.Run{RunID: "ann-001", Steps: []core.Step{
		{
			Type: core.StepTypeHTTP,
			Request: &core.HTTPRequest{
				Method: "GET",
				URL:    "https://api.example.com/stream",
				Body:   nil,
			},
			Response: &core.HTTPResponse{
				Status:             "200 OK",
				StatusCode:         200,
				Body:               []byte("data: chunk-0\n\ndata: chunk-1\n\n"),
				Chunks:             [][]byte{[]byte("data: chunk-0\n\n"), []byte("data: chunk-1\n\n")},
				StreamingPreserved: true,
			},
		},
	}}

	inter := interceptor.NewHTTPInterceptor(interceptor.ModeReplay, nil, run)
	req, _ := http.NewRequest("GET", "https://api.example.com/stream", nil)
	resp, err := inter.RoundTrip(req)
	if err != nil {
		t.Fatalf("Replay streaming failed: %v", err)
	}

	body, _ := io.ReadAll(resp.Body)
	resp.Body.Close()

	if !strings.Contains(string(body), "chunk-") {
		t.Fatalf("Expected streamed chunks in body, got: %s", string(body))
	}

	// Annotation log should have streamingPreserved: true
	logData := inter.WriteAnnotationLog()
	if !strings.Contains(string(logData), `"streamingPreserved":true`) {
		t.Fatalf("Annotation log missing streamingPreserved=true: %s", string(logData))
	}
}

func TestRewriteRequestBodyPrompt_Messages(t *testing.T) {
	origJSON := `{"messages":[{"role":"user","content":"Provide a concise 2-sentence summary."}],"model":"openrouter/free"}`
	rewritten, ok := interceptor.RewriteRequestBodyPrompt([]byte(origJSON), "Provide a concise 2-sentence summary.", "Provide a concise 3-sentence summary.")
	if !ok {
		t.Fatalf("Expected rewrite to succeed")
	}

	var parsed map[string]any
	if err := json.Unmarshal(rewritten, &parsed); err != nil {
		t.Fatalf("Failed to parse rewritten JSON: %v", err)
	}
	msgs := parsed["messages"].([]any)
	firstMsg := msgs[0].(map[string]any)
	if firstMsg["content"] != "Provide a concise 3-sentence summary." {
		t.Fatalf("Expected content 'Provide a concise 3-sentence summary.', got: %v", firstMsg["content"])
	}
}

func TestRewriteRequestBodyPrompt_StripRolePrefix(t *testing.T) {
	origJSON := `{"messages":[{"role":"user","content":"Synthesize findings into briefing"}],"model":"openrouter/free"}`
	rewritten, ok := interceptor.RewriteRequestBodyPrompt([]byte(origJSON), "human: Synthesize findings into briefing", "human: Detailed 5-page report")
	if !ok {
		t.Fatalf("Expected rewrite to succeed")
	}

	var parsed map[string]any
	if err := json.Unmarshal(rewritten, &parsed); err != nil {
		t.Fatalf("Failed to parse rewritten JSON: %v", err)
	}
	msgs := parsed["messages"].([]any)
	firstMsg := msgs[0].(map[string]any)
	if firstMsg["content"] != "Detailed 5-page report" {
		t.Fatalf("Expected 'Detailed 5-page report' with role stripped, got: %v", firstMsg["content"])
	}
}

func TestReplayPromptOverrideExecution(t *testing.T) {
	// A mock round tripper to capture outbound request
	var capturedReqBody []byte
	mockTransport := &mockRoundTripper{
		roundTripFunc: func(r *http.Request) (*http.Response, error) {
			b, _ := io.ReadAll(r.Body)
			capturedReqBody = b
			return &http.Response{
				StatusCode: 200,
				Status:     "200 OK",
				Body:       io.NopCloser(bytes.NewBufferString(`{"choices":[{"message":{"content":"Here is the 3-sentence summary."}}]}`)),
				Header:     make(http.Header),
			}, nil
		},
	}

	run := &core.Run{RunID: "ovr-001", Steps: []core.Step{}}
	inter := interceptor.NewHTTPInterceptor(interceptor.ModeReplay, nil, run)
	inter.Transport = mockTransport
	inter.Fallback = true
	inter.OverrideConfig = &interceptor.OverrideConfig{
		ForkFromSpanId:     "s_synth",
		OriginalPromptText: "Provide a concise 2-sentence summary.",
		PromptText:         "Provide a concise 3-sentence summary.",
	}

	reqBody := `{"messages":[{"role":"user","content":"Provide a concise 2-sentence summary."}],"model":"openrouter/free"}`
	req, _ := http.NewRequest("POST", "https://openrouter.ai/api/v1/chat/completions", bytes.NewBufferString(reqBody))
	req.Header.Set("X-AeroGraph-Span-Id", "s_synth")

	resp, err := inter.RoundTrip(req)
	if err != nil {
		t.Fatalf("RoundTrip failed: %v", err)
	}
	resp.Body.Close()

	// Verify that the captured request body sent to the transport had the rewritten prompt
	if !strings.Contains(string(capturedReqBody), "Provide a concise 3-sentence summary.") {
		t.Fatalf("Expected outbound body to contain rewritten prompt, got: %s", string(capturedReqBody))
	}

	// Verify that the annotation log marked the span as overridden
	logData := inter.WriteAnnotationLog()
	if !strings.Contains(string(logData), `"overridden":true`) {
		t.Fatalf("Annotation log missing overridden=true: %s", string(logData))
	}
}

type mockRoundTripper struct {
	roundTripFunc func(*http.Request) (*http.Response, error)
}

func (m *mockRoundTripper) RoundTrip(r *http.Request) (*http.Response, error) {
	return m.roundTripFunc(r)
}


// ─── Benchmark: p95 lookup latency (T005) ────────────────────────────────────

// BenchmarkHashedMatcherLookup200 benchmarks O(1) lookup at 200 steps.
func BenchmarkHashedMatcherLookup200(b *testing.B) {
	benchmarkLookup(b, 200)
}

// BenchmarkHashedMatcherLookup500 benchmarks at 500 steps.
func BenchmarkHashedMatcherLookup500(b *testing.B) {
	benchmarkLookup(b, 500)
}

// BenchmarkHashedMatcherLookup1000 benchmarks at 1000 steps.
func BenchmarkHashedMatcherLookup1000(b *testing.B) {
	benchmarkLookup(b, 1000)
}

func benchmarkLookup(b *testing.B, stepCount int) {
	b.Helper()
	run := makeTestRun(stepCount)
	inter := interceptor.NewHTTPInterceptor(interceptor.ModeReplay, nil, run)

	// Pre-warm index by doing one lookup
	firstStep := run.Steps[0].Request
	warmReq, _ := http.NewRequest(firstStep.Method, firstStep.URL, bytes.NewReader(firstStep.Body))
	inter.RoundTrip(warmReq) //nolint:errcheck

	// Build fresh interceptor for benchmarking (avoid used-step pollution)
	run2 := makeTestRun(stepCount)
	inter2 := interceptor.NewHTTPInterceptor(interceptor.ModeReplay, nil, run2)

	// Pick the last step as the target (worst case for linear scan, same for hash)
	targetStep := run2.Steps[stepCount-1].Request

	b.ResetTimer()
	b.ReportAllocs()

	for i := 0; i < b.N; i++ {
		// Build new run each time so we don't exhaust usedSteps
		r := makeTestRun(stepCount)
		in := interceptor.NewHTTPInterceptor(interceptor.ModeReplay, nil, r)
		_ = in // force index build on first RoundTrip

		req, _ := http.NewRequest(targetStep.Method, targetStep.URL, bytes.NewReader(targetStep.Body))
		_, err := in.RoundTrip(req)
		if err != nil {
			b.Fatalf("Lookup failed: %v", err)
		}
	}

	b.StopTimer()
	_ = inter2
}

// ─── Tests for Audit Hardening Fixes ──────────────────────────────────────────

func TestChunkedReplayReader_DiscreteChunkBoundaries(t *testing.T) {
	chunks := [][]byte{
		[]byte("event: message\ndata: hello\n\n"),
		[]byte("event: message\ndata: world\n\n"),
		[]byte("event: done\ndata: [DONE]\n\n"),
	}

	reader := interceptor.NewChunkedReplayReader(chunks, nil, false)
	defer reader.Close()

	// Read buffer is deliberately larger than all chunks combined (1024 bytes)
	buf := make([]byte, 1024)

	// Call 1: Must return ONLY chunk 1, not all chunks concatenated
	n1, err := reader.Read(buf)
	if err != nil {
		t.Fatalf("First read failed: %v", err)
	}
	if string(buf[:n1]) != string(chunks[0]) {
		t.Fatalf("Expected chunk 0 '%s', got '%s'", string(chunks[0]), string(buf[:n1]))
	}

	// Call 2: Must return chunk 2
	n2, err := reader.Read(buf)
	if err != nil {
		t.Fatalf("Second read failed: %v", err)
	}
	if string(buf[:n2]) != string(chunks[1]) {
		t.Fatalf("Expected chunk 1 '%s', got '%s'", string(chunks[1]), string(buf[:n2]))
	}

	// Call 3: Must return chunk 3
	n3, err := reader.Read(buf)
	if err != nil {
		t.Fatalf("Third read failed: %v", err)
	}
	if string(buf[:n3]) != string(chunks[2]) {
		t.Fatalf("Expected chunk 2 '%s', got '%s'", string(chunks[2]), string(buf[:n3]))
	}

	// Call 4: Must return EOF
	n4, err := reader.Read(buf)
	if err != io.EOF || n4 != 0 {
		t.Fatalf("Expected EOF and 0 bytes, got err=%v, n=%d", err, n4)
	}
}

func TestChunkedReplayReader_RealtimePlaybackTiming(t *testing.T) {
	chunks := [][]byte{
		[]byte("chunk-0"),
		[]byte("chunk-1"),
		[]byte("chunk-2"),
	}
	delays := []int64{30, 20, 20} // delays[0] = 30ms is TTFT!

	// 1. Without realtime playback (default): must be instantaneous (< 15ms)
	startFast := time.Now()
	fastReader := interceptor.NewChunkedReplayReader(chunks, delays, false)
	_, _ = io.ReadAll(fastReader)
	fastDuration := time.Since(startFast)
	if fastDuration > 20*time.Millisecond {
		t.Fatalf("Default replay without realtime-playback took unexpectedly long: %v", fastDuration)
	}

	// 2. With realtime playback enabled: reading chunk 0 alone MUST sleep for TTFT (delays[0] >= 30ms)
	realtimeReader := interceptor.NewChunkedReplayReader(chunks, delays, true)
	firstBuf := make([]byte, 1024)
	startChunk0 := time.Now()
	n0, err := realtimeReader.Read(firstBuf)
	chunk0Duration := time.Since(startChunk0)
	if err != nil || n0 == 0 {
		t.Fatalf("Failed to read first chunk: %v", err)
	}
	if chunk0Duration < 25*time.Millisecond {
		t.Fatalf("Expected first chunk (TTFT) to sleep for delays[0] >= 30ms, but took %v", chunk0Duration)
	}

	// Read remaining chunks and verify total elapsed time reflects full sequence >= 70ms
	_, _ = io.ReadAll(realtimeReader)
	totalDuration := time.Since(startChunk0)
	if totalDuration < 60*time.Millisecond {
		t.Fatalf("Expected total replay duration >= 60ms, got: %v", totalDuration)
	}
}

func TestSecretRedaction_HeadersAndQueryParams(t *testing.T) {
	var receivedAuthHeader string
	var receivedAPIKeyHeader string
	var receivedQueryKey string

	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		receivedAuthHeader = r.Header.Get("Authorization")
		receivedAPIKeyHeader = r.Header.Get("X-Api-Key")
		receivedQueryKey = r.URL.Query().Get("key")
		w.Header().Set("Set-Cookie", "session=super-secret-auth-cookie")
		w.Header().Set("Server", "test-server")
		w.WriteHeader(200)
		w.Write([]byte(`{"status":"ok"}`)) //nolint:errcheck
	}))
	defer server.Close()

	run := &core.Run{RunID: "redact-001", Steps: []core.Step{}}
	inter := interceptor.NewHTTPInterceptor(interceptor.ModeRecord, nil, run)

	// Send request with sensitive secrets
	reqURL := fmt.Sprintf("%s/v1/chat?key=AIzaSySecretApiKey123&user=test", server.URL)
	req, _ := http.NewRequest("POST", reqURL, bytes.NewReader([]byte(`{"hello":1}`)))
	req.Header.Set("Authorization", "Bearer sk-live-secret-token")
	req.Header.Set("X-Api-Key", "sk-custom-secret-key")
	req.Header.Set("Date", "Mon, 02 Jan 2006 15:04:05 MST")

	resp, err := inter.RoundTrip(req)
	if err != nil {
		t.Fatalf("Record call failed: %v", err)
	}
	resp.Body.Close()

	// 1. Verify outbound request to upstream server had the REAL unredacted values
	if receivedAuthHeader != "Bearer sk-live-secret-token" {
		t.Fatalf("Upstream server did not receive original auth header: %s", receivedAuthHeader)
	}
	if receivedAPIKeyHeader != "sk-custom-secret-key" {
		t.Fatalf("Upstream server did not receive original X-Api-Key: %s", receivedAPIKeyHeader)
	}
	if receivedQueryKey != "AIzaSySecretApiKey123" {
		t.Fatalf("Upstream server did not receive original query key: %s", receivedQueryKey)
	}

	// 2. Verify stored cassette step was REDACTED on BOTH request and response
	if len(run.Steps) != 1 {
		t.Fatalf("Expected 1 step recorded, got %d", len(run.Steps))
	}
	step := run.Steps[0]

	// Request headers in cassette must be redacted or removed
	if step.Request.Headers.Get("Authorization") != "[REDACTED]" {
		t.Fatalf("Cassette Authorization header was not redacted: %v", step.Request.Headers.Get("Authorization"))
	}
	if step.Request.Headers.Get("X-Api-Key") != "[REDACTED]" {
		t.Fatalf("Cassette X-Api-Key header was not redacted: %v", step.Request.Headers.Get("X-Api-Key"))
	}
	if step.Request.Headers.Get("Date") != "" {
		t.Fatalf("Cassette should omit ignored Date header, got: %v", step.Request.Headers.Get("Date"))
	}

	// Response headers in cassette must also be redacted (Set-Cookie)
	if step.Response.Headers.Get("Set-Cookie") != "[REDACTED]" {
		t.Fatalf("Cassette response Set-Cookie header was not redacted: %v", step.Response.Headers.Get("Set-Cookie"))
	}

	// URL in cassette must have query secret redacted
	if strings.Contains(step.Request.URL, "AIzaSySecretApiKey123") {
		t.Fatalf("Cassette step stored raw API key in URL: %s", step.Request.URL)
	}
	if !strings.Contains(step.Request.URL, "key=%5BREDACTED%5D") && !strings.Contains(step.Request.URL, "key=[REDACTED]") {
		t.Fatalf("Cassette step URL missing [REDACTED] query param: %s", step.Request.URL)
	}
}

func TestReplayLiveBranches_PersistSteps(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(200)
		w.Write([]byte(`{"live_result":"fresh"}`)) //nolint:errcheck
	}))
	defer server.Close()

	// Initial run has only 1 step
	run := &core.Run{RunID: "fork-run-001", Steps: []core.Step{
		{
			Type: core.StepTypeHTTP,
			Request: &core.HTTPRequest{
				Method: "GET",
				URL:    server.URL + "/cached",
				Body:   nil,
			},
			Response: &core.HTTPResponse{
				Status:     "200 OK",
				StatusCode: 200,
				Body:       []byte(`{"cached":true}`),
			},
		},
	}}

	inter := interceptor.NewHTTPInterceptor(interceptor.ModeReplay, nil, run)
	inter.Fallback = true

	// 1. Request that hits cache: should NOT append new step
	reqCached, _ := http.NewRequest("GET", server.URL+"/cached", nil)
	respCached, err := inter.RoundTrip(reqCached)
	if err != nil {
		t.Fatalf("Cached request failed: %v", err)
	}
	respCached.Body.Close()

	if len(run.Steps) != 1 {
		t.Fatalf("Cache hit should not append step, expected 1, got %d", len(run.Steps))
	}

	// 2. Request that misses cache and falls back to live network: MUST append new step!
	reqMiss, _ := http.NewRequest("POST", server.URL+"/new-live-call", bytes.NewReader([]byte(`{"q":2}`)))
	respMiss, err := inter.RoundTrip(reqMiss)
	if err != nil {
		t.Fatalf("Fallback request failed: %v", err)
	}
	body, _ := io.ReadAll(respMiss.Body)
	respMiss.Body.Close()

	if string(body) != `{"live_result":"fresh"}` {
		t.Fatalf("Expected live response body, got: %s", string(body))
	}

	// Crucial check: Step must be appended to run.Steps so the fork has its own complete cassette!
	if len(run.Steps) != 2 {
		t.Fatalf("Critical 3 regression: Live fallback step was NOT appended to run.Steps! Got %d steps", len(run.Steps))
	}
	liveStep := run.Steps[1]
	if liveStep.Request.URL != server.URL+"/new-live-call" {
		t.Fatalf("Appended step has wrong URL: %s", liveStep.Request.URL)
	}
}

func TestStrictOverrideMatching_NoAccidentalHijack(t *testing.T) {
	run := &core.Run{RunID: "strict-ovr", Steps: []core.Step{}}
	inter := interceptor.NewHTTPInterceptor(interceptor.ModeRecord, nil, run)
	inter.OverrideConfig = &interceptor.OverrideConfig{
		ForkFromSpanId:     "target_span_15",
		OriginalPromptText: "Original prompt for step 15",
		PromptText:         "Rewritten prompt for step 15",
	}

	// An unrelated completions request at step 1 with span ID "span_1" and different prompt
	reqBody := `{"messages":[{"role":"user","content":"Initial prompt for step 1"}],"model":"openrouter/free"}`
	req, _ := http.NewRequest("POST", "https://openrouter.ai/api/v1/chat/completions", bytes.NewBufferString(reqBody))
	req.Header.Set("X-AeroGraph-Span-Id", "span_1")

	// Verify RewriteRequestBodyPrompt is not triggered
	mockTransport := &mockRoundTripper{
		roundTripFunc: func(r *http.Request) (*http.Response, error) {
			b, _ := io.ReadAll(r.Body)
			if strings.Contains(string(b), "Rewritten prompt for step 15") {
				t.Fatalf("Step 1 completions request was incorrectly hijacked by step 15 override!")
			}
			return &http.Response{
				StatusCode: 200,
				Status:     "200 OK",
				Body:       io.NopCloser(bytes.NewBufferString(`{"status":"ok"}`)),
				Header:     make(http.Header),
			}, nil
		},
	}
	inter.Transport = mockTransport

	resp, err := inter.RoundTrip(req)
	if err != nil {
		t.Fatalf("RoundTrip failed: %v", err)
	}
	resp.Body.Close()
}

func TestTransientTokenMasking_CanonicalHashMatch(t *testing.T) {
	run := &core.Run{RunID: "mask-001", Steps: []core.Step{}}
	recInter := interceptor.NewHTTPInterceptor(interceptor.ModeRecord, nil, run)
	recInter.Transport = &mockRoundTripper{
		roundTripFunc: func(r *http.Request) (*http.Response, error) {
			// Ensure X-AeroGraph-* headers are stripped before reaching upstream
			if r.Header.Get("X-AeroGraph-Span-Id") != "" || r.Header.Get("X-AeroGraph-Branch-Id") != "" {
				t.Fatalf("Internal X-AeroGraph-* headers leaked upstream!")
			}
			return &http.Response{
				StatusCode: 200,
				Status:     "200 OK",
				Body:       io.NopCloser(bytes.NewBufferString(`{"answer":"42"}`)),
				Header:     make(http.Header),
			}, nil
		},
	}

	reqBody1 := `{"session_id":"sess-111","messages":[{"role":"system","content":"Time: 2026-11-27T10:00:00Z id: 123e4567-e89b-12d3-a456-426614174000"}]}`
	req1, _ := http.NewRequest("POST", "https://api.openai.com/v1/chat/completions", bytes.NewBufferString(reqBody1))
	req1.Header.Set("X-AeroGraph-Span-Id", "sp_1")
	req1.Header.Set("X-AeroGraph-Branch-Id", "root")
	req1.Header.Set("X-AeroGraph-Local-Seq", "0")
	resp1, err := recInter.RoundTrip(req1)
	if err != nil {
		t.Fatalf("Record failed: %v", err)
	}
	resp1.Body.Close()

	// Replay with different timestamp, UUID, and session_id
	repInter := interceptor.NewHTTPInterceptor(interceptor.ModeReplay, nil, run)
	reqBody2 := `{"messages":[{"role":"system","content":"Time: 2026-11-28T12:34:56.789Z id: 987fcdeb-51a2-43d1-b987-123456789abc"}],"session_id":"sess-999"}`
	req2, _ := http.NewRequest("POST", "https://api.openai.com/v1/chat/completions", bytes.NewBufferString(reqBody2))
	req2.Header.Set("X-AeroGraph-Span-Id", "sp_1")
	req2.Header.Set("X-AeroGraph-Branch-Id", "root")
	req2.Header.Set("X-AeroGraph-Local-Seq", "0")
	resp2, err := repInter.RoundTrip(req2)
	if err != nil {
		t.Fatalf("Replay failed (expected cache hit despite dynamic tokens): %v", err)
	}
	body2, _ := io.ReadAll(resp2.Body)
	resp2.Body.Close()
	if string(body2) != `{"answer":"42"}` {
		t.Fatalf("Unexpected replay body: %s", string(body2))
	}
	if repInter.NetworkCallCount != 0 {
		t.Fatalf("Expected 0 network calls on replay, got %d", repInter.NetworkCallCount)
	}
}

func TestStructuralCausalKey_ParallelFanoutDisambiguation(t *testing.T) {
	run := &core.Run{RunID: "fanout-001", Steps: []core.Step{}}
	recInter := interceptor.NewHTTPInterceptor(interceptor.ModeRecord, nil, run)
	recInter.Transport = &mockRoundTripper{
		roundTripFunc: func(r *http.Request) (*http.Response, error) {
			return &http.Response{
				StatusCode: 200,
				Status:     "200 OK",
				Body:       io.NopCloser(bytes.NewBufferString(`{"branch":"ok"}`)),
				Header:     make(http.Header),
			}, nil
		},
	}

	for idx, br := range []string{"root.rag[0]", "root.rag[1]"} {
		req, _ := http.NewRequest("POST", "https://api.openai.com/v1/embeddings", bytes.NewBufferString(`{"input":"same query"}`))
		req.Header.Set("X-AeroGraph-Span-Id", fmt.Sprintf("sp_%d", idx))
		req.Header.Set("X-AeroGraph-Branch-Id", br)
		req.Header.Set("X-AeroGraph-Local-Seq", "0")
		resp, err := recInter.RoundTrip(req)
		if err != nil {
			t.Fatalf("Record failed: %v", err)
		}
		resp.Body.Close()
	}

	// Replay in reverse order — structural keys must still hit deterministically
	repInter := interceptor.NewHTTPInterceptor(interceptor.ModeReplay, nil, run)
	for _, br := range []string{"root.rag[1]", "root.rag[0]"} {
		req, _ := http.NewRequest("POST", "https://api.openai.com/v1/embeddings", bytes.NewBufferString(`{"input":"same query"}`))
		req.Header.Set("X-AeroGraph-Branch-Id", br)
		req.Header.Set("X-AeroGraph-Local-Seq", "0")
		resp, err := repInter.RoundTrip(req)
		if err != nil {
			t.Fatalf("Replay failed for %s: %v", br, err)
		}
		resp.Body.Close()
	}
}

func TestForceLiveOnForkedSpan_EvenOnCoincidentalMatch(t *testing.T) {
	run := &core.Run{RunID: "fork-live-001", Steps: []core.Step{}}
	recInter := interceptor.NewHTTPInterceptor(interceptor.ModeRecord, nil, run)
	recInter.Transport = &mockRoundTripper{
		roundTripFunc: func(r *http.Request) (*http.Response, error) {
			return &http.Response{
				StatusCode: 200,
				Status:     "200 OK",
				Body:       io.NopCloser(bytes.NewBufferString(`{"reply":"cached"}`)),
				Header:     make(http.Header),
			}, nil
		},
	}
	req1, _ := http.NewRequest("POST", "https://api.openai.com/v1/chat/completions", bytes.NewBufferString(`{"messages":[{"role":"user","content":"hello"}]}`))
	req1.Header.Set("X-AeroGraph-Span-Id", "sp_fork_target")
	resp1, _ := recInter.RoundTrip(req1)
	resp1.Body.Close()

	// Replay with ForkFromSpanId == sp_fork_target and no prompt change — must still execute live!
	repInter := interceptor.NewHTTPInterceptor(interceptor.ModeReplay, nil, run)
	repInter.Fallback = true
	repInter.OverrideConfig = &interceptor.OverrideConfig{
		ForkFromSpanId: "sp_fork_target",
	}
	repInter.Transport = &mockRoundTripper{
		roundTripFunc: func(r *http.Request) (*http.Response, error) {
			return &http.Response{
				StatusCode: 200,
				Status:     "200 OK",
				Body:       io.NopCloser(bytes.NewBufferString(`{"reply":"live-forked"}`)),
				Header:     make(http.Header),
			}, nil
		},
	}
	req2, _ := http.NewRequest("POST", "https://api.openai.com/v1/chat/completions", bytes.NewBufferString(`{"messages":[{"role":"user","content":"hello"}]}`))
	req2.Header.Set("X-AeroGraph-Span-Id", "sp_fork_target")
	resp2, err := repInter.RoundTrip(req2)
	if err != nil {
		t.Fatalf("Fork replay failed: %v", err)
	}
	b2, _ := io.ReadAll(resp2.Body)
	resp2.Body.Close()
	if string(b2) != `{"reply":"live-forked"}` {
		t.Fatalf("Expected live-forked response, got: %s", string(b2))
	}
	if repInter.NetworkCallCount != 1 {
		t.Fatalf("Expected 1 network call for forked span, got %d", repInter.NetworkCallCount)
	}
}

func TestStickyLiveLatch_PostForkIdenticalBodyAndExactFinalSteps(t *testing.T) {
	// Parent cassette has 3 steps:
	// 0: pre-fork step (should replay from cache)
	// 1: fork target step (should execute live with override)
	// 2: post-fork summarizer step with fixed body (MUST bypass parent cache via sticky latch!)
	preBody := `{"messages":[{"role":"user","content":"pre-fork step"}]}`
	forkBody := `{"messages":[{"role":"user","content":"fork target prompt"}]}`
	summarizerBody := `{"messages":[{"role":"user","content":"summarize final result"}]}`

	run := &core.Run{
		RunID: "sticky-latch-001",
		Steps: []core.Step{
			{
				Type: core.StepTypeHTTP,
				Request: &core.HTTPRequest{
					Method: "POST",
					URL:    "https://api.openai.com/v1/chat/completions",
					Body:   []byte(preBody),
				},
				Response: &core.HTTPResponse{
					Status:           "200 OK",
					StatusCode:       200,
					Body:             []byte(`{"reply":"pre-cached"}`),
					CorrelatedSpanId: "sp_pre",
					BranchId:         "root",
					LocalSeq:         0,
				},
			},
			{
				Type: core.StepTypeHTTP,
				Request: &core.HTTPRequest{
					Method: "POST",
					URL:    "https://api.openai.com/v1/chat/completions",
					Body:   []byte(forkBody),
				},
				Response: &core.HTTPResponse{
					Status:           "200 OK",
					StatusCode:       200,
					Body:             []byte(`{"reply":"parent-fork-stale"}`),
					CorrelatedSpanId: "sp_fork",
					BranchId:         "root",
					LocalSeq:         1,
				},
			},
			{
				Type: core.StepTypeHTTP,
				Request: &core.HTTPRequest{
					Method: "POST",
					URL:    "https://api.openai.com/v1/chat/completions",
					Body:   []byte(summarizerBody),
				},
				Response: &core.HTTPResponse{
					Status:           "200 OK",
					StatusCode:       200,
					Body:             []byte(`{"reply":"parent-summary-stale"}`),
					CorrelatedSpanId: "sp_sum",
					BranchId:         "root",
					LocalSeq:         2,
				},
			},
		},
	}

	liveCalls := 0
	repInter := interceptor.NewHTTPInterceptor(interceptor.ModeReplay, nil, run)
	repInter.Fallback = true
	repInter.OverrideConfig = &interceptor.OverrideConfig{
		ForkFromSpanId:     "sp_fork",
		OriginalPromptText: "fork target prompt",
		PromptText:         "fork edited prompt",
	}
	repInter.Transport = &mockRoundTripper{
		roundTripFunc: func(r *http.Request) (*http.Response, error) {
			liveCalls++
			return &http.Response{
				StatusCode: 200,
				Status:     "200 OK",
				Body:       io.NopCloser(bytes.NewBufferString(fmt.Sprintf(`{"reply":"live-%d"}`, liveCalls))),
				Header:     make(http.Header),
			}, nil
		},
	}

	// 1. Pre-fork step -> cache hit
	r0, _ := http.NewRequest("POST", "https://api.openai.com/v1/chat/completions", bytes.NewBufferString(preBody))
	r0.Header.Set("X-AeroGraph-Span-Id", "sp_pre")
	r0.Header.Set("X-AeroGraph-Branch-Id", "root")
	r0.Header.Set("X-AeroGraph-Local-Seq", "0")
	resp0, err := repInter.RoundTrip(r0)
	if err != nil {
		t.Fatalf("pre-fork request failed: %v", err)
	}
	b0, _ := io.ReadAll(resp0.Body)
	resp0.Body.Close()
	if string(b0) != `{"reply":"pre-cached"}` {
		t.Fatalf("Expected pre-cached response, got %s", string(b0))
	}

	// 2. Fork target step -> executes live and arms sticky latch
	r1, _ := http.NewRequest("POST", "https://api.openai.com/v1/chat/completions", bytes.NewBufferString(forkBody))
	r1.Header.Set("X-AeroGraph-Span-Id", "sp_fork")
	r1.Header.Set("X-AeroGraph-Branch-Id", "root")
	r1.Header.Set("X-AeroGraph-Local-Seq", "1")
	resp1, err := repInter.RoundTrip(r1)
	if err != nil {
		t.Fatalf("fork request failed: %v", err)
	}
	b1, _ := io.ReadAll(resp1.Body)
	resp1.Body.Close()
	if string(b1) != `{"reply":"live-1"}` {
		t.Fatalf("Expected live-1 response, got %s", string(b1))
	}

	// 3. Subsequent post-fork step with IDENTICAL body to parent step 2 -> MUST execute live!
	r2, _ := http.NewRequest("POST", "https://api.openai.com/v1/chat/completions", bytes.NewBufferString(summarizerBody))
	r2.Header.Set("X-AeroGraph-Span-Id", "sp_sum")
	r2.Header.Set("X-AeroGraph-Branch-Id", "root")
	r2.Header.Set("X-AeroGraph-Local-Seq", "2")
	resp2, err := repInter.RoundTrip(r2)
	if err != nil {
		t.Fatalf("post-fork identical-body request failed: %v", err)
	}
	b2, _ := io.ReadAll(resp2.Body)
	resp2.Body.Close()
	if string(b2) != `{"reply":"live-2"}` {
		t.Fatalf("Sticky live latch failed: expected live-2, got stale cached %s", string(b2))
	}

	if repInter.NetworkCallCount != 2 {
		t.Fatalf("Expected 2 live network calls, got %d", repInter.NetworkCallCount)
	}

	// FinalizeReplaySteps must contain ONLY [pre-cached, live-1, live-2] (exact count 3, zero stale parent steps!)
	finalSteps := repInter.FinalizeReplaySteps()
	if len(finalSteps) != 3 {
		t.Fatalf("Expected exactly 3 finalized steps (no stale parent steps), got %d", len(finalSteps))
	}
	if string(finalSteps[0].Response.Body) != `{"reply":"pre-cached"}` {
		t.Fatalf("Unexpected finalSteps[0]: %s", string(finalSteps[0].Response.Body))
	}
	if string(finalSteps[1].Response.Body) != `{"reply":"live-1"}` {
		t.Fatalf("Unexpected finalSteps[1]: %s", string(finalSteps[1].Response.Body))
	}
	if string(finalSteps[2].Response.Body) != `{"reply":"live-2"}` {
		t.Fatalf("Unexpected finalSteps[2]: %s", string(finalSteps[2].Response.Body))
	}
}

func TestStickyLiveLatch_ParallelSiblingBranchStaysCached(t *testing.T) {
	run := &core.Run{
		RunID: "sticky-parallel-001",
		Steps: []core.Step{
			{
				Type: core.StepTypeHTTP,
				Request: &core.HTTPRequest{
					Method: "POST",
					URL:    "https://api.openai.com/v1/chat/completions",
					Body:   []byte(`{"q":"branch-a"}`),
				},
				Response: &core.HTTPResponse{
					Status:           "200 OK",
					StatusCode:       200,
					Body:             []byte(`{"reply":"branch-a-cached"}`),
					CorrelatedSpanId: "sp_a",
					BranchId:         "root.a",
					LocalSeq:         0,
				},
			},
			{
				Type: core.StepTypeHTTP,
				Request: &core.HTTPRequest{
					Method: "POST",
					URL:    "https://api.openai.com/v1/chat/completions",
					Body:   []byte(`{"q":"branch-b-0"}`),
				},
				Response: &core.HTTPResponse{
					Status:           "200 OK",
					StatusCode:       200,
					Body:             []byte(`{"reply":"branch-b-0-stale"}`),
					CorrelatedSpanId: "sp_b0",
					BranchId:         "root.b",
					LocalSeq:         0,
				},
			},
			{
				Type: core.StepTypeHTTP,
				Request: &core.HTTPRequest{
					Method: "POST",
					URL:    "https://api.openai.com/v1/chat/completions",
					Body:   []byte(`{"q":"branch-b-1"}`),
				},
				Response: &core.HTTPResponse{
					Status:           "200 OK",
					StatusCode:       200,
					Body:             []byte(`{"reply":"branch-b-1-stale"}`),
					CorrelatedSpanId: "sp_b1",
					BranchId:         "root.b",
					LocalSeq:         1,
				},
			},
		},
	}

	repInter := interceptor.NewHTTPInterceptor(interceptor.ModeReplay, nil, run)
	repInter.Fallback = true
	repInter.OverrideConfig = &interceptor.OverrideConfig{
		ForkFromSpanId: "sp_b0",
	}
	repInter.Transport = &mockRoundTripper{
		roundTripFunc: func(r *http.Request) (*http.Response, error) {
			return &http.Response{
				StatusCode: 200,
				Status:     "200 OK",
				Body:       io.NopCloser(bytes.NewBufferString(`{"reply":"branch-b-live"}`)),
				Header:     make(http.Header),
			}, nil
		},
	}

	// 1. Fork on branch root.b
	rb0, _ := http.NewRequest("POST", "https://api.openai.com/v1/chat/completions", bytes.NewBufferString(`{"q":"branch-b-0"}`))
	rb0.Header.Set("X-AeroGraph-Span-Id", "sp_b0")
	rb0.Header.Set("X-AeroGraph-Branch-Id", "root.b")
	rb0.Header.Set("X-AeroGraph-Local-Seq", "0")
	respB0, err := repInter.RoundTrip(rb0)
	if err != nil {
		t.Fatalf("branch-b-0 failed: %v", err)
	}
	bodyB0, _ := io.ReadAll(respB0.Body)
	respB0.Body.Close()
	if string(bodyB0) != `{"reply":"branch-b-live"}` {
		t.Fatalf("Expected branch-b-0 live, got %s", string(bodyB0))
	}

	// 2. Sibling branch root.a MUST still hit cache!
	ra, _ := http.NewRequest("POST", "https://api.openai.com/v1/chat/completions", bytes.NewBufferString(`{"q":"branch-a"}`))
	ra.Header.Set("X-AeroGraph-Span-Id", "sp_a")
	ra.Header.Set("X-AeroGraph-Branch-Id", "root.a")
	ra.Header.Set("X-AeroGraph-Local-Seq", "0")
	respA, err := repInter.RoundTrip(ra)
	if err != nil {
		t.Fatalf("sibling branch-a failed: %v", err)
	}
	bodyA, _ := io.ReadAll(respA.Body)
	respA.Body.Close()
	if string(bodyA) != `{"reply":"branch-a-cached"}` {
		t.Fatalf("Expected sibling branch-a to hit cache, got %s", string(bodyA))
	}

	// 3. Subsequent step on diverged branch root.b (identical body to stale step 2) MUST go live!
	rb1, _ := http.NewRequest("POST", "https://api.openai.com/v1/chat/completions", bytes.NewBufferString(`{"q":"branch-b-1"}`))
	rb1.Header.Set("X-AeroGraph-Span-Id", "sp_b1")
	rb1.Header.Set("X-AeroGraph-Branch-Id", "root.b")
	rb1.Header.Set("X-AeroGraph-Local-Seq", "1")
	respB1, err := repInter.RoundTrip(rb1)
	if err != nil {
		t.Fatalf("branch-b-1 failed: %v", err)
	}
	bodyB1, _ := io.ReadAll(respB1.Body)
	respB1.Body.Close()
	if string(bodyB1) != `{"reply":"branch-b-live"}` {
		t.Fatalf("Expected branch-b-1 to bypass cache via sticky branch latch, got %s", string(bodyB1))
	}

	finalSteps := repInter.FinalizeReplaySteps()
	if len(finalSteps) != 3 {
		t.Fatalf("Expected 3 finalized steps (1 cached sibling + 2 live forked), got %d", len(finalSteps))
	}
}

func TestTransientRetryTagging_AndSkipTransientErrors(t *testing.T) {
	// 1. Verify recording tags 429, 502, 503, 529 as transientRetry: true and 200/400 as false.
	statuses := []struct {
		code          int
		wantTransient bool
	}{
		{429, true},
		{502, true},
		{503, true},
		{529, true},
		{400, false},
		{200, false},
	}

	callIdx := 0
	recRun := &core.Run{RunID: "transient-rec-001", Steps: []core.Step{}}
	recInter := interceptor.NewHTTPInterceptor(interceptor.ModeRecord, nil, recRun)
	recInter.Transport = &mockRoundTripper{
		roundTripFunc: func(r *http.Request) (*http.Response, error) {
			code := statuses[callIdx].code
			callIdx++
			return &http.Response{
				StatusCode: code,
				Status:     fmt.Sprintf("%d Test", code),
				Body:       io.NopCloser(bytes.NewBufferString(fmt.Sprintf(`{"code":%d}`, code))),
				Header:     make(http.Header),
			}, nil
		},
	}

	for _, s := range statuses {
		req, _ := http.NewRequest("POST", "https://api.openai.com/v1/chat/completions", bytes.NewBufferString(`{"q":"retry"}`))
		resp, err := recInter.RoundTrip(req)
		if err != nil {
			t.Fatalf("record %d failed: %v", s.code, err)
		}
		resp.Body.Close()
	}

	for i, s := range statuses {
		got := recRun.Steps[i].Response.TransientRetry
		if got != s.wantTransient {
			t.Fatalf("status %d: expected TransientRetry=%v, got %v", s.code, s.wantTransient, got)
		}
	}

	// 2. Verify SkipTransientErrors=false (default) returns recorded 429 first.
	replayDefault := interceptor.NewHTTPInterceptor(interceptor.ModeReplay, nil, recRun)
	req1, _ := http.NewRequest("POST", "https://api.openai.com/v1/chat/completions", bytes.NewBufferString(`{"q":"retry"}`))
	resp1, err := replayDefault.RoundTrip(req1)
	if err != nil {
		t.Fatalf("default replay failed: %v", err)
	}
	resp1.Body.Close()
	if resp1.StatusCode != 429 {
		t.Fatalf("default replay expected 429, got %d", resp1.StatusCode)
	}

	// 3. Verify SkipTransientErrors=true skips 429/502/503/529 and returns 400 (first non-transient step).
	replaySkip := interceptor.NewHTTPInterceptor(interceptor.ModeReplay, nil, recRun)
	replaySkip.SkipTransientErrors = true
	req2, _ := http.NewRequest("POST", "https://api.openai.com/v1/chat/completions", bytes.NewBufferString(`{"q":"retry"}`))
	resp2, err := replaySkip.RoundTrip(req2)
	if err != nil {
		t.Fatalf("skip-transient replay failed: %v", err)
	}
	resp2.Body.Close()
	if resp2.StatusCode != 400 {
		t.Fatalf("skip-transient replay expected first non-transient status 400, got %d", resp2.StatusCode)
	}

	// Next call returns 200.
	req3, _ := http.NewRequest("POST", "https://api.openai.com/v1/chat/completions", bytes.NewBufferString(`{"q":"retry"}`))
	resp3, err := replaySkip.RoundTrip(req3)
	if err != nil {
		t.Fatalf("skip-transient second call failed: %v", err)
	}
	resp3.Body.Close()
	if resp3.StatusCode != 200 {
		t.Fatalf("skip-transient second call expected 200, got %d", resp3.StatusCode)
	}
}

func TestToolSchemaHash_AndDriftWarningOnReplay(t *testing.T) {
	bodyV1 := `{"model":"gpt-4o","tools":[{"type":"function","function":{"name":"search","parameters":{"type":"object","properties":{"query":{"type":"string"}}}}}],"messages":[{"role":"user","content":"find docs"}]}`
	bodyV2 := `{"model":"gpt-4o","tools":[{"type":"function","function":{"name":"search","parameters":{"type":"object","properties":{"query":{"type":"string"},"limit":{"type":"integer"}}}}}],"messages":[{"role":"user","content":"find docs"}]}`

	h1 := interceptor.ToolSchemaHash([]byte(bodyV1))
	h2 := interceptor.ToolSchemaHash([]byte(bodyV2))
	if h1 == "" || h2 == "" {
		t.Fatalf("expected non-empty tool schema hashes, got h1=%q h2=%q", h1, h2)
	}
	if h1 == h2 {
		t.Fatalf("expected different hashes when tools[] schema changes")
	}

	// Record with bodyV1
	recRun := &core.Run{RunID: "drift-001", Steps: []core.Step{}}
	recInter := interceptor.NewHTTPInterceptor(interceptor.ModeRecord, nil, recRun)
	recInter.Transport = &mockRoundTripper{
		roundTripFunc: func(r *http.Request) (*http.Response, error) {
			return &http.Response{
				StatusCode: 200,
				Status:     "200 OK",
				Body:       io.NopCloser(bytes.NewBufferString(`{"ok":true}`)),
				Header:     make(http.Header),
			}, nil
		},
	}
	reqRec, _ := http.NewRequest("POST", "https://api.openai.com/v1/chat/completions", bytes.NewBufferString(bodyV1))
	respRec, err := recInter.RoundTrip(reqRec)
	if err != nil {
		t.Fatalf("record failed: %v", err)
	}
	respRec.Body.Close()

	if recRun.Steps[0].Request.ToolsSchemaHash != h1 {
		t.Fatalf("expected ToolsSchemaHash=%s on recorded step, got %s", h1, recRun.Steps[0].Request.ToolsSchemaHash)
	}

	// Replay step where structural branchId+localSeq matches but tools[] changed (bodyV2)
	recRun.Steps[0].Response.BranchId = "root"
	recRun.Steps[0].Response.LocalSeq = 0
	// Force drift check by matching content key while having a different recorded ToolsSchemaHash
	recRun.Steps[0].Request.ToolsSchemaHash = h2

	repInter := interceptor.NewHTTPInterceptor(interceptor.ModeReplay, nil, recRun)
	reqRep, _ := http.NewRequest("POST", "https://api.openai.com/v1/chat/completions", bytes.NewBufferString(bodyV1))
	reqRep.Header.Set("X-AeroGraph-Branch-Id", "root")
	reqRep.Header.Set("X-AeroGraph-Local-Seq", "0")
	respRep, err := repInter.RoundTrip(reqRep)
	if err != nil {
		t.Fatalf("replay failed: %v", err)
	}
	respRep.Body.Close()

	logJSON := string(repInter.WriteAnnotationLog())
	if !strings.Contains(logJSON, `"toolSchemaDrift":true`) {
		t.Fatalf("expected toolSchemaDrift:true in annotation log, got: %s", logJSON)
	}
	if !strings.Contains(logJSON, h2) || !strings.Contains(logJSON, h1) {
		t.Fatalf("expected recorded/current tool schema hashes in annotation log, got: %s", logJSON)
	}
}

func TestRewriteRequestBodyPrompt_MultiRolePreservesSystemAndUpdatesUserOnly(t *testing.T) {
	origJSON := `{"model":"gemini-3.5-flash-lite","messages":[{"role":"system","content":"You are a Systems Engineering research assistant. session_id=abc"},{"role":"user","content":"Give 2 concise facts about deterministic replay."}]}`
	origPrompt := "system: You are a Systems Engineering research assistant. session_id=abc\nuser: Give 2 concise facts about deterministic replay."
	newPrompt := "system: You are a Systems Engineering research assistant. session_id=abc\nuser: Give 3 concise facts about deterministic replay."

	rewritten, ok := interceptor.RewriteRequestBodyPrompt([]byte(origJSON), origPrompt, newPrompt)
	if !ok {
		t.Fatalf("expected multi-role rewrite to succeed")
	}
	var parsed map[string]any
	if err := json.Unmarshal(rewritten, &parsed); err != nil {
		t.Fatalf("failed to parse rewritten JSON: %v", err)
	}
	msgs := parsed["messages"].([]any)
	sysMsg := msgs[0].(map[string]any)["content"].(string)
	userMsg := msgs[1].(map[string]any)["content"].(string)
	if sysMsg != "You are a Systems Engineering research assistant. session_id=abc" {
		t.Fatalf("system message was unexpectedly altered: %q", sysMsg)
	}
	if userMsg != "Give 3 concise facts about deterministic replay." {
		t.Fatalf("user message should not contain system prompt or role prefix, got: %q", userMsg)
	}
}

func TestForkOverride_ReappliedOnSameSpanRetryAfter503(t *testing.T) {
	run := &core.Run{RunID: "retry-ovr-001", Steps: []core.Step{}}
	attempt := 0
	var seenBodies []string

	temp := 0.5
	maxTok := 1000
	inter := interceptor.NewHTTPInterceptor(interceptor.ModeReplay, nil, run)
	inter.Fallback = true
	inter.OverrideConfig = &interceptor.OverrideConfig{
		ForkFromSpanId:     "sp_fork",
		OriginalPromptText: "system: You are a helper.\nuser: Give 2 facts.",
		PromptText:         "system: You are a helper.\nuser: Give 4 facts.",
		InferenceOverrides: &rewriter.InferenceOverrides{
			Temperature: rewriter.OptionalFloat{Set: true, Value: temp},
			MaxTokens:   &maxTok,
			Scope:       "node_only",
		},
	}
	inter.Transport = &mockRoundTripper{
		roundTripFunc: func(r *http.Request) (*http.Response, error) {
			attempt++
			b, _ := io.ReadAll(r.Body)
			seenBodies = append(seenBodies, string(b))
			code := 200
			status := "200 OK"
			if attempt == 1 {
				code = 503
				status = "503 Service Unavailable"
			}
			return &http.Response{
				StatusCode: code,
				Status:     status,
				Body:       io.NopCloser(bytes.NewBufferString(`{"ok":true}`)),
				Header:     make(http.Header),
			}, nil
		},
	}

	rawBody := `{"model":"gemini-3.5-flash-lite","temperature":0.3,"max_tokens":150,"messages":[{"role":"system","content":"You are a helper."},{"role":"user","content":"Give 2 facts."}]}`
	for i := 0; i < 2; i++ {
		req, _ := http.NewRequest("POST", "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions", bytes.NewBufferString(rawBody))
		req.Header.Set("X-AeroGraph-Span-Id", "sp_fork")
		req.Header.Set("X-AeroGraph-Branch-Id", "root.rag_fanout[0]")
		resp, err := inter.RoundTrip(req)
		if err != nil {
			t.Fatalf("attempt %d failed: %v", i+1, err)
		}
		resp.Body.Close()
	}

	// Downstream call with different spanId must NOT receive overrides (scope: node_only)
	downReq, _ := http.NewRequest("POST", "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions", bytes.NewBufferString(rawBody))
	downReq.Header.Set("X-AeroGraph-Span-Id", "sp_next")
	downReq.Header.Set("X-AeroGraph-Branch-Id", "root.synthesize")
	downResp, err := inter.RoundTrip(downReq)
	if err != nil {
		t.Fatalf("downstream call failed: %v", err)
	}
	downResp.Body.Close()

	for idx := 0; idx < 2; idx++ {
		var p map[string]any
		json.Unmarshal([]byte(seenBodies[idx]), &p) //nolint:errcheck
		if p["temperature"] != float64(0.5) || p["max_tokens"] != float64(1000) {
			t.Fatalf("attempt %d lost inference overrides: %v", idx+1, seenBodies[idx])
		}
		msgs := p["messages"].([]any)
		if msgs[1].(map[string]any)["content"] != "Give 4 facts." {
			t.Fatalf("attempt %d lost prompt override: %v", idx+1, seenBodies[idx])
		}
	}

	var dp map[string]any
	json.Unmarshal([]byte(seenBodies[2]), &dp) //nolint:errcheck
	if dp["temperature"] != float64(0.3) || dp["max_tokens"] != float64(150) {
		t.Fatalf("node_only downstream step was mutated: %v", seenBodies[2])
	}
}





