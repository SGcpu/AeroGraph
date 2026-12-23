package interceptor

import (
	"bytes"
	"compress/gzip"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"aerograph.dev/replay-core/pkg/core"
	"aerograph.dev/replay-core/pkg/rewriter"
	"aerograph.dev/replay-core/pkg/storage"
)

// ANSI Color codes
const (
	colorReset  = "\033[0m"
	colorRed    = "\033[31m"
	colorGreen  = "\033[32m"
	colorYellow = "\033[33m"
	colorCyan   = "\033[36m"
)

// Mode defines the operation mode for the interceptor.
type Mode int

const (
	ModeRecord Mode = iota
	ModeReplay
	ModePassthrough
)

// AnnotationEntry is emitted to the annotation log for each intercepted request.
// It is consumed by the AeroGraph Orchestrator to produce span annotations.
type AnnotationEntry struct {
	RequestKey         string  `json:"requestKey"`
	RequestURL         string  `json:"requestUrl,omitempty"`
	CorrelatedSpanId   string  `json:"correlatedSpanId,omitempty"`
	BranchId           string  `json:"branchId,omitempty"`
	LocalSeq           int     `json:"localSeq,omitempty"`
	ReplaySource       string  `json:"replaySource"` // "cache" | "live"
	CachedReplay       bool    `json:"cachedReplay,omitempty"`
	ReplayLatencyMs    float64 `json:"replayLatencyMs,omitempty"`
	StreamingPreserved bool    `json:"streamingPreserved"`
	Decision           string  `json:"decision"` // "cache_hit" | "cache_miss_error" | "must_execute" | "fallback" | "live_record"
	MatchedPattern     string  `json:"matchedPattern,omitempty"`
	EffectiveClass     string  `json:"effectiveClass,omitempty"` // "replay_safe" | "must_execute"
	Overridden         bool    `json:"overridden,omitempty"`
	TransientRetry     bool    `json:"transientRetry,omitempty"`
	ToolSchemaDrift         bool           `json:"toolSchemaDrift,omitempty"`
	RecordedToolsHash       string         `json:"recordedToolsHash,omitempty"`
	CurrentToolsHash        string         `json:"currentToolsHash,omitempty"`
	AppliedInferenceParams  map[string]any `json:"appliedInferenceOverrides,omitempty"`
}

// MaskRegexRule defines a regex pattern and replacement for transient token masking.
type MaskRegexRule struct {
	Pattern  string `json:"pattern" yaml:"pattern"`
	Replace  string `json:"replace" yaml:"replace"`
	compiled *regexp.Regexp
}

// NormalizationConfig controls header stripping and in-memory transient token masking for hashing.
type NormalizationConfig struct {
	StripHeaders []string        `json:"strip_headers" yaml:"strip_headers"`
	MaskJSONKeys []string        `json:"mask_json_keys" yaml:"mask_json_keys"`
	MaskRegexes  []MaskRegexRule `json:"mask_regexes" yaml:"mask_regexes"`
}

func defaultNormalizationConfig() *NormalizationConfig {
	return &NormalizationConfig{
		StripHeaders: []string{"X-Request-Id", "Date", "Authorization", "X-Api-Key", "traceparent", "X-AeroGraph-*"},
		MaskJSONKeys: []string{"session_id", "request_id", "timestamp", "created_at"},
		MaskRegexes: []MaskRegexRule{
			{Pattern: `\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})?`, Replace: "[DYNAMIC_TIMESTAMP]"},
			{Pattern: `[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}`, Replace: "[DYNAMIC_UUID]"},
		},
	}
}

func (nc *NormalizationConfig) compile() {
	if nc == nil {
		return
	}
	for idx := range nc.MaskRegexes {
		if nc.MaskRegexes[idx].compiled == nil && nc.MaskRegexes[idx].Pattern != "" {
			if re, err := regexp.Compile(nc.MaskRegexes[idx].Pattern); err == nil {
				nc.MaskRegexes[idx].compiled = re
			}
		}
	}
}

func maskStringWithRegexes(s string, norm *NormalizationConfig) string {
	if norm == nil {
		return s
	}
	norm.compile()
	out := s
	for _, r := range norm.MaskRegexes {
		if r.compiled != nil {
			rep := r.Replace
			if rep == "" {
				rep = "[DYNAMIC_VALUE]"
			}
			out = r.compiled.ReplaceAllString(out, rep)
		}
	}
	return out
}

func maskJSONValue(v any, maskKeys map[string]bool, norm *NormalizationConfig) any {
	switch val := v.(type) {
	case map[string]any:
		out := make(map[string]any, len(val))
		for k, child := range val {
			if maskKeys[strings.ToLower(k)] {
				out[k] = "[MASKED_KEY]"
			} else {
				out[k] = maskJSONValue(child, maskKeys, norm)
			}
		}
		return out
	case []any:
		out := make([]any, len(val))
		for idx, child := range val {
			out[idx] = maskJSONValue(child, maskKeys, norm)
		}
		return out
	case string:
		return maskStringWithRegexes(val, norm)
	default:
		return v
	}
}

// CanonicalizeAndMaskBody returns a key-sorted, transient-masked copy of body for hashing only.
func CanonicalizeAndMaskBody(body []byte, norm *NormalizationConfig) []byte {
	if len(body) == 0 {
		return body
	}
	if norm == nil {
		norm = defaultNormalizationConfig()
	}
	maskKeys := make(map[string]bool, len(norm.MaskJSONKeys))
	for _, k := range norm.MaskJSONKeys {
		maskKeys[strings.ToLower(strings.TrimSpace(k))] = true
	}

	var parsed any
	if err := json.Unmarshal(body, &parsed); err == nil {
		masked := maskJSONValue(parsed, maskKeys, norm)
		if canonical, err := json.Marshal(masked); err == nil {
			return canonical
		}
	}
	return []byte(maskStringWithRegexes(string(body), norm))
}

// StructuralRequestKey computes SHA-256(branchId || localSeq || method || normalizedURL || SHA-256(maskedBody)).
// Falls back to content-only RequestKey when branchId is empty.
func StructuralRequestKey(branchId string, localSeq int, method, normalizedURL string, body []byte, norm *NormalizationConfig) string {
	maskedBody := CanonicalizeAndMaskBody(body, norm)
	if strings.TrimSpace(branchId) == "" {
		return RequestKey(method, normalizedURL, maskedBody)
	}
	bodyHash := sha256.Sum256(maskedBody)
	bodyHashHex := hex.EncodeToString(bodyHash[:])
	m := strings.ToUpper(strings.TrimSpace(method))
	combined := branchId + "\n" + strconv.Itoa(localSeq) + "\n" + m + "\n" + normalizedURL + "\n" + bodyHashHex
	h := sha256.Sum256([]byte(combined))
	return hex.EncodeToString(h[:])
}

