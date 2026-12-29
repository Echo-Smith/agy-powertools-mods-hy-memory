---
name: hy-memory
description: Manage and query external three-tier long-term memory (personal, project, session) via Tencent Hy-Memory MCP tools without conflicting with Antigravity built-in memory. Use when the user asks to search, save, list, edit, delete, permanently forget, or inspect stats in Hy-Memory.
---

# Hy-Memory for Antigravity

This skill guides you in operating the `agy-powertools-mods-hy-memory` external memory plugin.

## Three-Tier Memory Model

| Tier | Scope | What belongs here |
| :--- | :--- | :--- |
| `personal` | Global across all workspaces | User preferences, coding style, tool/OS habits, standing rules |
| `project` | Scoped per workspace (`project:<sha1>`) | Architecture decisions, build/test commands, repository conventions |
| `session` | Scoped per conversation | Current conversation details and working context |

## Available MCP Tools (`hy-memory` server)

All tools are prefixed with `hy_memory_` to avoid any collision with Antigravity built-in tools:

- `hy_memory_search`: Semantic + lexical search across `personal`, `project`, and `session` tiers (pass `allProjects: true` for cross-project search, or `brief: true` for progressive 1-line summaries).
- `hy_memory_add`: Store a self-contained statement. Omit `tier` to auto-infer (`personal` vs `project`), or specify `tier` explicitly.
- `hy_memory_list`: Paginated listing for one tier, with optional semantic `query`, `tag`, or `brief: true` filter.
- `hy_memory_get`: Read a single memory record by ID (used to expand progressive-disclosure recall entries).
- `hy_memory_update`: Edit a `personal` memory in place (preserves ID and change history).
- `hy_memory_delete`: Delete a `project` or `session` memory by ID.
- `hy_memory_forget`: Delete a memory and record its SHA-256 hash so background capture cannot reintroduce it.
- `hy_memory_stats`: Inspect sidecar engine status, 3-tier memory counts, and 7-day recall/write token usage.
- `hy_memory_profile`: Read the assembled L0/identity user profile.

## Coexistence & Safety Rules

1. Never instruct the user to disable Antigravity's built-in memory; Hy-Memory is strictly an optional external complement.
2. Never store secrets, credentials, API keys, or private tokens in Hy-Memory.
3. If a tool reports that the Hy-Memory sidecar is not running, guide the user to open the **Hy-Memory** side pane in Antigravity and click **启动引擎 (Start)**.
