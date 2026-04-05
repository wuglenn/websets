from __future__ import annotations

import json
import threading
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable

import litellm

_LEDGER_PATH = Path(__file__).resolve().parent / "usage_totals.json"
_LOCK = threading.Lock()
_STATE: dict[str, Any] | None = None


def _default_state() -> dict[str, Any]:
    return {
        "call_count": 0,
        "prompt_tokens": 0,
        "completion_tokens": 0,
        "total_tokens": 0,
        "total_cost_usd": 0.0,
        "updated_at": None,
        "by_model": {},
    }


def _coerce_int(value: Any) -> int:
    try:
        return int(value or 0)
    except (TypeError, ValueError):
        return 0


def _coerce_float(value: Any) -> float:
    try:
        return float(value or 0.0)
    except (TypeError, ValueError):
        return 0.0


def _read_state_locked() -> dict[str, Any]:
    global _STATE
    if _STATE is not None:
        return json.loads(json.dumps(_STATE))

    if _LEDGER_PATH.exists():
        try:
            loaded = json.loads(_LEDGER_PATH.read_text(encoding="utf-8"))
            if isinstance(loaded, dict):
                _STATE = {**_default_state(), **loaded}
                return json.loads(json.dumps(_STATE))
        except Exception:
            pass

    _STATE = _default_state()
    return json.loads(json.dumps(_STATE))


def _write_state_locked(state: dict[str, Any]) -> None:
    global _STATE
    _LEDGER_PATH.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = _LEDGER_PATH.with_suffix(".tmp")
    tmp_path.write_text(json.dumps(state, indent=2) + "\n", encoding="utf-8")
    tmp_path.replace(_LEDGER_PATH)
    _STATE = json.loads(json.dumps(state))


def get_cost_totals() -> dict[str, Any]:
    with _LOCK:
        return _read_state_locked()


def _empty_bucket() -> dict[str, Any]:
    return {
        "call_count": 0,
        "prompt_tokens": 0,
        "completion_tokens": 0,
        "total_tokens": 0,
        "total_cost_usd": 0.0,
    }


def _breakdown_items(buckets: dict[str, Any] | None) -> list[dict[str, Any]]:
    if not isinstance(buckets, dict):
        return []
    items: list[dict[str, Any]] = []
    for source, raw in buckets.items():
        if not isinstance(raw, dict):
            continue
        items.append({
            "source": str(source),
            "call_count": _coerce_int(raw.get("call_count")),
            "prompt_tokens": _coerce_int(raw.get("prompt_tokens")),
            "completion_tokens": _coerce_int(raw.get("completion_tokens")),
            "total_tokens": _coerce_int(raw.get("total_tokens")),
            "cost_usd": _coerce_float(raw.get("total_cost_usd")),
        })
    return sorted(items, key=lambda item: (-item["cost_usd"], item["source"]))


def summarize_cost_state(state: dict[str, Any]) -> dict[str, Any]:
    return {
        "call_count": _coerce_int(state.get("call_count")),
        "prompt_tokens": _coerce_int(state.get("prompt_tokens")),
        "completion_tokens": _coerce_int(state.get("completion_tokens")),
        "total_tokens": _coerce_int(state.get("total_tokens")),
        "total_cost_usd": _coerce_float(state.get("total_cost_usd")),
        "breakdown": _breakdown_items(state.get("by_model")),
    }


def add_usage_totals(
    source: str,
    usage: dict[str, Any] | None,
    cost_usd: float,
    call_count: int = 1,
) -> dict[str, Any]:
    usage = usage or {}
    prompt_tokens = _coerce_int(usage.get("prompt_tokens"))
    completion_tokens = _coerce_int(usage.get("completion_tokens"))
    total_tokens = _coerce_int(usage.get("total_tokens")) or (prompt_tokens + completion_tokens)
    cost_delta = max(0.0, _coerce_float(cost_usd))
    call_count = max(0, _coerce_int(call_count))

    with _LOCK:
        state = _read_state_locked()
        state["call_count"] = _coerce_int(state.get("call_count")) + call_count
        state["prompt_tokens"] = _coerce_int(state.get("prompt_tokens")) + prompt_tokens
        state["completion_tokens"] = _coerce_int(state.get("completion_tokens")) + completion_tokens
        state["total_tokens"] = _coerce_int(state.get("total_tokens")) + total_tokens
        state["total_cost_usd"] = _coerce_float(state.get("total_cost_usd")) + cost_delta
        state["updated_at"] = datetime.now(timezone.utc).isoformat()

        by_model = state.setdefault("by_model", {})
        if not isinstance(by_model, dict):
            by_model = {}
            state["by_model"] = by_model
        model_totals = by_model.setdefault(source, _empty_bucket())
        model_totals["call_count"] = _coerce_int(model_totals.get("call_count")) + call_count
        model_totals["prompt_tokens"] = _coerce_int(model_totals.get("prompt_tokens")) + prompt_tokens
        model_totals["completion_tokens"] = _coerce_int(model_totals.get("completion_tokens")) + completion_tokens
        model_totals["total_tokens"] = _coerce_int(model_totals.get("total_tokens")) + total_tokens
        model_totals["total_cost_usd"] = _coerce_float(model_totals.get("total_cost_usd")) + cost_delta

        _write_state_locked(state)
        return json.loads(json.dumps(state))