// OverrideConfig represents prompt/span and inference parameter substitutions supplied via --override-file.
type OverrideConfig struct {
	ForkFromSpanId     string                       `json:"forkFromSpanId,omitempty"`
	PromptText         string                       `json:"promptText,omitempty"`
	OriginalPromptText string                       `json:"originalPromptText,omitempty"`
	Overrides          map[string]string            `json:"overrides,omitempty"`
	InferenceOverrides *rewriter.InferenceOverrides `json:"inferenceOverrides,omitempty"`
}

// RequestKey computes K(s) = SHA256(method ‖ normalizedUrl ‖ SHA256(body))
// This is the canonical deterministic request key per spec FR-009.
func RequestKey(method, normalizedURL string, body []byte) string {
	// SHA256 of body first (empty body → SHA256 of empty bytes, not empty string SHA256)
	bodyHash := sha256.Sum256(body)
	bodyHashHex := hex.EncodeToString(bodyHash[:])

	// Normalize method to uppercase
	m := strings.ToUpper(strings.TrimSpace(method))

	// Concatenate: method + "\n" + normalizedUrl + "\n" + bodyHashHex
	combined := m + "\n" + normalizedURL + "\n" + bodyHashHex
	h := sha256.Sum256([]byte(combined))
	return hex.EncodeToString(h[:])
}

// cassetteIndex is the O(1) hash map index built from a cassette (Steps slice).
// It maps requestKey → list of step indices (to handle identical requests that appear
// more than once in a recording, e.g. retried requests).
type cassetteIndex struct {
	mu      sync.Mutex
	// key → ordered list of step indices that match, used FIFO
	buckets map[string][]int
	used    map[int]bool
}

func newCassetteIndex(steps []core.Step, normalizeURL func(string) string, norm *NormalizationConfig) *cassetteIndex {
	ci := &cassetteIndex{
		buckets: make(map[string][]int),
		used:    make(map[int]bool),
	}
	for idx, step := range steps {
		if step.Type != core.StepTypeHTTP || step.Request == nil {
			continue
		}
		normURL := normalizeURL(step.Request.URL)
		rawContentKey := RequestKey(step.Request.Method, normURL, step.Request.Body)
		ci.buckets[rawContentKey] = append(ci.buckets[rawContentKey], idx)

		maskedBody := CanonicalizeAndMaskBody(step.Request.Body, norm)
		contentKey := RequestKey(step.Request.Method, normURL, maskedBody)
		if contentKey != rawContentKey {
			ci.buckets[contentKey] = append(ci.buckets[contentKey], idx)
		}

		if step.Response != nil && step.Response.BranchId != "" {
			structKey := StructuralRequestKey(step.Response.BranchId, step.Response.LocalSeq, step.Request.Method, normURL, step.Request.Body, norm)
			if structKey != contentKey {
				ci.buckets[structKey] = append(ci.buckets[structKey], idx)
			}
		}
	}
	return ci
}

// lookup returns the step index for the given key, or -1 if no unused match.
// Thread-safe; marks the returned index as used.
func (ci *cassetteIndex) lookup(key string) int {
	ci.mu.Lock()
	defer ci.mu.Unlock()
	indices, ok := ci.buckets[key]
	if !ok {
		return -1
	}
	for _, idx := range indices {
		if !ci.used[idx] {
			ci.used[idx] = true
			return idx
		}
	}
	return -1
}

// NewCassetteIndexExported exports newCassetteIndex for external benchmarks and tests.
func NewCassetteIndexExported(steps []core.Step) *cassetteIndex {
	return newCassetteIndex(steps, func(u string) string { return u }, defaultNormalizationConfig())
}

// LookupWithoutMarking inspects the cassette index for a matching step index without consuming the FIFO entry.
// Useful for pre-flight cache probing and tests.
func (ci *cassetteIndex) LookupWithoutMarking(key string) int {
	ci.mu.Lock()
	defer ci.mu.Unlock()
	indices, ok := ci.buckets[key]
	if !ok || len(indices) == 0 {
		return -1
	}
	return indices[0]
}

// HTTPInterceptor is an http.RoundTripper that can intercept and record/replay HTTP requests.
// In replay mode it uses an O(1) SHA-256 hashed cassette index (not the upstream linear scan).
type HTTPInterceptor struct {
	Transport         http.RoundTripper
	Mode              Mode
	Storage           storage.Storage
	CurrentRun        *core.Run
	Fallback            bool // If true, call real network when no match is found
	RealtimePlayback    bool // If true, chunked replay reader reconstructs recorded chunk timings
	SkipTransientErrors bool // If true, replay skips transient 429/502/503/529 error steps when a retry follows
	IgnoreHeaders     []string
	IgnoreQueryParams []string
	LiveHosts         []string // Host glob patterns that always go live (must_execute)
	Normalization     *NormalizationConfig
	AnnotationLog     []AnnotationEntry
	OverrideConfig    *OverrideConfig
	overrideApplied   bool
	overrideSpanId    string // tracks exact forked spanId so SDK retries (429/503) retain overrides
	// Sticky live latch: once forkFromSpanId triggers live execution, every subsequent
	// request on that diverged branch (or globally when no sibling pre-fork branches
	// remain open) bypasses the parent cache unconditionally.
	liveForkActive   bool
	liveForkBranches map[string]bool
	// Track exact executed steps during replay/fork so finalRun.Steps persists only
	// [replayed pre-fork steps] + [new live post-fork steps].
	replayedSteps []core.Step
	liveSteps     []core.Step
	// hashed index — populated on first replay RoundTrip from CurrentRun.Steps
	cassetteIdx      *cassetteIndex
	idxOnce          sync.Once
	NetworkCallCount int
	mu               sync.Mutex
}

// NewHTTPInterceptor creates a new HTTPInterceptor.
func NewHTTPInterceptor(mode Mode, s storage.Storage, currentRun *core.Run) *HTTPInterceptor {
	var transport http.RoundTripper = http.DefaultTransport
	if dt, ok := http.DefaultTransport.(*http.Transport); ok {
		cloned := dt.Clone()
		if cloned.Proxy != nil {
			origProxy := cloned.Proxy
			cloned.Proxy = func(req *http.Request) (*url.URL, error) {
				proxyURL, err := origProxy(req)
				if err != nil || proxyURL == nil {
					return nil, err
				}
				h := proxyURL.Hostname()
				if h == "localhost" || h == "127.0.0.1" || h == "::1" {
					return nil, nil // bypass loopback proxy for outbound requests
				}
				return proxyURL, nil
			}
		}
		transport = cloned
	}
	return &HTTPInterceptor{
		Transport:         transport,
		Mode:              mode,
		Storage:           s,
		CurrentRun:        currentRun,
		IgnoreHeaders:     []string{"User-Agent", "Date", "Authorization", "X-Amz-Date", "X-AeroGraph-Span-Id", "X-AeroGraph-Branch-Id", "X-AeroGraph-Local-Seq"},
		IgnoreQueryParams: []string{"timestamp", "nonce", "api_key"},
		Normalization:     defaultNormalizationConfig(),
		AnnotationLog:     []AnnotationEntry{},
	}
}

