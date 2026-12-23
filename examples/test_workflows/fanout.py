"""
AeroGraph v0.5.4 Example 1: Parallel Fan-Out RAG + Model Swapping & Sticky Live Latch

What this tests in AeroGraph v0.5.4:
1. ThreadPoolExecutor context propagation (X-AeroGraph-Span-Id / BranchId / LocalSeq).
2. Transient token masking (datetime.now() + uuid4() in system prompt still hits $0.00 cache).
3. Sticky Live Latch (Step 1): After forking the Synthesize node, the fixed-prompt
   Final QA Check step MUST run live instead of hitting the parent's old post-fork cache.
4. Model Swapping & Inference Tuning (Step 5): Fork the Synthesize prompt node in
   ForkResumeModal, swap `model` or lower `temperature` / `max_tokens` (try both
   "This node only" and "Node + downstream"), and compare cost/tokens/Myers diff.

Works with OpenAI, OpenRouter, LiteLLM, Azure, or Ollama automatically.
"""

import os
import sys
import time
import uuid
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from pathlib import Path
from openai import OpenAI

# Prefer local monorepo SDK over any older installed wheel when run directly.
_LOCAL_SDK_SRC = Path(__file__).resolve().parents[2] / "python" / "aerograph-sdk" / "src"
if _LOCAL_SDK_SRC.is_dir():
    sys.path.insert(0, str(_LOCAL_SDK_SRC))

from aerograph_sdk import FlightRecorder, span_context, child_branch_id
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

PROVIDER_PREF = (os.getenv("AEROGRAPH_TEST_PROVIDER") or "").strip().lower()
OPENROUTER_KEY = os.getenv("OPENROUTER_API_KEY")
OPENAI_KEY = os.getenv("OPENAI_API_KEY")
GEMINI_KEY = os.getenv("GEMINI_API_KEY") or os.getenv("GOOGLE_API_KEY")

if PROVIDER_PREF == "gemini" and GEMINI_KEY:
    API_KEY = GEMINI_KEY
    BASE_URL = "https://generativelanguage.googleapis.com/v1beta/openai/"
    MODEL = os.getenv("AEROGRAPH_TEST_MODEL") or "gemini-3.5-flash-lite"
elif PROVIDER_PREF == "openrouter" and OPENROUTER_KEY:
    API_KEY = OPENROUTER_KEY
    BASE_URL = os.getenv("OPENROUTER_BASE_URL") or "https://openrouter.ai/api/v1"
    MODEL = os.getenv("AEROGRAPH_TEST_MODEL") or "openai/gpt-4o-mini"
elif PROVIDER_PREF == "openai" and OPENAI_KEY:
    API_KEY = OPENAI_KEY
    BASE_URL = os.getenv("OPENAI_BASE_URL")
    MODEL = os.getenv("AEROGRAPH_TEST_MODEL") or "gpt-4o-mini"
elif GEMINI_KEY:
    API_KEY = GEMINI_KEY
    BASE_URL = "https://generativelanguage.googleapis.com/v1beta/openai/"
    MODEL = os.getenv("AEROGRAPH_TEST_MODEL") or "gemini-3.5-flash-lite"
elif OPENAI_KEY:
    API_KEY = OPENAI_KEY
    BASE_URL = os.getenv("OPENAI_BASE_URL")
    MODEL = os.getenv("AEROGRAPH_TEST_MODEL") or "gpt-4o-mini"
elif OPENROUTER_KEY:
    API_KEY = OPENROUTER_KEY
    BASE_URL = os.getenv("OPENROUTER_BASE_URL") or "https://openrouter.ai/api/v1"
    MODEL = os.getenv("AEROGRAPH_TEST_MODEL") or os.getenv("OPENROUTER_MODEL") or "openrouter/free"
else:
    raise RuntimeError("Set GEMINI_API_KEY, OPENROUTER_API_KEY, or OPENAI_API_KEY before running fanout.py")

client = OpenAI(api_key=API_KEY, base_url=BASE_URL) if BASE_URL else OpenAI(api_key=API_KEY)

recorder = FlightRecorder(
    endpoint=os.getenv("AEROGRAPH_ENDPOINT", "http://127.0.0.1:4317"),
    trace_id=os.getenv("AFR_TRACE_ID") or None,
    actor={"id": "fanout-rag-agent", "name": "Fan-Out RAG Agent"},
    project_id=os.getenv("AEROGRAPH_PROJECT_ID", "test-workflows"),
    environment=os.getenv("AEROGRAPH_ENV", "development"),
)


