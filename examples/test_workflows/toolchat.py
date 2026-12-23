"""
AeroGraph v0.5.4 Example 2: Interactive input() Tool-Calling Agent + Retry Backoff

What this tests in AeroGraph v0.5.4:
1. Zero-refactor `input()` shim + `runSeq` logical clock (no EOFError in UI/headless replay).
2. Live post-fork `input()`: Fork Turn 1's LLM node or Turn 1's `human_input` node ->
   Turn 2's `input()` pauses and prompts you live in HumanInputModal!
3. Tool-call integrity (`tool_call_id` pairing + `tools[]` schema-drift hashing).
4. `fastForwardSleeps`: Simulates a 2-second retry backoff (`time.sleep(2)`) that replays
   in 0ms when `fast_forward_sleeps: true` or the UI toggle is enabled.
"""

import json
import os
import sys
import time
from pathlib import Path
from openai import OpenAI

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
    raise RuntimeError("Set GEMINI_API_KEY, OPENROUTER_API_KEY, or OPENAI_API_KEY before running toolchat.py")

client = OpenAI(api_key=API_KEY, base_url=BASE_URL) if BASE_URL else OpenAI(api_key=API_KEY)

recorder = FlightRecorder(
    endpoint=os.getenv("AEROGRAPH_ENDPOINT", "http://127.0.0.1:4317"),
    trace_id=os.getenv("AFR_TRACE_ID") or None,
    actor={"id": "flight-tool-chatbot", "name": "Flight Tool Chatbot"},
    project_id=os.getenv("AEROGRAPH_PROJECT_ID", "test-workflows"),
    environment=os.getenv("AEROGRAPH_ENV", "development"),
)

TOOLS = [
    {
        "type": "function",
        "function": {
            "name": "lookup_flight_price",
            "description": "Look up current flight price between two cities.",
            "parameters": {
                "type": "object",
                "properties": {
                    "origin": {"type": "string"},
                    "destination": {"type": "string"},
                },
                "required": ["origin", "destination"],
            },
        },
    }
]


def lookup_flight_price(origin: str, destination: str) -> dict:
    # Simulates a retry/backoff wait (skipped in 0ms on replay with fast_forward_sleeps: true)
    time.sleep(2.0)
    return {
        "origin": origin,
        "destination": destination,
        "price_inr": 6450,
        "airline": "IndiGo",
    }


def _call_llm(parent_span_id: str, title: str, branch_id: str, messages: list[dict]):
    prompt_span_id = recorder.new_span_id()
    last_text = str(messages[-1].get("content", "")) if messages else ""
    recorder.prompt(
        span_id=prompt_span_id,
        parent_span_id=parent_span_id,
        title=title,
        text=last_text,
        telemetry=TelemetryBlock(model=map_model_info({"name": MODEL})),
    )

    t0 = time.perf_counter()
    with span_context(prompt_span_id, branch_id):
        resp = client.chat.completions.create(
            model=MODEL,
            temperature=0.2,
            max_tokens=250,
            tools=TOOLS,
            messages=messages,
        )
    duration_ms = int((time.perf_counter() - t0) * 1000)

    msg = resp.choices[0].message
    raw_dict = resp.model_dump() if hasattr(resp, "model_dump") else {}
    usage = extract_provider_usage(raw_dict)
    actual_model = getattr(resp, "model", None) or MODEL
    resp_text = msg.content or (f"[tool_calls: {', '.join(tc.function.name for tc in msg.tool_calls)}]" if msg.tool_calls else "")

    recorder.response(
        parent_span_id=prompt_span_id,
        title=f"{title} Response",
        text=resp_text,
        telemetry=TelemetryBlock(
            model=map_model_info({"name": actual_model}),
            usage=usage,
            duration_ms=duration_ms,
        ),
    )
    return msg, prompt_span_id


def run_turn(root_span_id: str, turn_num: int, messages: list[dict]) -> str:
    msg, llm_span_id = _call_llm(root_span_id, f"Turn {turn_num} LLM", f"root.turn{turn_num}.llm1", messages)
    messages.append(msg.model_dump(exclude_none=True))

    if msg.tool_calls:
        for tc in msg.tool_calls:
            raw_args = tc.function.arguments or "{}"
            tc_span_id = recorder.new_span_id()
            try:
                args = json.loads(raw_args)
                recorder.tool_call(
                    span_id=tc_span_id,
                    parent_span_id=llm_span_id,
                    tool_id=tc.function.name,
                    tool_name=tc.function.name,
                    input={"tool_call_id": tc.id, "arguments": raw_args, **args},
                )
            except json.JSONDecodeError as exc:
                recorder.tool_call(
                    span_id=tc_span_id,
                    parent_span_id=llm_span_id,
                    tool_id=tc.function.name,
                    tool_name=tc.function.name,
                    input={"tool_call_id": tc.id, "arguments": raw_args, "jsonParseError": str(exc)},
                )
                continue

            result = lookup_flight_price(args.get("origin", "DEL"), args.get("destination", "GOI"))
            recorder.tool_result(
                parent_span_id=tc_span_id,
                tool_id=tc.function.name,
                tool_name=tc.function.name,
                output={"tool_call_id": tc.id, **result},
            )
            messages.append(
                {
                    "role": "tool",
                    "tool_call_id": tc.id,
                    "content": json.dumps(result),
                }
            )

        follow_up, _ = _call_llm(root_span_id, f"Turn {turn_num} Finalize", f"root.turn{turn_num}.llm2", messages)
        messages.append(follow_up.model_dump(exclude_none=True))
        return follow_up.content or ""

    return msg.content or ""


def main() -> None:
    root_span_id = recorder.new_span_id()
    recorder.note(
        span_id=root_span_id,
        parent_span_id=None,
        title="Interactive Tool Chatbot",
        payload={"workflow": "tool_chatbot", "model": MODEL},
    )

    messages: list[dict] = [
        {
            "role": "system",
            "content": "You are a concise travel assistant. Use lookup_flight_price when asked for fares.",
        }
    ]

    try:
        # Turn 1: Initial user query (captured as human_input Turn 1)
        prompt1 = "Turn 1 — Where would you like to fly? "
        q1 = input(prompt1)
        recorder.human_input(
            parent_span_id=root_span_id,
            channel="stdin",
            turn=0,
            prompt=prompt1,
            text=q1,
        )
        messages.append({"role": "user", "content": q1})
        print("Assistant:", run_turn(root_span_id, 1, messages))

        # Turn 2: Follow-up (if you fork Turn 1, AeroGraph prompts you live here!)
        prompt2 = "Turn 2 — Any follow-up question? "
        q2 = input(prompt2)
        recorder.human_input(
            parent_span_id=root_span_id,
            channel="stdin",
            turn=1,
            prompt=prompt2,
            text=q2,
        )
        messages.append({"role": "user", "content": q2})
        print("Assistant:", run_turn(root_span_id, 2, messages))
    finally:
        recorder.flush()


if __name__ == "__main__":
    main()