// isSensitiveHeader returns true if the header name indicates auth or secret credentials.
func isSensitiveHeader(name string) bool {
	lower := strings.ToLower(strings.TrimSpace(name))
	switch lower {
	case "authorization", "proxy-authorization", "x-api-key", "x-goog-api-key", "api-key", "openai-api-key", "anthropic-api-key", "set-cookie", "cookie":
		return true
	}
	return strings.Contains(lower, "token") || strings.Contains(lower, "secret") || strings.Contains(lower, "auth") || strings.Contains(lower, "api-key") || strings.Contains(lower, "cookie")
}

// sanitizeHeaders redacts sensitive headers to "[REDACTED]" and removes ignored transient headers.
func sanitizeHeaders(headers http.Header, ignoreList []string) http.Header {
	if headers == nil {
		return nil
	}
	sanitized := headers.Clone()
	// 1. Redact sensitive headers
	for k := range sanitized {
		if isSensitiveHeader(k) {
			sanitized.Set(k, "[REDACTED]")
		}
	}
	// 2. Remove transient ignored headers
	for _, ign := range ignoreList {
		for k := range sanitized {
			if strings.EqualFold(k, ign) && !isSensitiveHeader(k) {
				sanitized.Del(k)
			}
		}
	}
	return sanitized
}

// isSensitiveQueryParam returns true if the query parameter key indicates auth/secrets.
func isSensitiveQueryParam(param string) bool {
	lower := strings.ToLower(strings.TrimSpace(param))
	switch lower {
	case "key", "api_key", "apikey", "token", "access_token", "auth", "secret", "signature", "sig":
		return true
	}
	return strings.Contains(lower, "token") || strings.Contains(lower, "secret") || strings.Contains(lower, "key")
}

// sanitizeURL redacts sensitive query parameters (e.g. ?key=AIza...) for cassette storage.
func sanitizeURL(rawURL string) string {
	u, err := url.Parse(rawURL)
	if err != nil {
		return rawURL
	}
	q := u.Query()
	modified := false
	for k := range q {
		if isSensitiveQueryParam(k) {
			q.Set(k, "[REDACTED]")
			modified = true
		}
	}
	if modified {
		u.RawQuery = q.Encode()
	}
	return u.String()
}

// recordingBody wraps an upstream body during live execution to stream chunks in real-time
// to the caller while simultaneously capturing chunks and timing for the cassette.
type recordingBody struct {
	underlying  io.ReadCloser
	fullBody    bytes.Buffer
	chunks      [][]byte
	chunkDelays []int64
	lastChunkAt time.Time
	isStreaming bool
	onSuccess   func(body []byte, chunks [][]byte, delays []int64)
	onError     func(err error)
	finishOnce  sync.Once
	hasCleanEOF bool
}

func newRecordingBody(
	underlying io.ReadCloser,
	startTime time.Time,
	isStreaming bool,
	onSuccess func(body []byte, chunks [][]byte, delays []int64),
	onError func(err error),
) *recordingBody {
	return &recordingBody{
		underlying:  underlying,
		lastChunkAt: startTime,
		isStreaming: isStreaming,
		onSuccess:   onSuccess,
		onError:     onError,
	}
}

func (r *recordingBody) Read(p []byte) (int, error) {
	n, err := r.underlying.Read(p)
	if n > 0 {
		now := time.Now()
		delayMs := now.Sub(r.lastChunkAt).Milliseconds()
		r.lastChunkAt = now

		chunk := make([]byte, n)
		copy(chunk, p[:n])
		r.chunks = append(r.chunks, chunk)
		r.chunkDelays = append(r.chunkDelays, delayMs)
		r.fullBody.Write(chunk)
	}

	if err == io.EOF {
		r.hasCleanEOF = true
		r.finish(nil)
	} else if err != nil {
		r.finish(err)
	}

	return n, err
}

func (r *recordingBody) finish(err error) {
	r.finishOnce.Do(func() {
		if r.hasCleanEOF && err == nil {
			if r.onSuccess != nil {
				r.onSuccess(r.fullBody.Bytes(), r.chunks, r.chunkDelays)
			}
		} else {
			if r.onError != nil {
				r.onError(err)
			}
		}
	})
}

func (r *recordingBody) Close() error {
	var closeErr error
	if r.underlying != nil {
		closeErr = r.underlying.Close()
	}
	// If closed without hitting clean io.EOF, treat as premature disconnect
	if !r.hasCleanEOF {
		r.finish(fmt.Errorf("stream closed prematurely before EOF"))
	}
	return closeErr
}

// RoundTrip implements the http.RoundTripper interface.
func (i *HTTPInterceptor) RoundTrip(req *http.Request) (*http.Response, error) {
	switch i.Mode {
	case ModeRecord:
		return i.recordRoundTrip(req)
	case ModeReplay:
		return i.replayRoundTrip(req)
	case ModePassthrough:
		fallthrough
	default:
		return i.Transport.RoundTrip(req)
	}
}

// isLiveHost returns true if the request host matches any must_execute live-host pattern.
func (i *HTTPInterceptor) isLiveHost(host string) bool {
	for _, pattern := range i.LiveHosts {
		if matchHostGlob(pattern, host) {
			return true
		}
	}
	return false
}

// matchHostGlob performs simple glob matching: "*" matches any single segment,
// "**" matches any number of segments. Only "*" prefix globs are supported for now.
func matchHostGlob(pattern, host string) bool {
	if pattern == "*" {
		return true
	}
	// Simple prefix-wildcard: *.example.com matches foo.example.com
	if strings.HasPrefix(pattern, "*.") {
		suffix := pattern[1:] // ".example.com"
		return strings.HasSuffix(host, suffix) || host == pattern[2:]
	}
	return pattern == host
}

func extractAndStripAeroHeaders(req *http.Request) (spanId string, branchId string, localSeq int) {
	spanId = req.Header.Get("X-AeroGraph-Span-Id")
	branchId = req.Header.Get("X-AeroGraph-Branch-Id")
	if seqStr := req.Header.Get("X-AeroGraph-Local-Seq"); seqStr != "" {
		if parsed, err := strconv.Atoi(seqStr); err == nil && parsed >= 0 {
			localSeq = parsed
		}
	}
	req.Header.Del("X-AeroGraph-Span-Id")
	req.Header.Del("X-AeroGraph-Branch-Id")
	req.Header.Del("X-AeroGraph-Local-Seq")
	return spanId, branchId, localSeq
}

// executeAndRecordLive executes an outbound live HTTP request, streaming chunks through to
// the caller in real-time, while capturing, sanitizing, and persisting the step to the cassette.
// ToolSchemaHash computes a deterministic SHA-256 hex digest of outbound `tools[]`
// (or legacy `functions[]` / `tool_definitions[]`) in an LLM request payload.
// Returns "" if no tool definitions are present.
func ToolSchemaHash(body []byte) string {
	if len(body) == 0 {
		return ""
	}
	var payload map[string]any
	if err := json.Unmarshal(body, &payload); err != nil {
		return ""
	}
	var defs any
	for _, key := range []string{"tools", "tool_definitions", "functions"} {
		if v, ok := payload[key]; ok && v != nil {
			defs = v
			break
		}
	}
	if defs == nil {
		return ""
	}
	canonical, err := json.Marshal(defs)
	if err != nil {
		return ""
	}
	sum := sha256.Sum256(canonical)
	return hex.EncodeToString(sum[:])
}

