"""Sidecar entry for the Antigravity Hy-Memory companion plugin.

Runs Tencent Hy-Memory SDK's stdlib HTTP server on 127.0.0.1 with:
1. Optional built-in local ONNX MiniLM-L6-v2 embedder (384 dims, zero config).
2. Scene-aware /bridge/v1/* routes forwarding full chat/working/coding surfaces,
   in-place updates, history, profile, session episodes, and lossless export/import.
"""

from __future__ import annotations

import hmac
import os
import sys
import threading
import time
import traceback
from collections import OrderedDict

LOCAL_MODEL_DIMS = 384
EMBED_CACHE_SIZE = 64
DEFAULT_USER_ID = "agy"


class LocalOnnxEmbedding:
    """Implements the SDK's EmbeddingService protocol with chromadb's bundled ONNX model."""

    def __init__(self) -> None:
        from chromadb.utils.embedding_functions import ONNXMiniLM_L6_V2

        self._fn = ONNXMiniLM_L6_V2()
        self._lock = threading.Lock()
        self._cache: OrderedDict[str, list[float]] = OrderedDict()

    def get_embedding_dims(self) -> int:
        return LOCAL_MODEL_DIMS

    def _plain(self, rows):
        return [[float(value) for value in row] for row in rows]

    def _embed_one(self, text: str, use_cache: bool = True) -> list[float]:
        if use_cache:
            with self._lock:
                hit = self._cache.get(text)
                if hit is not None:
                    self._cache.move_to_end(text)
                    return hit
        vec = self._plain(self._fn([text]))[0]
        if use_cache:
            with self._lock:
                self._cache[text] = vec
                self._cache.move_to_end(text)
                while len(self._cache) > EMBED_CACHE_SIZE:
                    self._cache.popitem(last=False)
        return vec

    async def embed(self, text: str, use_cache: bool = True):
        return self._embed_one(text, use_cache=use_cache)

    async def embed_with_meta(self, text: str, use_cache: bool = True):
        return self._embed_one(text, use_cache=use_cache), {"embedder": "local-onnx-minilm"}

    async def embed_batch(self, texts, use_cache: bool = True):
        items = list(texts)
        if not items:
            return []
        if len(items) == 1:
            return [self._embed_one(items[0], use_cache=use_cache)]
        return self._plain(self._fn(items))

    async def embed_queued(self, text: str, use_cache: bool = True):
        return self._embed_one(text, use_cache=use_cache)

    async def embed_queued_with_meta(self, text: str, use_cache: bool = True):
        return self._embed_one(text, use_cache=use_cache), {"embedder": "local-onnx-minilm"}


_lite_client = None
_shared_local_embedder = None
_shared_embedder_lock = threading.Lock()


def _get_local_embedder():
    """Singleton local ONNX embedder shared across main and lite clients (avoids loading 2x ONNX models)."""
    global _shared_local_embedder
    if _shared_local_embedder is not None:
        return _shared_local_embedder
    with _shared_embedder_lock:
        if _shared_local_embedder is None:
            _shared_local_embedder = LocalOnnxEmbedding()
    return _shared_local_embedder


def _get_lite_client():
    """A lite-mode client on the same store, used for promoted or fallback writes."""
    global _lite_client
    if _lite_client is not None:
        return _lite_client
    from hy_memory.client import HyMemoryClient
    from hy_memory.config import MemoryConfig

    apply_profile_schema()
    config = MemoryConfig.from_env()
    if os.getenv("HY_MEMORY_LOCAL_EMBED", "0") == "1":
        _lite_client = HyMemoryClient(config=config, mode="lite", embedding_service=_get_local_embedder())
    else:
        _lite_client = HyMemoryClient(config=config, mode="lite")
    return _lite_client