def _extract_cost_from_entry(model: str, entry: dict[str, Any]) -> float:
    cost = entry.get("cost")
    if cost is not None:
        return max(0.0, _coerce_float(cost))

    response = entry.get("response")
    if response is None or getattr(response, "cache_hit", False):
        return 0.0

    try:
        return max(0.0, float(litellm.completion_cost(completion_response=response, model=model)))
    except Exception:
        return 0.0


class UsageRecorder:
    def __init__(self, on_update: Callable[[dict[str, Any]], None] | None = None):
        self._lock = threading.Lock()
        self._on_update = on_update
        self._state = {
            "call_count": 0,
            "prompt_tokens": 0,
            "completion_tokens": 0,
            "total_tokens": 0,
            "current_run_cost_usd": 0.0,
            "by_source": {},
        }

    def snapshot(self) -> dict[str, Any]:
        with self._lock:
            return json.loads(json.dumps(self._state))

    def record_cost(
        self,
        source: str,
        *,
        usage: dict[str, Any] | None = None,
        cost_usd: float,
        call_count: int = 1,
    ) -> None:
        usage = usage or {}
        prompt_tokens = _coerce_int(usage.get("prompt_tokens"))
        completion_tokens = _coerce_int(usage.get("completion_tokens"))
        total_tokens = _coerce_int(usage.get("total_tokens")) or (prompt_tokens + completion_tokens)
        call_count = max(0, _coerce_int(call_count))

        with self._lock:
            self._state["call_count"] += call_count
            self._state["prompt_tokens"] += prompt_tokens
            self._state["completion_tokens"] += completion_tokens
            self._state["total_tokens"] += total_tokens
            self._state["current_run_cost_usd"] += cost_usd
            by_source = self._state.setdefault("by_source", {})
            source_totals = by_source.setdefault(source, _empty_bucket())
            source_totals["call_count"] += call_count
            source_totals["prompt_tokens"] += prompt_tokens
            source_totals["completion_tokens"] += completion_tokens
            source_totals["total_tokens"] += total_tokens
            source_totals["total_cost_usd"] += cost_usd
            current_snapshot = json.loads(json.dumps(self._state))

        all_time_snapshot = add_usage_totals(
            source=source,
            usage=usage,
            cost_usd=cost_usd,
            call_count=call_count,
        )
        if self._on_update:
            all_time_summary = summarize_cost_state(all_time_snapshot)
            self._on_update({
                "call_count": _coerce_int(current_snapshot.get("call_count")),
                "prompt_tokens": _coerce_int(current_snapshot.get("prompt_tokens")),
                "completion_tokens": _coerce_int(current_snapshot.get("completion_tokens")),
                "total_tokens": _coerce_int(current_snapshot.get("total_tokens")),
                "current_run_cost_usd": _coerce_float(current_snapshot.get("current_run_cost_usd")),
                "current_run_breakdown": _breakdown_items(current_snapshot.get("by_source")),
                "all_time_cost_usd": all_time_summary["total_cost_usd"],
                "all_time_tokens": all_time_summary["total_tokens"],
                "all_time_breakdown": all_time_summary["breakdown"],
            })

    def record_entry(self, model: str, entry: dict[str, Any]) -> None:
        usage = entry.get("usage") if isinstance(entry.get("usage"), dict) else {}
        self.record_cost(
            model,
            usage=usage,
            cost_usd=_extract_cost_from_entry(model, entry),
            call_count=1,
        )