// IsTransientHTTPStatus returns true for retryable upstream status codes (429, 502, 503, 529).
func IsTransientHTTPStatus(statusCode int) bool {
	switch statusCode {
	case http.StatusTooManyRequests, http.StatusBadGateway, http.StatusServiceUnavailable, 529:
		return true
	default:
		return false
	}
}

func (i *HTTPInterceptor) executeAndRecordLive(
	req *http.Request,
	reqBodyBytes []byte,
	normalizedURL string,
	correlatedSpanId string,
	branchId string,
	localSeq int,
	decision string,
	effectiveClass string,
	isOverridden bool,
	appliedInferenceOverrides ...map[string]any,
) (*http.Response, error) {
	var appliedInf map[string]any
	if len(appliedInferenceOverrides) > 0 {
		appliedInf = appliedInferenceOverrides[0]
	}
	startTime := time.Now()

	resp, err := i.Transport.RoundTrip(req)
	if err != nil {
		return nil, err
	}

	i.mu.Lock()
	i.NetworkCallCount++
	i.mu.Unlock()

	reqKey := StructuralRequestKey(branchId, localSeq, req.Method, normalizedURL, reqBodyBytes, i.Normalization)

	contentType := resp.Header.Get("Content-Type")
	isSSE := strings.Contains(contentType, "text/event-stream")
	isChunked := false
	for _, te := range resp.TransferEncoding {
		if strings.ToLower(te) == "chunked" {
			isChunked = true
			break
		}
	}
	isStreaming := isSSE || isChunked

	onSuccess := func(respBody []byte, chunks [][]byte, chunkDelays []int64) {
		latencyMs := float64(time.Since(startTime).Microseconds()) / 1000.0
		streamingPreserved := isStreaming && len(chunks) > 1
		isTransient := IsTransientHTTPStatus(resp.StatusCode)

		httpStep := core.Step{
			Type: core.StepTypeHTTP,
			Request: &core.HTTPRequest{
				Method:          req.Method,
				URL:             sanitizeURL(req.URL.String()),
				Headers:         sanitizeHeaders(req.Header, i.IgnoreHeaders),
				Body:            reqBodyBytes,
				ToolsSchemaHash: ToolSchemaHash(reqBodyBytes),
			},
			Response: &core.HTTPResponse{
				Status:             resp.Status,
				StatusCode:         resp.StatusCode,
				Headers:            sanitizeHeaders(resp.Header, i.IgnoreHeaders),
				Body:               respBody,
				Chunks:             chunks,
				ChunkDelaysMs:      chunkDelays,
				StreamingPreserved: streamingPreserved,
				RequestKey:         reqKey,
				CorrelatedSpanId:   correlatedSpanId,
				BranchId:           branchId,
				LocalSeq:           localSeq,
				RecordedAt:         time.Now().UTC().Format(time.RFC3339Nano),
				RecordLatencyMs:    latencyMs,
				TransientRetry:     isTransient,
			},
		}

		i.mu.Lock()
		defer i.mu.Unlock()

		if i.CurrentRun != nil {
			i.CurrentRun.Steps = append(i.CurrentRun.Steps, httpStep)
			if i.Storage != nil {
				i.Storage.AppendStep(i.CurrentRun.RunID, httpStep)
			}
		}
		if i.Mode == ModeReplay {
			i.liveSteps = append(i.liveSteps, httpStep)
		}

		i.AnnotationLog = append(i.AnnotationLog, AnnotationEntry{
			RequestKey:         reqKey,
			RequestURL:         sanitizeURL(req.URL.String()),
			CorrelatedSpanId:   correlatedSpanId,
			BranchId:           branchId,
			LocalSeq:           localSeq,
			ReplaySource:       "live",
			CachedReplay:       false,
			ReplayLatencyMs:    latencyMs,
			StreamingPreserved: streamingPreserved,
			Decision:           decision,
			EffectiveClass:     effectiveClass,
			Overridden:             isOverridden,
			TransientRetry:         isTransient,
			AppliedInferenceParams: appliedInf,
		})
	}

	onError := func(err error) {
		fmt.Printf("%s[INTERCEPTOR] Warning: Discarded incomplete step for %s %s due to error: %v%s\n",
			colorYellow, req.Method, req.URL.String(), err, colorReset)
	}

	if !isStreaming {
		var respBody []byte
		if resp.Body != nil {
			var readErr error
			respBody, readErr = io.ReadAll(resp.Body)
			resp.Body.Close()
			if readErr != nil {
				return nil, readErr
			}
		}

		// If upstream returned gzip, decompress it so cassette and downstream client get clean plain UTF-8 JSON
		if strings.EqualFold(resp.Header.Get("Content-Encoding"), "gzip") && len(respBody) > 0 {
			if gzReader, err := gzip.NewReader(bytes.NewReader(respBody)); err == nil {
				if uncompressed, err := io.ReadAll(gzReader); err == nil {
					respBody = uncompressed
					resp.Header.Del("Content-Encoding")
				}
				gzReader.Close()
			}
		}

		resp.Header.Del("Transfer-Encoding")
		resp.Header.Del("Content-Encoding")
		resp.Header.Set("Content-Length", strconv.Itoa(len(respBody)))

		onSuccess(respBody, nil, nil)

		outHeader := resp.Header.Clone()
		if outHeader == nil {
			outHeader = make(http.Header)
		}

		return &http.Response{
			StatusCode:    resp.StatusCode,
			Status:        resp.Status,
			Proto:         "HTTP/1.1",
			ProtoMajor:    1,
			ProtoMinor:    1,
			Header:        outHeader,
			Body:          io.NopCloser(bytes.NewBuffer(respBody)),
			ContentLength: int64(len(respBody)),
			Request:       req,
		}, nil
	}

	resp.Proto = "HTTP/1.1"
	resp.ProtoMajor = 1
	resp.ProtoMinor = 1

	if resp.Body != nil {
		resp.Body = newRecordingBody(resp.Body, startTime, isStreaming, onSuccess, onError)
	} else {
		onSuccess(nil, nil, nil)
	}

	return resp, nil
}

