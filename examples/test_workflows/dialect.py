"""
AeroGraph v0.5.4 Example 3: Multi-Dialect Wire-Shape Smoke Test (OpenAI / Anthropic / Gemini)

What this tests in AeroGraph v0.5.4:
1. Host-agnostic Wire-Shape Fingerprinting (works even with custom gateways like OpenRouter/LiteLLM).
2. Recorded-Field Mirroring (max_tokens vs max_completion_tokens vs generationConfig.maxOutputTokens).
3. Protocol safety guards (Anthropic `anthropic-version: 2026-10-21` blocks temperature/top_p injection;
   Gemini rewrites the model in the URL path `/models/<model>:generateContent`).

Set whichever API key(s) you have — the script skips providers without keys:
  OPENROUTER_API_KEY / OPENAI_API_KEY
  ANTHROPIC_API_KEY
  GEMINI_API_KEY
"""

import os
import sys
import time
from pathlib import Path
import httpx

# Prefer local monorepo SDK over any older installed wheel when run directly.
_LOCAL_SDK_SRC = Path(__file__).resolve().parents[2] / "python" / "aerograph-sdk" / "src"
if _LOCAL_SDK_SRC.is_dir():
    sys.path.insert(0, str(_LOCAL_SDK_SRC))

from aerograph_sdk import FlightRecorder, span_context
from aerograph_sdk.telemetry.mapper import TelemetryBlock, extract_provider_usage, map_model_info


def _load_dotenv_upward() -> None:
    """Load nearest .env from cwd or script parents without overriding existing/proxy vars."""
    protected_prefixes = ("AEROGRAPH_", "AFR_", "AEROREPL_")
    protected_keys = {"HTTP_PROXY", "HTTPS_PROXY", "http_proxy", "https_proxy", "ALL_PROXY", "NO_PROXY", "SSL_CERT_FILE", "REQUESTS_CA_BUNDLE"}
    search_roots = [Path.cwd(), *Path.cwd().parents, Path(__file__).resolve().parent, *Path(__file__).resolve().parents]
    seen: set[Path] = set()
    for d in search_roots:
        env_file = d / ".env"
        if env_file in seen or not env_file.is_file():
            continue
        seen.add(env_file)
        try:
            for raw in env_file.read_text(encoding="utf-8").splitlines():
                line = raw.strip()
                if not line or line.startswith("#") or "=" not in line:
                    continue
                if line.startswith("export "):
                    line = line[7:].strip()
                key, val = line.split("=", 1)
                key, val = key.strip(), val.strip()
                if len(val) >= 2 and val[0] == val[-1] and val[0] in ('"', "'"):
                    val = val[1:-1]
                if not key or key in os.environ or key in protected_keys or key.startswith(protected_prefixes):
                    continue
                os.environ[key] = val
            break  # Stop at nearest .env so parent folders don't leak unrelated keys
        except Exception:
            pass


_load_dotenv_upward()

recorder = FlightRecorder(
    endpoint=os.getenv("AEROGRAPH_ENDPOINT", "http://127.0.0.1:4317"),
    trace_id=os.getenv("AFR_TRACE_ID") or None,
    actor={"id": "multi-dialect-smoke", "name": "Multi-Dialect Smoke Test"},
    project_id=os.getenv("AEROGRAPH_PROJECT_ID", "test-workflows"),
    environment=os.getenv("AEROGRAPH_ENV", "development"),
)

PROMPT = "Why is HTTP proxy replay better than temperature=0?"


def call_openai_compatible(root_span_id: str) -> None:
    api_key = os.getenv("OPENROUTER_API_KEY") or os.getenv("OPENAI_API_KEY")
    if not api_key:
        print("[SKIP] OpenAI/OpenRouter (no API key)")
        return

    is_openrouter = bool(os.getenv("OPENROUTER_API_KEY"))
    model = os.getenv("AEROGRAPH_TEST_MODEL") or (
        os.getenv("OPENROUTER_MODEL") or "openrouter/free" if is_openrouter else "gpt-4o-mini"
    )
    openrouter_base = (os.getenv("OPENROUTER_BASE_URL") or "https://openrouter.ai/api/v1").rstrip("/")
    url = (
        f"{openrouter_base}/chat/completions"
        if is_openrouter
        else "https://api.openai.com/v1/chat/completions"
    )
    payload = {
        "model": model,
        "temperature": 0.5,
        "max_completion_tokens": 80,  # AeroGraph mirrors `max_completion_tokens` (not `max_tokens`)!
        "messages": [
            {"role": "system", "content": "Answer in one short sentence."},
            {"role": "user", "content": PROMPT},
        ],
    }

    sp = recorder.new_span_id()
    recorder.prompt(
        span_id=sp,
        parent_span_id=root_span_id,
        title="openai_chat (max_completion_tokens)",
        text=PROMPT,
        telemetry=TelemetryBlock(model=map_model_info({"name": model})),
    )
    t0 = time.perf_counter()
    with span_context(sp, "root.openai_chat"):
        r = httpx.post(url, headers={"Authorization": f"Bearer {api_key}"}, json=payload, timeout=30)
    r.raise_for_status()
    data = r.json()
    text = data["choices"][0]["message"]["content"]
    recorder.response(
        parent_span_id=sp,
        title="openai_chat Response",
        text=text,
        telemetry=TelemetryBlock(
            model=map_model_info({"name": data.get("model") or model}),
            usage=extract_provider_usage(data),
            duration_ms=int((time.perf_counter() - t0) * 1000),
        ),
    )
    print("[openai_chat]", text)


