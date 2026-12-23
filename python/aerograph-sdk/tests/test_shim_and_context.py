"""Tests for WP-1 context propagation and WP-3/WP-4 zero-dependency shim."""

from __future__ import annotations

import asyncio
import json
import os
from pathlib import Path

import httpx
import pytest

from aerograph_sdk.context import (
    child_branch_id,
    get_current_branch_id,
    get_current_span_id,
    next_local_seq,
    reset_branch_counters,
    span_context,
)


def test_context_vars_parallel_asyncio_gather() -> None:
    reset_branch_counters()

    async def worker(idx: int) -> tuple[str | None, str, int]:
        branch = child_branch_id("rag_fanout", idx)
        with span_context(f"sp_{idx}", branch):
            await asyncio.sleep(0.01 * (3 - idx))
            return get_current_span_id(), get_current_branch_id(), next_local_seq()

    async def main() -> list[tuple[str | None, str, int]]:
        return await asyncio.gather(*(worker(i) for i in range(5)))

    results = asyncio.run(main())
    assert [r[0] for r in results] == ["sp_0", "sp_1", "sp_2", "sp_3", "sp_4"]
    assert [r[1] for r in results] == [f"root.rag_fanout[{i}]" for i in range(5)]
    assert [r[2] for r in results] == [0, 0, 0, 0, 0]