func (i *HTTPInterceptor) recordRoundTrip(req *http.Request) (*http.Response, error) {
	// Read the request body
	var reqBodyBytes []byte
	if req.Body != nil {
		var err error
		reqBodyBytes, err = io.ReadAll(req.Body)
		if err != nil {
			return nil, fmt.Errorf("record: failed to read request body: %w", err)
		}
		req.Body = io.NopCloser(bytes.NewBuffer(reqBodyBytes))
	}

	normalizedURL := i.normalizeURL(req.URL.String())
	correlatedSpanId, branchId, localSeq := extractAndStripAeroHeaders(req)

	isOverridden := false
	if i.OverrideConfig != nil && !i.overrideApplied && i.OverrideConfig.PromptText != "" {
		shouldOverride := false
		if correlatedSpanId != "" && (correlatedSpanId == i.OverrideConfig.ForkFromSpanId || (i.OverrideConfig.Overrides != nil && i.OverrideConfig.Overrides[correlatedSpanId] != "")) {
			shouldOverride = true
		} else if i.OverrideConfig.OriginalPromptText != "" {
			cleanOrig := stripRolePrefix(i.OverrideConfig.OriginalPromptText)
			prefixLen := len(cleanOrig)
			if prefixLen > 30 {
				prefixLen = 30
			}
			if cleanOrig != "" && bytes.Contains(reqBodyBytes, []byte(cleanOrig[:prefixLen])) {
				shouldOverride = true
			}
		}

		if shouldOverride {
			if rewritten, ok := RewriteRequestBodyPrompt(reqBodyBytes, i.OverrideConfig.OriginalPromptText, i.OverrideConfig.PromptText); ok {
				reqBodyBytes = rewritten
				req.Body = io.NopCloser(bytes.NewBuffer(rewritten))
				req.ContentLength = int64(len(rewritten))
				req.Header.Set("Content-Length", strconv.Itoa(len(rewritten)))
				isOverridden = true
				i.overrideApplied = true
				fmt.Printf("%s[RECORD] Rewrote request body with prompt override: %s%s\n",
					colorCyan, req.URL.String(), colorReset)
			}
		}
	}

	fmt.Printf("%s[RECORD]%s Proxying HTTP: %s %s\n",
		colorCyan, colorReset, req.Method, req.URL.String())

	return i.executeAndRecordLive(req, reqBodyBytes, normalizedURL, correlatedSpanId, branchId, localSeq, "live_record", "", isOverridden)
}

// stripRolePrefix removes leading role tags like "human: ", "user: ", "system: ", "assistant: "
// that telemetry frameworks often prepend when serializing chat history to a trace span.
func stripRolePrefix(s string) string {
	trimmed := strings.TrimSpace(s)
	lower := strings.ToLower(trimmed)
	for _, p := range []string{"human:", "user:", "system:", "assistant:"} {
		if strings.HasPrefix(lower, p) {
			return strings.TrimSpace(trimmed[len(p):])
		}
	}
	return trimmed
}

type labeledRoleBlock struct {
	role    string // "system" | "user" | "assistant"
	content string
}

// parseLabeledRoleBlocks splits multi-role trace prompt text like:
//   "system: ...\nuser: ..."
// into separate role blocks so rewriting never duplicates `system:` into `user:`.
func parseLabeledRoleBlocks(s string) []labeledRoleBlock {
	lines := strings.Split(strings.ReplaceAll(s, "\r\n", "\n"), "\n")
	var blocks []labeledRoleBlock
	var curRole string
	var curLines []string

	flush := func() {
		if curRole != "" {
			blocks = append(blocks, labeledRoleBlock{
				role:    curRole,
				content: strings.TrimSpace(strings.Join(curLines, "\n")),
			})
			curRole = ""
			curLines = nil
		}
	}

	for _, line := range lines {
		lower := strings.ToLower(strings.TrimLeft(line, " \t"))
		matched := ""
		rest := ""
		for _, p := range []struct {
			prefix string
			role   string
		}{
			{"system:", "system"},
			{"user:", "user"},
			{"human:", "user"},
			{"assistant:", "assistant"},
		} {
			if strings.HasPrefix(lower, p.prefix) {
				trimmed := strings.TrimLeft(line, " \t")
				matched = p.role
				rest = strings.TrimSpace(trimmed[len(p.prefix):])
				break
			}
		}
		if matched != "" {
			flush()
			curRole = matched
			curLines = []string{rest}
		} else if curRole != "" {
			curLines = append(curLines, line)
		} else {
			return nil
		}
	}
	flush()
	return blocks
}

// RewriteRequestBodyPrompt inspects an outbound LLM request body and updates the prompt content.
func RewriteRequestBodyPrompt(body []byte, originalPrompt, newPrompt string) ([]byte, bool) {
	if len(body) == 0 || newPrompt == "" {
		return body, false
	}

	cleanNew := stripRolePrefix(newPrompt)
	cleanOrig := stripRolePrefix(originalPrompt)

	var payload map[string]any
	if err := json.Unmarshal(body, &payload); err == nil {
		// 1. Check for "messages" array (standard Chat Completions API)
		if rawMsgs, ok := payload["messages"].([]any); ok && len(rawMsgs) > 0 {
			// 1a. Multi-role labeled prompt (e.g. "system: ...\nuser: ...") — update only matching role message(s).
			newBlocks := parseLabeledRoleBlocks(newPrompt)
			if len(newBlocks) >= 2 {
				origBlocks := parseLabeledRoleBlocks(originalPrompt)
				changed := false
				for bi, nb := range newBlocks {
					// Skip unchanged role blocks when original blocks align (preserves dynamic system prompts).
					if bi < len(origBlocks) && origBlocks[bi].role == nb.role && origBlocks[bi].content == nb.content {
						continue
					}
					for i := len(rawMsgs) - 1; i >= 0; i-- {
						m, ok := rawMsgs[i].(map[string]any)
						if !ok {
							continue
						}
						role, _ := m["role"].(string)
						normRole := strings.ToLower(role)
						if normRole == "human" {
							normRole = "user"
						}
						if normRole == nb.role {
							m["content"] = nb.content
							changed = true
							break
						}
					}
				}
				if changed {
					if newBytes, err := json.Marshal(payload); err == nil {
						return newBytes, true
					}
				}
				return body, false
			}

			// 1b. Single-message prompt update.
			targetIdx := -1
			for i := len(rawMsgs) - 1; i >= 0; i-- {
				if m, ok := rawMsgs[i].(map[string]any); ok {
					content, _ := m["content"].(string)
					role, _ := m["role"].(string)
					if cleanOrig != "" {
						if content == cleanOrig || strings.Contains(content, cleanOrig) || strings.Contains(cleanOrig, content) {
							targetIdx = i
							break
						}
					}
					if targetIdx == -1 && (role == "user" || role == "human") {
						targetIdx = i
					}
				}
			}

			if targetIdx == -1 {
				targetIdx = len(rawMsgs) - 1
			}

			if targetIdx >= 0 && targetIdx < len(rawMsgs) {
				if m, ok := rawMsgs[targetIdx].(map[string]any); ok {
					m["content"] = cleanNew
					newBytes, err := json.Marshal(payload)
					if err == nil {
						return newBytes, true
					}
				}
			}
		}

		// 2. Check for "prompt" field (Completions API)
		if _, ok := payload["prompt"]; ok {
			payload["prompt"] = cleanNew
			newBytes, err := json.Marshal(payload)
			if err == nil {
				return newBytes, true
			}
		}
	}

	// 3. Fallback: Byte substring replacement if cleanOrig is present in body
	if cleanOrig != "" && bytes.Contains(body, []byte(cleanOrig)) {
		newBytes := bytes.Replace(body, []byte(cleanOrig), []byte(cleanNew), 1)
		return newBytes, true
	}

	return body, false
}