def _emit_llm_call(
    *,
    title: str,
    parent_span_id: str | None,
    branch_id: str,
    messages: list[dict],
    temperature: float,
    max_tokens: int,
) -> str:
    prompt_span_id = recorder.new_span_id()
    prompt_text = "\n".join(f"{m['role']}: {m['content']}" for m in messages)
    recorder.prompt(
        span_id=prompt_span_id,
        parent_span_id=parent_span_id,
        title=title,
        text=prompt_text,
        telemetry=TelemetryBlock(model=map_model_info({"name": MODEL})),
    )

    t0 = time.perf_counter()
    with span_context(prompt_span_id, branch_id):
        resp = client.chat.completions.create(
            model=MODEL,
            temperature=temperature,
            max_tokens=max_tokens,
            messages=messages,
        )
    duration_ms = int((time.perf_counter() - t0) * 1000)

    content = resp.choices[0].message.content or ""
    raw_dict = resp.model_dump() if hasattr(resp, "model_dump") else {}
    usage = extract_provider_usage(raw_dict)
    actual_model = getattr(resp, "model", None) or MODEL
    recorder.response(
        parent_span_id=prompt_span_id,
        title=f"{title} Response",
        text=content,
        telemetry=TelemetryBlock(
            model=map_model_info({"name": actual_model}),
            usage=usage,
            duration_ms=duration_ms,
        ),
    )
    return content


def retrieve_source(root_span_id: str, idx: int, topic: str, source_name: str) -> str:
    """Parallel fan-out LLM sub-query (runs inside ThreadPoolExecutor)."""
    branch = child_branch_id("rag_fanout", idx, parent_branch="root")
    messages = [
        {
            "role": "system",
            "content": (
                f"You are a {source_name} research assistant. "
                f"session_id={uuid.uuid4()} timestamp={datetime.now(timezone.utc).isoformat()}"
            ),
        },
        {"role": "user", "content": f"Give 2 concise facts about {topic} from {source_name}."},
    ]
    text = _emit_llm_call(
        title=f"RAG: {source_name}",
        parent_span_id=root_span_id,
        branch_id=branch,
        messages=messages,
        temperature=0.3,
        max_tokens=150,
    )
    return f"[{source_name}] {text}"


def synthesize(root_span_id: str, topic: str, findings: list[str]) -> str:
    """FORK TARGET: Click this prompt node in AeroGraph UI to swap model / tune temperature."""
    joined = "\n".join(findings)
    messages = [
        {
            "role": "system",
            "content": "Synthesize the findings into a clear 3-bullet executive summary.",
        },
        {"role": "user", "content": f"Topic: {topic}\n\nFindings:\n{joined}"},
    ]
    return _emit_llm_call(
        title="Synthesize",
        parent_span_id=root_span_id,
        branch_id="root.synthesize",
        messages=messages,
        temperature=0.7,
        max_tokens=300,
    )


def final_qa_check(root_span_id: str, summary: str) -> str:
    """POST-FORK STEP: Tests Sticky Live Latch (must execute live after upstream fork)."""
    messages = [
        {
            "role": "system",
            "content": "Reply PASS if the summary has 3 bullets, else FAIL with 1-line reason.",
        },
        {"role": "user", "content": summary},
    ]
    return _emit_llm_call(
        title="Final QA Check",
        parent_span_id=root_span_id,
        branch_id="root.qa_check",
        messages=messages,
        temperature=0.0,
        max_tokens=80,
    )


def main() -> None:
    root_span_id = recorder.new_span_id()
    topic = "deterministic replay for AI agents"
    sources = ["Systems Engineering", "LLM Observability", "CI/CD Testing"]

    recorder.note(
        span_id=root_span_id,
        parent_span_id=None,
        title="Fan-Out RAG Workflow",
        payload={"workflow": "fanout_rag", "topic": topic, "model": MODEL},
    )

    try:
        # Step 1: Parallel fan-out across worker threads
        with ThreadPoolExecutor(max_workers=3) as pool:
            futures = [
                pool.submit(retrieve_source, root_span_id, idx, topic, src)
                for idx, src in enumerate(sources)
            ]
            findings = [f.result() for f in futures]

        # Step 2: Synthesize (ideal node to Fork & swap model / tune temperature)
        summary = synthesize(root_span_id, topic, findings)
        print("\n--- SYNTHESIS ---\n", summary)

        # Step 3: Post-fork fixed-prompt QA check
        verdict = final_qa_check(root_span_id, summary)
        print("\n--- QA VERDICT ---\n", verdict)
    finally:
        recorder.flush()


if __name__ == "__main__":
    main()