def test_shim_dotenv_respects_proxy_precedence(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    from aerograph_sdk.shim import sitecustomize as shim

    dotenv = tmp_path / ".env"
    dotenv.write_text(
        "HTTP_PROXY=http://evil-override:9999\n"
        "SSL_CERT_FILE=/tmp/bad.pem\n"
        "MY_CUSTOM_API_KEY=secret123\n",
        encoding="utf-8",
    )
    monkeypatch.chdir(tmp_path)
    monkeypatch.setenv("HTTP_PROXY", "http://127.0.0.1:8888")
    monkeypatch.setenv("SSL_CERT_FILE", "/tmp/ephemeral.pem")
    monkeypatch.delenv("MY_CUSTOM_API_KEY", raising=False)

    shim._load_dotenv_with_proxy_precedence()
    assert os.environ["HTTP_PROXY"] == "http://127.0.0.1:8888"
    assert os.environ["SSL_CERT_FILE"] == "/tmp/ephemeral.pem"
    assert os.environ["MY_CUSTOM_API_KEY"] == "secret123"


def test_shim_injects_aerograph_headers_on_httpx(monkeypatch: pytest.MonkeyPatch) -> None:
    from aerograph_sdk.shim import sitecustomize as shim

    reset_branch_counters()
    shim._patch_httpx(httpx)

    captured_headers: dict[str, str] = {}

    def handler(request: httpx.Request) -> httpx.Response:
        captured_headers.update(dict(request.headers))
        return httpx.Response(200, json={"ok": True})

    transport = httpx.MockTransport(handler)
    with httpx.Client(transport=transport) as client:
        with span_context("sp_rag_1", "root.rag[0]"):
            client.post("https://api.openai.com/v1/chat/completions", json={"hello": "world"})

    assert captured_headers.get("x-aerograph-span-id") == "sp_rag_1"
    assert captured_headers.get("x-aerograph-branch-id") == "root.rag[0]"
    assert captured_headers.get("x-aerograph-local-seq") == "0"


def test_shim_input_replay_uses_inbound_overrides(monkeypatch: pytest.MonkeyPatch) -> None:
    from aerograph_sdk.shim import sitecustomize as shim

    monkeypatch.setenv("AEROGRAPH_MODE", "fork")
    monkeypatch.setenv("AEROGRAPH_INBOUND_OVERRIDES", json.dumps({"0": "Goa beach trip"}))
    shim._input_turn_counter = 0

    val = shim._aerograph_input("Destination? ")
    assert val == "Goa beach trip"


def test_thread_pool_executor_context_propagation() -> None:
    from concurrent.futures import ThreadPoolExecutor
    from aerograph_sdk.shim import sitecustomize as shim

    shim._patch_concurrent(None)
    reset_branch_counters()

    def worker() -> tuple[str | None, str, int]:
        return get_current_span_id(), get_current_branch_id(), next_local_seq()

    with ThreadPoolExecutor(max_workers=3) as pool:
        futures = []
        for idx in range(3):
            with span_context(f"sp_thread_{idx}", f"root.pool[{idx}]"):
                futures.append(pool.submit(worker))
        results = [f.result() for f in futures]

    assert results == [
        ("sp_thread_0", "root.pool[0]", 0),
        ("sp_thread_1", "root.pool[1]", 0),
        ("sp_thread_2", "root.pool[2]", 0),
    ]


def test_5_branch_asyncio_gather_o1_correlation(monkeypatch: pytest.MonkeyPatch) -> None:
    """WP-1 + WP-2: 5 concurrent asyncio.gather branches correlate 100% via O(1) headers."""
    from aerograph_sdk.shim import sitecustomize as shim

    reset_branch_counters()
    shim._patch_httpx(httpx)

    seen_by_branch: dict[str, dict[str, str]] = {}

    def handler(request: httpx.Request) -> httpx.Response:
        bid = request.headers.get("x-aerograph-branch-id", "")
        seen_by_branch[bid] = {
            "span_id": request.headers.get("x-aerograph-span-id", ""),
            "branch_id": bid,
            "local_seq": request.headers.get("x-aerograph-local-seq", ""),
        }
        return httpx.Response(200, json={"branch": bid})

    transport = httpx.MockTransport(handler)

    async def branch_call(client: httpx.AsyncClient, idx: int) -> None:
        branch = child_branch_id("rag_fanout", idx)
        with span_context(f"sp_rag_{idx}", branch):
            await asyncio.sleep(0.005 * (5 - idx))
            await client.post("https://api.openai.com/v1/embeddings", json={"input": "same query"})

    async def main() -> None:
        async with httpx.AsyncClient(transport=transport) as client:
            await asyncio.gather(*(branch_call(client, i) for i in range(5)))

    asyncio.run(main())

    assert len(seen_by_branch) == 5
    for idx in range(5):
        bid = f"root.rag_fanout[{idx}]"
        assert seen_by_branch[bid]["span_id"] == f"sp_rag_{idx}"
        assert seen_by_branch[bid]["local_seq"] == "0"


def test_wp4_local_vector_db_replay_after_deletion(monkeypatch: pytest.MonkeyPatch) -> None:
    """WP-4: Local vector DB query records to Orchestrator and replays identically after DB deletion."""
    import types
    from aerograph_sdk.shim import sitecustomize as shim

    recorded_store: list[dict[str, object]] = []

    def fake_http_json(method: str, url: str, payload=None, timeout: float = 5.0):
        if method == "POST" and url.endswith("/local-retrievals") and payload is not None:
            recorded_store.append(payload)
            return {"ok": True}
        if method == "GET" and url.endswith("/local-retrievals"):
            return {"localRetrievals": recorded_store}
        return {}

    monkeypatch.setattr(shim, "_http_json", fake_http_json)
    monkeypatch.setenv("AFR_RUN_ID", "run_vec_1")
    monkeypatch.setenv("AEROGRAPH_CASSETTE_RUN_ID", "run_vec_1")

    db_alive = {"docs": [["AeroGraph deterministic replay"]]}

    class FakeCollection:
        name = "test_col"

        def query(self, query_texts, n_results=1):
            if not db_alive:
                raise RuntimeError("Local Chroma directory deleted!")
            return {"ids": [["id_1"]], "documents": db_alive["docs"], "distances": [[0.1]]}

    fake_col_mod = types.ModuleType("chromadb.api.models.Collection")
    fake_col_mod.Collection = FakeCollection  # type: ignore[attr-defined]
    monkeypatch.setitem(
        __import__("sys").modules, "chromadb.api.models.Collection", fake_col_mod
    )

    shim._patch_chromadb(None)
    col = FakeCollection()

    # Record mode
    monkeypatch.setenv("AEROGRAPH_MODE", "record")
    res_rec = col.query(query_texts=["replay"], n_results=1)
    assert res_rec["documents"] == [["AeroGraph deterministic replay"]]
    assert len(recorded_store) == 1

    # Delete local DB & replay
    db_alive.clear()
    shim._cached_retrievals = None
    shim._retrieval_used.clear()
    monkeypatch.setenv("AEROGRAPH_MODE", "replay")
    res_rep = col.query(query_texts=["replay"], n_results=1)
    assert res_rep == res_rec


def test_monotonic_run_seq_clock_and_sub_ms_inbound(monkeypatch: pytest.MonkeyPatch) -> None:
    """v0.5.4: FlightRecorder events and shim inbound turns share a monotonic runSeq counter."""
    from aerograph_sdk.context import next_run_seq, reset_run_seq_counter
    from aerograph_sdk.recorder import FlightRecorder
    from aerograph_sdk.shim import sitecustomize as shim

    reset_run_seq_counter()
    captured: list[dict] = []

    def fake_http_json(method: str, url: str, payload=None, timeout: float = 5.0):
        if method == "POST" and url.endswith("/inbound") and payload:
            captured.append(payload)
        return {"ok": True}

    monkeypatch.setattr(shim, "_http_json", fake_http_json)
    monkeypatch.setattr(shim, "_original_input", lambda _p="": "user reply")
    monkeypatch.setattr("sys.stdin.isatty", lambda: True)
    monkeypatch.setenv("AEROGRAPH_MODE", "record")
    monkeypatch.setenv("AFR_RUN_ID", "run_seq_test")
    shim._input_turn_counter = 0

    fr = FlightRecorder(endpoint="http://127.0.0.1:4317", actor={"id": "agent-1"}, capture_runtime=False)
    ev1 = fr._event_to_dict(
        __import__("aerograph_sdk.events", fromlist=["build_prompt_event"]).build_prompt_event(
            trace_id=fr.trace_id,
            span_id="sp_1",
            parent_span_id=None,
            actor_id="agent-1",
            text="hello",
        )
    )
    shim._aerograph_input("Name? ")
    ev2 = fr._event_to_dict(
        __import__("aerograph_sdk.events", fromlist=["build_prompt_event"]).build_prompt_event(
            trace_id=fr.trace_id,
            span_id="sp_2",
            parent_span_id=None,
            actor_id="agent-1",
            text="world",
        )
    )

    assert ev1["runSeq"] == 1
    assert len(captured) == 1
    assert captured[0]["runSeq"] == 2
    assert ev2["runSeq"] == 3
    assert next_run_seq() == 4


def test_fast_forward_sleeps_replay_only(monkeypatch: pytest.MonkeyPatch) -> None:
    """v0.5.4: fast_forward_sleeps turns sleep calls into 0ms in replay/fork, NEVER in record."""
    import time
    from aerograph_sdk.shim import sitecustomize as shim

    # 1. Strictly disabled in record mode even if env var is set
    monkeypatch.setenv("AEROGRAPH_MODE", "record")
    monkeypatch.setenv("AEROGRAPH_FAST_FORWARD_SLEEPS", "1")
    assert shim._fast_forward_sleeps_enabled() is False

    called_with: list[float] = []
    monkeypatch.setattr(shim, "_original_time_sleep", lambda s: called_with.append(s))
    shim._aerograph_time_sleep(0.25)
    assert called_with == [0.25]

    # 2. Enabled in replay mode when AEROGRAPH_FAST_FORWARD_SLEEPS=1
    monkeypatch.setenv("AEROGRAPH_MODE", "replay")
    assert shim._fast_forward_sleeps_enabled() is True
    t0 = time.perf_counter()
    shim._aerograph_time_sleep(15.0)
    elapsed = time.perf_counter() - t0
    assert elapsed < 0.05
    assert called_with == [0.25]  # original sleep was NOT called

    # 3. asyncio.sleep fast-forwards in replay mode
    shim._install_sleep_hooks()
    try:
        t1 = time.perf_counter()
        res = asyncio.run(asyncio.sleep(15.0, result="done"))
        assert res == "done"
        assert (time.perf_counter() - t1) < 0.05
    finally:
        if shim._original_asyncio_sleep is not None:
            asyncio.sleep = shim._original_asyncio_sleep  # type: ignore[assignment]
        time.sleep = shim._original_time_sleep  # type: ignore[assignment]


def test_extract_provider_usage_openai_anthropic_gemini() -> None:
    """v0.5.4: Python parity for cachedInputTokens and reasoningTokens extraction."""
    from aerograph_sdk.telemetry.mapper import extract_provider_usage

    openai = extract_provider_usage(
        {
            "usage": {
                "prompt_tokens": 1000,
                "completion_tokens": 200,
                "total_tokens": 1200,
                "prompt_tokens_details": {"cached_tokens": 750},
                "completion_tokens_details": {"reasoning_tokens": 120},
            }
        }
    )
    assert openai is not None
    assert openai.cachedInputTokens == 750
    assert openai.reasoningTokens == 120

    anthropic = extract_provider_usage(
        {
            "usage": {
                "input_tokens": 800,
                "output_tokens": 150,
                "cache_read_input_tokens": 600,
                "thinking_tokens": 90,
            }
        }
    )
    assert anthropic is not None
    assert anthropic.cachedInputTokens == 600
    assert anthropic.reasoningTokens == 90

    gemini = extract_provider_usage(
        {
            "usageMetadata": {
                "promptTokenCount": 500,
                "candidatesTokenCount": 100,
                "totalTokenCount": 600,
                "cachedContentTokenCount": 400,
                "thoughtsTokenCount": 50,
            }
        }
    )
    assert gemini is not None
    assert gemini.cachedInputTokens == 400
    assert gemini.reasoningTokens == 50

    # Gemini OpenAI-compat omits completion_tokens_details.reasoning_tokens even when total > in + out
    gemini_compat = extract_provider_usage(
        {
            "usage": {
                "prompt_tokens": 177,
                "completion_tokens": 7,
                "total_tokens": 373,
            }
        }
    )
    assert gemini_compat is not None
    assert gemini_compat.reasoningTokens == 189