func (i *HTTPInterceptor) ensureCassetteIndex() {
	i.idxOnce.Do(func() {
		i.cassetteIdx = newCassetteIndex(i.CurrentRun.Steps, i.normalizeURL, i.Normalization)
	})
}

func isSameOrDescendantBranch(branchId, ancestor string) bool {
	if branchId == "" || ancestor == "" {
		return false
	}
	return branchId == ancestor ||
		strings.HasPrefix(branchId, ancestor+".") ||
		strings.HasPrefix(branchId, ancestor+"[")
}

func (i *HTTPInterceptor) isBranchLiveLocked(branchId string) bool {
	if i.liveForkActive {
		return true
	}
	if len(i.liveForkBranches) == 0 {
		return false
	}
	for fb := range i.liveForkBranches {
		if isSameOrDescendantBranch(branchId, fb) {
			return true
		}
	}
	return false
}

// hasUnusedSiblingBranchLocked returns true if the cassette still contains at least one
// unconsumed HTTP step belonging to a branch unrelated to any diverged fork branch.
func (i *HTTPInterceptor) hasUnusedSiblingBranchLocked() bool {
	if i.CurrentRun == nil || i.cassetteIdx == nil {
		return false
	}
	i.cassetteIdx.mu.Lock()
	defer i.cassetteIdx.mu.Unlock()
	for idx, step := range i.CurrentRun.Steps {
		if step.Type != core.StepTypeHTTP || step.Response == nil {
			continue
		}
		if i.cassetteIdx.used[idx] {
			continue
		}
		b := step.Response.BranchId
		if b == "" {
			continue
		}
		isDiverged := false
		for fb := range i.liveForkBranches {
			if isSameOrDescendantBranch(b, fb) {
				isDiverged = true
				break
			}
		}
		if !isDiverged {
			return true
		}
	}
	return false
}

func (i *HTTPInterceptor) activateLiveForkLatch(branchId string) {
	i.mu.Lock()
	defer i.mu.Unlock()
	if branchId == "" {
		i.liveForkActive = true
		return
	}
	if i.liveForkBranches == nil {
		i.liveForkBranches = make(map[string]bool)
	}
	i.liveForkBranches[branchId] = true
	if !i.hasUnusedSiblingBranchLocked() {
		i.liveForkActive = true
	}
}

func (i *HTTPInterceptor) isBranchLive(branchId string) bool {
	i.mu.Lock()
	defer i.mu.Unlock()
	return i.isBranchLiveLocked(branchId)
}

// FinalizeReplaySteps returns strictly [replayed pre-fork steps] + [new live post-fork steps]
// and updates CurrentRun.Steps when a replay/fork executed live calls.
func (i *HTTPInterceptor) FinalizeReplaySteps() []core.Step {
	i.mu.Lock()
	defer i.mu.Unlock()
	out := make([]core.Step, 0, len(i.replayedSteps)+len(i.liveSteps))
	out = append(out, i.replayedSteps...)
	out = append(out, i.liveSteps...)
	if i.CurrentRun != nil && i.Mode == ModeReplay && i.NetworkCallCount > 0 {
		i.CurrentRun.Steps = out
	}
	return out
}