def install_bridge_routes() -> None:
    """Add scene-aware read/write routes the SDK server does not expose directly."""
    from hy_memory import server as sdk_server

    base = sdk_server.MemoryHTTPHandler
    expected_token = os.getenv("HY_MEMORY_BRIDGE_TOKEN", "").strip()

    class BridgeHandler(base):
        def end_headers(self):
            # Strip any wildcard CORS headers the underlying SDK server may inject.
            if hasattr(self, "_headers_buffer") and isinstance(self._headers_buffer, list):
                self._headers_buffer = [
                    line
                    for line in self._headers_buffer
                    if not line.lower().startswith(b"access-control-allow-")
                ]
            return super().end_headers()

        def _is_authorized(self) -> bool:
            if not expected_token:
                return False
            auth = (self.headers.get("Authorization") or "").strip()
            provided = auth[7:].strip() if auth.startswith("Bearer ") else (self.headers.get("X-Hy-Memory-Bridge-Token") or "").strip()
            if not provided:
                return False
            return hmac.compare_digest(provided.encode("utf-8"), expected_token.encode("utf-8"))

        def _reject_unauthorized(self):
            return sdk_server._json_response(self, 401, {"error": "unauthorized"})

        def do_OPTIONS(self):  # noqa: N802
            # Disallow cross-origin browser preflight requests entirely.
            return sdk_server._json_response(self, 403, {"error": "cors_forbidden"})

        def do_GET(self):  # noqa: N802
            if not self._is_authorized():
                return self._reject_unauthorized()
            return super().do_GET()

        def do_PUT(self):  # noqa: N802
            if not self._is_authorized():
                return self._reject_unauthorized()
            return super().do_PUT()

        def do_DELETE(self):  # noqa: N802
            if not self._is_authorized():
                return self._reject_unauthorized()
            return super().do_DELETE()

        def do_POST(self):  # noqa: N802
            if not self._is_authorized():
                return self._reject_unauthorized()
            path = self.path.split("?")[0].rstrip("/")
            if not path.startswith("/bridge/"):
                return super().do_POST()
            body = sdk_server._read_json_body(self)
            if body is None:
                return sdk_server._json_response(self, 400, {"error": "invalid JSON body"})
            try:
                client = sdk_server._get_client()
                if path == "/bridge/v1/list":
                    result = _list(client, body)
                elif path == "/bridge/v1/search":
                    result = _search(client, body)
                elif path == "/bridge/v1/stats":
                    result = _stats(client, body)
                elif path == "/bridge/v1/delete":
                    result = _delete(client, body)
                elif path == "/bridge/v1/add_lite":
                    result = _add_lite(body)
                elif path == "/bridge/v1/add_scene":
                    result = _add_scene(client, body)
                elif path == "/bridge/v1/complete":
                    result = _complete(body)
                elif path == "/bridge/v1/update":
                    result = _update(client, body)
                elif path == "/bridge/v1/history":
                    result = _history(client, body)
                elif path == "/bridge/v1/stats_overview":
                    result = _stats_overview(client, body)
                elif path == "/bridge/v1/metrics":
                    result = _metrics(client, body)
                elif path == "/bridge/v1/recent_history":
                    result = _recent_history(client, body)
                elif path == "/bridge/v1/finalize":
                    result = _finalize(client, body)
                elif path == "/bridge/v1/profile":
                    result = _profile(client, body)
                elif path == "/bridge/v1/evolve":
                    result = _evolve(client, body)
                elif path == "/bridge/v1/profile_upsert":
                    result = _profile_upsert(client, body)
                elif path == "/bridge/v1/schema":
                    result = {"fields": dict(client._config.basic_profile.effective_fields())}
                elif path == "/bridge/v1/export_memories":
                    result = _export_memories(client, body)
                elif path == "/bridge/v1/import_memories":
                    result = _import_memories(client, body)
                else:
                    return sdk_server._json_response(self, 404, {"error": "not_found", "path": path})
                return sdk_server._json_response(self, 200, result)
            except Exception as error:
                traceback.print_exc()
                return sdk_server._json_response(self, 500, {"error": str(error)})

    sdk_server.MemoryHTTPHandler = BridgeHandler

    def _names(body, plural, singular):
        values = body.get(plural)
        if isinstance(values, list) and values:
            return [str(value) for value in values if value]
        single = body.get(singular)
        return [str(single)] if single else None

    def _clamp_int(value, default, low, high):
        try:
            num = int(value)
        except Exception:
            num = default
        return max(low, min(high, num))

    def _extract_rows(page):
        if not isinstance(page, dict):
            return []
        if isinstance(page.get("memories"), list):
            return page["memories"]
        if isinstance(page.get("vdb"), dict) and isinstance(page["vdb"].get("memories"), list):
            return page["vdb"]["memories"]
        return []

    def _list(client, body):
        limit = _clamp_int(body.get("limit"), 50, 1, 500)
        offset = _clamp_int(body.get("offset"), 0, 0, 100_000)
        kwargs = {
            "limit": limit,
            "offset": offset,
            "order": body.get("order") or "desc",
        }
        user_ids = _names(body, "user_ids", "user_id")
        agent_ids = _names(body, "agent_ids", "agent_id")
        session_ids = _names(body, "session_ids", "session_id")
        if user_ids:
            kwargs["user_ids"] = user_ids
        if agent_ids:
            kwargs["agent_ids"] = agent_ids
        if session_ids:
            kwargs["session_ids"] = session_ids
        if body.get("layers"):
            kwargs["layers"] = body["layers"]
        if body.get("statuses"):
            kwargs["statuses"] = body["statuses"]
        kwargs["scene"] = body.get("scene") or "all"

        if body.get("layers") or os.getenv("MEMORY_MODE", "lite").strip().lower() != "lite":
            return client.list_memories(**kwargs)

        # In lite mode, writes are stored in l1_raw while SDK default list_memories()
        # returns only l2_memory. Merge both so lite memories are always visible in list/counts.
        base_page = client.list_memories(**kwargs)
        raw_kwargs = {**kwargs, "scene": "chat", "layers": ["l1_raw"], "limit": min(500, limit + offset), "offset": 0}
        try:
            raw_page = client.list_memories(**raw_kwargs)
        except Exception:
            return base_page

        merged = []
        seen = set()
        for row in _extract_rows(raw_page) + _extract_rows(base_page):
            if not isinstance(row, dict):
                continue
            mid = str(row.get("memory_id") or row.get("id") or "")
            if mid and mid in seen:
                continue
            if mid:
                seen.add(mid)
            merged.append(row)
        merged.sort(key=lambda r: float(r.get("gmt_modified") or r.get("gmt_created") or r.get("memory_at") or 0), reverse=(kwargs["order"] != "asc"))
        sliced = merged[offset : offset + limit]
        return {"memories": sliced, "total": len(merged), "limit": limit, "offset": offset, "scene": kwargs["scene"]}

    _session_map_by_user = {}

    def _session_map_refresh(client, user_ids):
        now = time.time()
        cache_key = tuple(sorted(user_ids or [DEFAULT_USER_ID]))
        cached = _session_map_by_user.get(cache_key)
        if cached and now - cached["at"] < 60 and cached["map"]:
            return cached["map"]
        mapping = {}
        try:
            pages = [client.list_memories(user_ids=list(cache_key), limit=500, offset=0, scene="chat")]
            if os.getenv("MEMORY_MODE", "lite").strip().lower() == "lite":
                try:
                    pages.append(client.list_memories(user_ids=list(cache_key), limit=500, offset=0, scene="chat", layers=["l1_raw"]))
                except Exception:
                    pass
            for page in pages:
                for row in _extract_rows(page):
                    if not isinstance(row, dict):
                        continue
                    memory_id = row.get("memory_id") or row.get("id")
                    session_id = row.get("session_id")
                    if memory_id and session_id:
                        mapping[str(memory_id)] = str(session_id)
        except Exception:
            mapping = cached["map"] if cached else {}
        if len(_session_map_by_user) > 16:
            _session_map_by_user.clear()
        _session_map_by_user[cache_key] = {"at": now, "map": mapping}
        return mapping

    def _enrich_sessions(client, body, result):
        memory = result.get("memories") if isinstance(result, dict) else None
        if not isinstance(memory, dict):
            return result
        rows = []
        for key in ("normal", "proactive", "schema"):
            value = memory.get(key)
            if isinstance(value, list):
                rows.extend(value)
        if not rows:
            return result
        user_ids = _names(body, "user_ids", "user_id")
        mapping = _session_map_refresh(client, user_ids or [DEFAULT_USER_ID])
        for row in rows:
            if not isinstance(row, dict) or row.get("session_id"):
                continue
            memory_id = str(row.get("memory_id") or row.get("id") or "")
            session_id = mapping.get(memory_id)
            if session_id:
                row["session_id"] = session_id
        return result

    def _search(client, body):
        query = body.get("query")
        if not query:
            raise ValueError("query is required")
        kwargs = {"limit": _clamp_int(body.get("limit"), 10, 1, 100)}
        user_ids = _names(body, "user_ids", "user_id")
        if user_ids:
            kwargs["user_ids"] = user_ids
        agent_ids = _names(body, "agent_ids", "agent_id")
        if agent_ids:
            kwargs["agent_ids"] = agent_ids
        session_ids = _names(body, "session_ids", "session_id")
        if session_ids:
            kwargs["session_ids"] = session_ids
        if body.get("scene"):
            kwargs["scene"] = body["scene"]
        if body.get("search_mode"):
            kwargs["search_mode"] = body["search_mode"]
        if body.get("workspace_id"):
            kwargs["workspace_id"] = str(body["workspace_id"])
        if body.get("branch"):
            kwargs["branch"] = str(body["branch"])
        if body.get("min_score") is not None:
            kwargs["min_score"] = float(body["min_score"])
        result = client.search(query, **kwargs)
        if kwargs.get("agent_ids") != ["personal"]:
            try:
                result = _enrich_sessions(client, body, result)
            except Exception:
                pass
        return result

    def _complete(body):
        import json as _json
        import openai

        prompt = str(body.get("prompt") or "").strip()
        if not prompt:
            raise ValueError("prompt is required")
        base_url = os.getenv("MEMORY_LLM_BASE_URL") or None
        api_key = os.getenv("MEMORY_LLM_API_KEY") or "not-needed"
        model = os.getenv("MEMORY_LLM_MODEL") or "gpt-4.1-mini"
        timeout_sec = float(_clamp_int(os.getenv("MEMORY_LLM_TIMEOUT"), 90, 5, 300))
        token_param = os.getenv("MEMORY_LLM_OUTPUT_TOKEN_PARAMETER", "max_tokens").strip()
        if token_param not in ("max_tokens", "max_completion_tokens"):
            token_param = "max_tokens"
        kwargs = {
            "model": model,
            "messages": [{"role": "user", "content": prompt}],
            token_param: _clamp_int(body.get("maxTokens"), 600, 32, 4096),
        }
        extra_raw = os.getenv("MEMORY_LLM_EXTRA_BODY", "").strip()
        if extra_raw:
            try:
                parsed_extra = _json.loads(extra_raw)
                if isinstance(parsed_extra, dict) and parsed_extra:
                    kwargs["extra_body"] = parsed_extra
            except Exception:
                pass
        elif any(name in model.lower() for name in ("deepseek", "kimi", "qwen", "hunyuan")):
            kwargs["extra_body"] = {"thinking": {"type": "disabled"}}
            kwargs["temperature"] = 1.0 if "kimi" in model.lower() else 0.6
        with openai.OpenAI(api_key=api_key, base_url=base_url, timeout=timeout_sec) as client:
            response = client.chat.completions.create(**kwargs)
            text = (response.choices[0].message.content or "").strip()
        return {"text": text, "model": model}

    def _update(client, body):
        memory_id = str(body.get("memory_id") or body.get("id") or "").strip()
        content = body.get("content")
        if not memory_id:
            raise ValueError("memory_id is required")
        if not isinstance(content, str) or not content.strip():
            raise ValueError("content is required")
        kwargs = {}
        for key in ("kind", "variant", "task"):
            if body.get(key):
                kwargs[key] = str(body[key])
        return client.update(memory_id, content.strip(), **kwargs)

    def _history(client, body):
        memory_id = str(body.get("memory_id") or body.get("id") or "").strip()
        if not memory_id:
            raise ValueError("memory_id is required")
        return {"events": client.history(memory_id)}

    def _stats_overview(client, body):
        user_ids = _names(body, "user_ids", "user_id") or [DEFAULT_USER_ID]
        kwargs = {"user_id": user_ids[0]}
        statuses = body.get("statuses")
        if isinstance(statuses, list) and statuses:
            kwargs["statuses"] = [str(s) for s in statuses]
        return client.memory_stats(**kwargs)

    def _metrics(client, body):
        minutes = _clamp_int(body.get("minutes"), 60, 1, 1440)
        return client.get_metrics(minutes)

    def _recent_history(client, body):
        user_ids = _names(body, "user_ids", "user_id") or [DEFAULT_USER_ID]
        agent_ids = _names(body, "agent_ids", "agent_id") or None
        limit = _clamp_int(body.get("limit"), 20, 1, 200)
        return {"events": client.get_recent_history(user_ids[0], agent_ids, limit)}

    def _profile_upsert(client, body):
        from hy_memory.agent.tools.basic_profile import upsert_basic_profile

        kv = body.get("kv")
        if not isinstance(kv, dict) or not kv:
            raise ValueError("kv must be a non-empty object")
        allowed = list(client._config.basic_profile.effective_fields())
        user_id = str(body.get("user_id") or DEFAULT_USER_ID)

        async def run():
            return await upsert_basic_profile(
                user_id=user_id,
                kv={str(k): str(v) for k, v in kv.items() if str(v).strip()},
                vector_store=client._vector_store,
                embed_service=client._embed_service,
                allowed_fields=allowed,
            )

        result = client._loop_thread.run(run())
        return result.to_dict() if hasattr(result, "to_dict") else {"success": bool(getattr(result, "success", False))}

    def _evolve(client, body):
        kwargs = {
            "user_id": str(body.get("user_id") or DEFAULT_USER_ID),
            "agent_id": str(body.get("agent_id") or "personal"),
        }
        if body.get("max_batches"):
            kwargs["max_batches"] = int(body["max_batches"])
        if body.get("language"):
            kwargs["language"] = str(body["language"])
        return client.evolve(**kwargs)

    def _profile(client, body):
        return client.get_user_profile(user_id=str(body.get("user_id") or DEFAULT_USER_ID))

    def _finalize(client, body):
        session_id = str(body.get("session_id") or "").strip()
        if not session_id:
            raise ValueError("session_id is required")
        kwargs = {
            "user_id": str(body.get("user_id") or DEFAULT_USER_ID),
            "session_id": session_id,
        }
        if body.get("agent_id"):
            kwargs["agent_id"] = str(body["agent_id"])
        if body.get("language"):
            kwargs["language"] = str(body["language"])
        return client.finalize_session(**kwargs)

    def _add_scene(client, body):
        if not body.get("data"):
            raise ValueError("data is required")
        kwargs = {"user_id": str(body.get("user_id") or DEFAULT_USER_ID)}
        for key in ("agent_id", "session_id", "source"):
            if body.get(key):
                kwargs[key] = str(body[key])
        if body.get("scene"):
            kwargs["scene"] = str(body["scene"])
        if body.get("workspace_id"):
            kwargs["workspace_id"] = str(body["workspace_id"])
        if body.get("branch"):
            kwargs["branch"] = str(body["branch"])
        result = client.add(body["data"], **kwargs)
        if isinstance(result, dict) and body.get("with_usage"):
            tokens = result.get("extract_tokens") or {}
            result = {
                **result,
                "usage": {
                    "prompt": int(tokens.get("prompt") or 0),
                    "completion": int(tokens.get("completion") or 0),
                    "total": int(tokens.get("total") or 0),
                },
            }
        return result

    def _add_lite(body):
        data = body.get("data")
        if isinstance(data, list):
            text = "\n".join(
                str(item.get("content") or "").strip()
                for item in data
                if isinstance(item, dict) and str(item.get("content") or "").strip()
            )
        else:
            text = str(data or "").strip()
        if not text:
            raise ValueError("data is required")
        kwargs = {"user_id": str(body.get("user_id") or DEFAULT_USER_ID)}
        for key in ("agent_id", "session_id", "source"):
            if body.get(key):
                kwargs[key] = str(body[key])
        if body.get("memory_at"):
            kwargs["memory_at"] = body["memory_at"]
        return _get_lite_client().add(text, **kwargs)

    def _stats(client, body):
        user_ids = _names(body, "user_ids", "user_id") or [DEFAULT_USER_ID]
        page = client.list_memories(user_ids=user_ids, limit=1, offset=0, scene="all")
        totals = page.get("totals") or {}
        return {
            "scene": "stats",
            "totals": {store: int(totals.get(store, 0) or 0) for store in ("chat", "working", "coding")},
        }

    def _delete(client, body):
        memory_id = body.get("id")
        if not memory_id:
            raise ValueError("id is required")
        attempts = []
        if body.get("kind"):
            attempts.append({"kind": body["kind"]})
        attempts.append({})
        if body.get("variant"):
            attempts.append({"variant": body["variant"]})
        last = None
        for extra in attempts:
            try:
                return client.delete(memory_id, **extra)
            except Exception as error:
                last = error
        raise last if last else RuntimeError("delete failed")

    def _export_memories(client, body):
        user_id = str(body.get("user_id") or DEFAULT_USER_ID).strip() or DEFAULT_USER_ID
        kwargs = {
            "include_embeddings": body.get("include_embeddings", True) is not False,
        }
        if isinstance(body.get("layers"), list) and body["layers"]:
            kwargs["layers"] = [str(layer) for layer in body["layers"]]
        if body.get("limit"):
            kwargs["limit"] = int(body["limit"])
        return client.export_user_memories(user_id, **kwargs)

    def _import_memories(client, body):
        user_id = str(body.get("user_id") or DEFAULT_USER_ID).strip() or DEFAULT_USER_ID
        nodes = body.get("nodes")
        if not isinstance(nodes, list):
            raise ValueError("nodes must be a list")
        require_empty = body.get("require_empty", True) is not False
        return client.import_user_memories(user_id, nodes, require_empty=require_empty)