def call_anthropic(root_span_id: str) -> None:
    api_key = os.getenv("ANTHROPIC_API_KEY")
    if not api_key:
        print("[SKIP] Anthropic (no ANTHROPIC_API_KEY)")
        return

    model = "claude-sonnet-4-5"
    payload = {
        "model": model,
        "max_tokens": 120,
        "system": [{"type": "text", "text": "Answer in one short sentence."}],
        "messages": [{"role": "user", "content": PROMPT}],
    }

    sp = recorder.new_span_id()
    recorder.prompt(
        span_id=sp,
        parent_span_id=root_span_id,
        title="anthropic_messages (2026-10-21)",
        text=PROMPT,
        telemetry=TelemetryBlock(model=map_model_info({"name": model})),
    )
    t0 = time.perf_counter()
    with span_context(sp, "root.anthropic_messages"):
        r = httpx.post(
            "https://api.anthropic.com/v1/messages",
            headers={
                "x-api-key": api_key,
                "anthropic-version": "2026-10-21",  # Guard: AeroGraph must NOT inject temperature here!
            },
            json=payload,
            timeout=30,
        )
    r.raise_for_status()
    data = r.json()
    text = data["content"][0]["text"]
    recorder.response(
        parent_span_id=sp,
        title="anthropic_messages Response",
        text=text,
        telemetry=TelemetryBlock(
            model=map_model_info({"name": data.get("model") or model}),
            usage=extract_provider_usage(data),
            duration_ms=int((time.perf_counter() - t0) * 1000),
        ),
    )
    print("[anthropic_messages]", text)


def call_gemini(root_span_id: str) -> None:
    api_key = os.getenv("GEMINI_API_KEY") or os.getenv("GOOGLE_API_KEY")
    if not api_key:
        print("[SKIP] Gemini (no GEMINI_API_KEY / GOOGLE_API_KEY)")
        return

    model = "gemini-3.5-flash-lite"
    url = f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"
    payload = {
        "systemInstruction": {"parts": [{"text": "Answer in one short sentence."}]},
        "contents": [{"role": "user", "parts": [{"text": PROMPT}]}],
        "generationConfig": {
            "temperature": 0.4,
            "maxOutputTokens": 120,
        },
    }

    sp = recorder.new_span_id()
    recorder.prompt(
        span_id=sp,
        parent_span_id=root_span_id,
        title="gemini_generate (URL-path model)",
        text=PROMPT,
        telemetry=TelemetryBlock(model=map_model_info({"name": model})),
    )
    t0 = time.perf_counter()
    with span_context(sp, "root.gemini_generate"):
        r = httpx.post(url, headers={"x-goog-api-key": api_key}, json=payload, timeout=30)
    r.raise_for_status()
    data = r.json()
    text = data["candidates"][0]["content"]["parts"][0]["text"]
    recorder.response(
        parent_span_id=sp,
        title="gemini_generate Response",
        text=text,
        telemetry=TelemetryBlock(
            model=map_model_info({"name": model}),
            usage=extract_provider_usage(data),
            duration_ms=int((time.perf_counter() - t0) * 1000),
        ),
    )
    print("[gemini_generate]", text)


def main() -> None:
    root_span_id = recorder.new_span_id()
    recorder.note(
        span_id=root_span_id,
        parent_span_id=None,
        title="Multi-Dialect Smoke Test",
        payload={"workflow": "multi_dialect_smoke"},
    )
    try:
        call_openai_compatible(root_span_id)
        call_anthropic(root_span_id)
        call_gemini(root_span_id)
    finally:
        recorder.flush()


if __name__ == "__main__":
    main()