func (i *HTTPInterceptor) replayRoundTrip(req *http.Request) (*http.Response, error) {
	// Build the hashed index once (O(n) build, O(1) lookup thereafter)
	i.ensureCassetteIndex()

	// Read incoming request body
	var incomingReqBodyBytes []byte
	if req.Body != nil {
		var err error
		incomingReqBodyBytes, err = io.ReadAll(req.Body)
		if err != nil {
			return nil, fmt.Errorf("replay: failed to read request body: %w", err)
		}
		req.Body = io.NopCloser(bytes.NewBuffer(incomingReqBodyBytes))
	}

	normalizedURL := i.normalizeURL(req.URL.String())
	correlatedSpanId, branchId, localSeq := extractAndStripAeroHeaders(req)
	reqKey := StructuralRequestKey(branchId, localSeq, req.Method, normalizedURL, incomingReqBodyBytes, i.Normalization)

	isOverridden := false
	forceLiveFork := false
	var appliedInf map[string]any
	applyInference := func(bodyBytes []byte) ([]byte, bool) {
		if i.OverrideConfig == nil || i.OverrideConfig.InferenceOverrides == nil || i.OverrideConfig.InferenceOverrides.IsEmpty() {
			return bodyBytes, false
		}
		newPath, newBody, applied, err := rewriter.RewriteInferenceParams(req, bodyBytes, *i.OverrideConfig.InferenceOverrides)
		if err != nil {
			fmt.Printf("%s[REPLAY] Warning: inference override failed: %v%s\n", colorYellow, err, colorReset)
			return bodyBytes, false
		}
		if len(applied) == 0 {
			return bodyBytes, false
		}
		if req.URL != nil && newPath != "" && newPath != req.URL.Path {
			req.URL.Path = newPath
			normalizedURL = i.normalizeURL(req.URL.String())
		}
		req.Body = io.NopCloser(bytes.NewBuffer(newBody))
		req.ContentLength = int64(len(newBody))
		req.Header.Del("Transfer-Encoding")
		req.Header.Set("Content-Length", strconv.Itoa(len(newBody)))
		reqKey = StructuralRequestKey(branchId, localSeq, req.Method, normalizedURL, newBody, i.Normalization)
		appliedInf = applied
		return newBody, true
	}

	spanMatched := false
	if i.OverrideConfig != nil {
		spanMatched = correlatedSpanId != "" && (correlatedSpanId == i.OverrideConfig.ForkFromSpanId || (i.OverrideConfig.Overrides != nil && i.OverrideConfig.Overrides[correlatedSpanId] != ""))
	}
	isSameForkSpanRetry := spanMatched && i.overrideSpanId != "" && correlatedSpanId == i.overrideSpanId

	if i.OverrideConfig != nil && (!i.overrideApplied || isSameForkSpanRetry) {
		shouldOverride := spanMatched
		if !shouldOverride && i.OverrideConfig.PromptText != "" && i.OverrideConfig.OriginalPromptText != "" {
			cleanOrig := stripRolePrefix(i.OverrideConfig.OriginalPromptText)
			prefixLen := len(cleanOrig)
			if prefixLen > 30 {
				prefixLen = 30
			}
			if cleanOrig != "" && bytes.Contains(incomingReqBodyBytes, []byte(cleanOrig[:prefixLen])) {
				shouldOverride = true
			}
		}

		if shouldOverride {
			if spanMatched {
				forceLiveFork = true
				i.overrideSpanId = correlatedSpanId
			}
			if i.OverrideConfig.PromptText != "" {
				if rewritten, ok := RewriteRequestBodyPrompt(incomingReqBodyBytes, i.OverrideConfig.OriginalPromptText, i.OverrideConfig.PromptText); ok {
					incomingReqBodyBytes = rewritten
					req.Body = io.NopCloser(bytes.NewBuffer(rewritten))
					req.ContentLength = int64(len(rewritten))
					req.Header.Del("Transfer-Encoding")
					req.Header.Set("Content-Length", strconv.Itoa(len(rewritten)))
					reqKey = StructuralRequestKey(branchId, localSeq, req.Method, normalizedURL, rewritten, i.Normalization)
					isOverridden = true
					i.overrideApplied = true
					forceLiveFork = true
					fmt.Printf("%s[REPLAY] Rewrote request body with prompt override: %s (key: %s...)%s\n",
						colorCyan, req.URL.String(), reqKey[:8], colorReset)
				}
			}
			if i.OverrideConfig.InferenceOverrides != nil && !i.OverrideConfig.InferenceOverrides.IsEmpty() {
				if updatedBody, ok := applyInference(incomingReqBodyBytes); ok {
					incomingReqBodyBytes = updatedBody
					isOverridden = true
					i.overrideApplied = true
					forceLiveFork = true
					fmt.Printf("%s[REPLAY] Applied inference overrides (%s) on forked span: %s%s\n",
						colorCyan, i.OverrideConfig.InferenceOverrides.EffectiveScope(), req.URL.String(), colorReset)
				}
			}
		}
	}

	if forceLiveFork {
		i.activateLiveForkLatch(branchId)
		fmt.Printf("%s[REPLAY] Executing forked span live (sticky latch armed): %s %s%s\n",
			colorCyan, req.Method, req.URL.String(), colorReset)
		return i.executeAndRecordLive(req, incomingReqBodyBytes, normalizedURL, correlatedSpanId, branchId, localSeq, "fallback", "replay_safe", isOverridden || forceLiveFork, appliedInf)
	}

	// Sticky branch-level (or global) live latch: once forked, bypass parent cache unconditionally.
	if i.isBranchLive(branchId) {
		downstreamOverride := false
		if i.OverrideConfig != nil && i.OverrideConfig.InferenceOverrides != nil &&
			i.OverrideConfig.InferenceOverrides.EffectiveScope() == "node_and_downstream" {
			if updatedBody, ok := applyInference(incomingReqBodyBytes); ok {
				incomingReqBodyBytes = updatedBody
				downstreamOverride = true
				fmt.Printf("%s[REPLAY] Applied downstream inference overrides on %s%s\n",
					colorCyan, req.URL.String(), colorReset)
			}
		}
		fmt.Printf("%s[REPLAY] Sticky live latch active — bypassing parent cache: %s %s%s\n",
			colorCyan, req.Method, req.URL.String(), colorReset)
		return i.executeAndRecordLive(req, incomingReqBodyBytes, normalizedURL, correlatedSpanId, branchId, localSeq, "fallback", "replay_safe", downstreamOverride, appliedInf)
	}

	// must_execute: if host is in live-hosts list, always forward live
	if i.isLiveHost(req.URL.Host) {
		fmt.Printf("%s[REPLAY] must_execute: %s %s (matches live-host pattern)%s\n",
			colorYellow, req.Method, req.URL.String(), colorReset)
		return i.executeAndRecordLive(req, incomingReqBodyBytes, normalizedURL, correlatedSpanId, branchId, localSeq, "must_execute", "must_execute", false)
	}

	// O(1) hash-map lookup (with optional --skip-transient-errors skipping 429/502/503/529)
	startLookup := time.Now()
	matchIdx := i.cassetteIdx.lookup(reqKey)
	if i.SkipTransientErrors {
		lastTransientIdx := -1
		for matchIdx >= 0 {
			candidate := i.CurrentRun.Steps[matchIdx]
			if candidate.Response != nil && (candidate.Response.TransientRetry || IsTransientHTTPStatus(candidate.Response.StatusCode)) {
				lastTransientIdx = matchIdx
				nextIdx := i.cassetteIdx.lookup(reqKey)
				if nextIdx < 0 {
					// No subsequent non-transient retry recorded; return the transient step itself.
					matchIdx = lastTransientIdx
					break
				}
				matchIdx = nextIdx
				continue
			}
			break
		}
	}
	lookupMs := float64(time.Since(startLookup).Microseconds()) / 1000.0

	if matchIdx >= 0 {
		step := i.CurrentRun.Steps[matchIdx]
		recordedResp := step.Response
		stepTransient := recordedResp.TransientRetry || IsTransientHTTPStatus(recordedResp.StatusCode)
		recordedToolsHash := ""
		if step.Request != nil {
			recordedToolsHash = step.Request.ToolsSchemaHash
			if recordedToolsHash == "" {
				recordedToolsHash = ToolSchemaHash(step.Request.Body)
			}
		}
		currentToolsHash := ToolSchemaHash(incomingReqBodyBytes)
		toolSchemaDrift := recordedToolsHash != "" && currentToolsHash != "" && recordedToolsHash != currentToolsHash
		if toolSchemaDrift {
			fmt.Printf("%s[REPLAY] WARNING: Tool-schema drift detected on %s (recorded: %s..., current: %s...)%s\n",
				colorYellow, req.URL.String(), recordedToolsHash[:8], currentToolsHash[:8], colorReset)
		}
		fmt.Printf("%s[REPLAY] Cache hit: %s %s (key: %s..., step: %d, lookup: %.3fms)%s\n",
			colorGreen, req.Method, req.URL.String(), reqKey[:8], matchIdx, lookupMs, colorReset)

		i.mu.Lock()
		i.replayedSteps = append(i.replayedSteps, step)
		i.AnnotationLog = append(i.AnnotationLog, AnnotationEntry{
			RequestKey:         reqKey,
			RequestURL:         sanitizeURL(req.URL.String()),
			CorrelatedSpanId:   correlatedSpanId,
			BranchId:           branchId,
			LocalSeq:           localSeq,
			ReplaySource:       "cache",
			CachedReplay:       true,
			ReplayLatencyMs:    lookupMs,
			StreamingPreserved: recordedResp.StreamingPreserved,
			Decision:           "cache_hit",
			EffectiveClass:     "replay_safe",
			Overridden:         isOverridden,
			TransientRetry:     stepTransient,
			ToolSchemaDrift:    toolSchemaDrift,
			RecordedToolsHash:  recordedToolsHash,
			CurrentToolsHash:   currentToolsHash,
		})
		i.mu.Unlock()

		// Reconstruct streaming response if chunks were preserved
		var body io.ReadCloser
		if recordedResp.StreamingPreserved && len(recordedResp.Chunks) > 0 {
			body = newChunkedReplayReader(recordedResp.Chunks, recordedResp.ChunkDelaysMs, i.RealtimePlayback)
		} else {
			body = io.NopCloser(bytes.NewBuffer(recordedResp.Body))
		}

		outHeader := recordedResp.Headers.Clone()
		if outHeader == nil {
			outHeader = make(http.Header)
		}
		outHeader.Del("Transfer-Encoding")
		outHeader.Del("Content-Encoding")
		outHeader.Set("Content-Length", strconv.Itoa(len(recordedResp.Body)))

		return &http.Response{
			StatusCode:    recordedResp.StatusCode,
			Status:        recordedResp.Status,
			Proto:         "HTTP/1.1",
			ProtoMajor:    1,
			ProtoMinor:    1,
			Header:        outHeader,
			Body:          body,
			ContentLength: int64(len(recordedResp.Body)),
			Request:       req,
		}, nil
	}

	// Cache miss
	if i.Fallback {
		fmt.Printf("%s[REPLAY] Cache miss — fallback to live: %s %s%s\n",
			colorYellow, req.Method, req.URL.String(), colorReset)
		return i.executeAndRecordLive(req, incomingReqBodyBytes, normalizedURL, correlatedSpanId, branchId, localSeq, "fallback", "replay_safe", false)
	}

	fmt.Printf("%s[REPLAY] ERROR: No cache entry for %s %s (key: %s...)%s\n",
		colorRed, req.Method, req.URL.String(), reqKey[:8], colorReset)
	i.mu.Lock()
	i.AnnotationLog = append(i.AnnotationLog, AnnotationEntry{
		RequestKey:       reqKey,
		CorrelatedSpanId: correlatedSpanId,
		ReplaySource:     "live",
		Decision:         "cache_miss_error",
	})
	i.mu.Unlock()
	return nil, fmt.Errorf("replay error: no matching recorded step found for request %s %s (key: %s)",
		req.Method, req.URL.String(), reqKey)
}