DEVELOPER_PROFILE_FIELDS = {
    "name": "The user's full name or the name they prefer to be called.",
    "role": "The user's own job title or role.",
    "location": "The user's city or region of residence.",
    "languages": "Programming languages the user states they write in.",
    "frameworks": "Frameworks the user states they use.",
    "tools": "Editors and package managers the user states they use.",
    "platforms": "Operating systems the user states they work on.",
}


def apply_profile_schema() -> None:
    mode = os.getenv("HY_MEMORY_PROFILE_SCHEMA", "developer").strip().lower()
    if mode in ("", "default", "sdk"):
        return
    try:
        from hy_memory.config import BasicProfileConfig, MemoryConfig

        original_from_env = MemoryConfig.from_env
        profile_fields = dict(DEVELOPER_PROFILE_FIELDS)

        def from_env(cls):
            config = original_from_env.__func__(cls)
            config.basic_profile = BasicProfileConfig(fields=dict(profile_fields))
            return config

        MemoryConfig.from_env = classmethod(from_env)
    except Exception:
        traceback.print_exc()


def install_factory() -> None:
    from hy_memory import server as sdk_server
    from hy_memory.client import HyMemoryClient
    from hy_memory.config import MemoryConfig

    use_local = os.getenv("HY_MEMORY_LOCAL_EMBED", "0") == "1"
    apply_profile_schema()

    def build():
        config = MemoryConfig.from_env()
        if use_local:
            return HyMemoryClient(config=config, embedding_service=_get_local_embedder())
        return HyMemoryClient(config=config)

    def get_client():
        if sdk_server._client is not None:
            return sdk_server._client
        client = build()
        sdk_server._client = client
        return sdk_server._client

    sdk_server._get_client = get_client


def main() -> int:
    import argparse

    parser = argparse.ArgumentParser(description="Antigravity Hy-Memory sidecar")
    parser.add_argument("--port", type=int, required=True)
    parser.add_argument("--host", type=str, default="127.0.0.1")
    args = parser.parse_args()

    if os.getenv("HY_MEMORY_LOCAL_EMBED", "0") == "1":
        os.environ.setdefault("MEMORY_EMBEDDING_DIMS", str(LOCAL_MODEL_DIMS))

    install_bridge_routes()
    install_factory()
    from hy_memory import server as sdk_server

    print(
        f"hy-bridge: starting on {args.host}:{args.port} mode={os.getenv('MEMORY_MODE', 'lite')} local_embed={os.getenv('HY_MEMORY_LOCAL_EMBED', '0')}",
        flush=True,
    )
    try:
        sdk_server.run_server(port=args.port, host=args.host)
    except Exception:
        traceback.print_exc()
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