func (i *HTTPInterceptor) normalizeURL(uStr string) string {
	return NormalizeURLForKey(uStr, i.IgnoreQueryParams)
}

// chunkedReplayReader replays chunk bytes in order with discrete chunk boundaries and optional timing reconstruction.
type chunkedReplayReader struct {
	chunks      [][]byte
	chunkDelays []int64
	chunkIdx    int
	chunkOff    int
	realtime    bool
}

// NewChunkedReplayReader creates an io.ReadCloser that emits chunks one by one.
func NewChunkedReplayReader(chunks [][]byte, chunkDelays []int64, realtime bool) io.ReadCloser {
	return &chunkedReplayReader{
		chunks:      chunks,
		chunkDelays: chunkDelays,
		chunkIdx:    0,
		chunkOff:    0,
		realtime:    realtime,
	}
}

func newChunkedReplayReader(chunks [][]byte, chunkDelays []int64, realtime bool) io.ReadCloser {
	return NewChunkedReplayReader(chunks, chunkDelays, realtime)
}

func (r *chunkedReplayReader) Read(p []byte) (int, error) {
	if r.chunkIdx >= len(r.chunks) {
		return 0, io.EOF
	}

	currentChunk := r.chunks[r.chunkIdx]

	// When entering a new chunk (chunkOff == 0), apply its recorded timing delay (TTFT for chunk 0, inter-chunk delay for subsequent chunks)
	if r.chunkOff == 0 && r.realtime {
		delay := time.Duration(0)
		if r.chunkIdx < len(r.chunkDelays) && r.chunkDelays[r.chunkIdx] > 0 {
			delay = time.Duration(r.chunkDelays[r.chunkIdx]) * time.Millisecond
		} else {
			delay = 5 * time.Millisecond
		}
		if delay > 0 {
			time.Sleep(delay)
		}
	}

	remaining := len(currentChunk) - r.chunkOff
	if remaining <= 0 {
		r.chunkIdx++
		r.chunkOff = 0
		if r.chunkIdx >= len(r.chunks) {
			return 0, io.EOF
		}
		return r.Read(p)
	}

	toCopy := len(p)
	if toCopy > remaining {
		toCopy = remaining
	}
	copy(p, currentChunk[r.chunkOff:r.chunkOff+toCopy])
	r.chunkOff += toCopy

	// If we reached the end of this chunk, advance to the next chunk for the subsequent Read call
	if r.chunkOff >= len(currentChunk) {
		r.chunkIdx++
		r.chunkOff = 0
	}

	return toCopy, nil
}

func (r *chunkedReplayReader) Close() error {
	r.chunkIdx = len(r.chunks)
	return nil
}

// NormalizeURLForKey is exported for use in tests and benchmarks.
func NormalizeURLForKey(rawURL string, ignoreParams []string) string {
	u, err := url.Parse(rawURL)
	if err != nil {
		return rawURL
	}
	q := u.Query()
	for _, p := range ignoreParams {
		q.Del(p)
	}
	keys := make([]string, 0, len(q))
	for k := range q {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	sorted := url.Values{}
	for _, k := range keys {
		vals := q[k]
		sort.Strings(vals)
		sorted[k] = vals
	}
	u.RawQuery = sorted.Encode()
	u.Scheme = strings.ToLower(u.Scheme)
	u.Host = strings.ToLower(u.Host)
	return u.String()
}

// LoadOverrideFile loads prompt and span overrides from a JSON file.
func (i *HTTPInterceptor) LoadOverrideFile(filePath string) error {
	data, err := os.ReadFile(filePath)
	if err != nil {
		return err
	}
	var cfg OverrideConfig
	if err := json.Unmarshal(data, &cfg); err != nil {
		return err
	}
	i.OverrideConfig = &cfg
	return nil
}

// LoadNormalizationFile loads transient token masking and header stripping rules from JSON.
func (i *HTTPInterceptor) LoadNormalizationFile(filePath string) error {
	data, err := os.ReadFile(filePath)
	if err != nil {
		return err
	}
	var cfg NormalizationConfig
	if err := json.Unmarshal(data, &cfg); err != nil {
		return err
	}
	def := defaultNormalizationConfig()
	if len(cfg.StripHeaders) == 0 {
		cfg.StripHeaders = def.StripHeaders
	}
	if len(cfg.MaskJSONKeys) == 0 {
		cfg.MaskJSONKeys = def.MaskJSONKeys
	}
	if len(cfg.MaskRegexes) == 0 {
		cfg.MaskRegexes = def.MaskRegexes
	}
	cfg.compile()
	i.Normalization = &cfg
	for _, h := range cfg.StripHeaders {
		if !strings.HasSuffix(h, "*") {
			i.IgnoreHeaders = append(i.IgnoreHeaders, h)
		}
	}
	return nil
}

// WriteAnnotationLog serializes the annotation log to JSON. Called by the Orchestrator
// via --annotation-log flag after a run completes.
func (i *HTTPInterceptor) WriteAnnotationLog() []byte {
	i.mu.Lock()
	defer i.mu.Unlock()
	data, _ := json.Marshal(i.AnnotationLog)
	return data
}
