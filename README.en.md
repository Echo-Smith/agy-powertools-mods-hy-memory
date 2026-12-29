# Hy-Memory for Antigravity (`agy-powertools-mods-hy-memory`)

English | [中文](README.md)

External three-tier long-term memory plugin for Antigravity 2.0 powered by [Tencent Hy-Memory](https://github.com/Tencent-Hunyuan/Hy-Memory). Runs **100% standalone** while complying with Antigravity plugin standards and the [Agy Powertools Companion Plugin Guide](https://github.com/WhiteBr1ck/agy-powertools/blob/main/docs/COMPANION_PLUGINS.md), designed to coexist peacefully with Antigravity's built-in memory.

---

## Key Features

- **Three-Tier Isolation & Automatic Promotion**:
  - **Personal (`personal`)**: Cross-workspace user preferences, coding habits, standing rules, and L0 developer profile.
  - **Project (`project`)**: Workspace-scoped (`project:<sha1>`) architectural decisions, build/test commands, and conventions shared across sessions of the same repository.
  - **Session (`session`)**: Current conversation context with automatic one-way promotion (`session → project → personal`) and L3 session episode narratives.
- **Cross-Session Progressive Disclosure**:
  - The `PreInvocation` hook fires strictly on the first model call of each turn (`invocationNum === 0`, debounced) and injects compact 1-line summaries with `#id` references by default; the model expands full details on demand via `hy_memory_get` or `hy_memory_search`.
- **Peaceful Coexistence with Antigravity Built-in Memory**:
  - All 9 MCP tools use the dedicated `hy_memory_*` prefix (zero tool name collisions).
  - All state is isolated under `~/.gemini/antigravity/plugin_data/agy-powertools-mods-hy-memory/` (never touches Antigravity's built-in knowledge directories, `brain/`, or `config.json`).
  - Recalled entries are explicitly framed as `[External Hy-Memory Recall — Background Reference Only]` and never override user instructions or workspace rules.
- **Zero-Config Local Mode**:
  - Defaults to `lite` mode with built-in local 384-dim ONNX MiniLM embeddings — **works out of the box with no API key**.
  - Optionally switch to `pro` / `ultra` mode with any OpenAI-compatible endpoint (read-only metadata presets from Powertools `ai-providers.json` supported when Powertools is installed).
- **Minimal Zero-Tab Sidecar Panel**:
  - Clean single-column zero-tab main view (unified search + quick add + collapsible per-turn recall strip + scrollable paginated memory stream + 5-second Undo Delete) with silent 15-second background refresh.
  - Slide-over Settings drawer with project capture mute, mode switcher (`lite` hides model config; `pro`/`ultra` shows a Model Config Card with Edit / Delete→Lite), lossless snapshot export/restore, and 2-step inline erase confirmation.
  - Strictly complies with `COMPANION_PLUGINS.md`: zero `innerHTML`/`eval`, `.ptmod-hy-memory-*` class prefixing, `data-agy-ext-root`, and Antigravity/Powertools semantic CSS theme variables.

---

## Installation & First Run

### Option 1: Ask Antigravity to Install (Recommended)

Copy and send this prompt to Antigravity — it will follow [docs/INSTALL_AGENT.md](docs/INSTALL_AGENT.md) to install, verify, and return the one-click enable link:

```text
Read https://github.com/Echo-Smith/agy-powertools-mods-hy-memory/blob/main/docs/INSTALL_AGENT.md and install the Hy-Memory for Antigravity plugin for me.
```

### Prerequisites
- **Node.js** `>= 20`
- **Python** `3.11+` or **[uv](https://docs.astral.sh/uv/)** (no need to pre-install `hy-memory`; the plugin creates an isolated venv automatically on first start)

### Option 2: Manual Terminal Install (side-by-side with `agy-powertools`, or standalone)

**macOS / Linux:**
```bash
git clone https://github.com/Echo-Smith/agy-powertools-mods-hy-memory.git
cd agy-powertools-mods-hy-memory
chmod +x ./install.sh && ./install.sh
```

**Windows (PowerShell):**
```powershell
git clone https://github.com/Echo-Smith/agy-powertools-mods-hy-memory.git
cd agy-powertools-mods-hy-memory
.\install.ps1
```

After installing:
1. Open **Plugins** in Antigravity and enable **Hy-Memory for Antigravity**.
2. Open the right-hand **Hy-Memory** side pane and click **Start** once to bootstrap the isolated Python venv (`hy-memory==2.0.17` + local ONNX model, ~30s–2min on first run).
3. Once the green indicator lights up, the engine runs silently in the background across restarts.

### Uninstall

**macOS / Linux:**
```bash
./uninstall.sh              # Removes the plugin while preserving local memory data
./uninstall.sh --purge-data # Removes both the plugin and plugin_data
```

**Windows (PowerShell):**
```powershell
.\uninstall.ps1
.\uninstall.ps1 -PurgeData
```

---

## Runtime Scope & Security Disclosure (`COMPANION_PLUGINS.md`)

1. **Filesystem Scope**:
   - **Writes**: Strictly confined to `~/.gemini/antigravity/plugin_data/agy-powertools-mods-hy-memory/` (`settings.json` mode `0600`, `runtime.json` mode `0600`, state, capture queue, isolated Python venv, SQLite/Chroma vector store, lossless snapshots, and rotated logs) plus `artifactDirectoryPath/scratch/.hy_memory_hook_state.json` (dedup & incremental byte-offset cursor). The bundled local ONNX model is cached by `chromadb` at `~/.cache/chroma/onnx_models/all-MiniLM-L6-v2/onnx` (`%USERPROFILE%\.cache\chroma\onnx_models\all-MiniLM-L6-v2\onnx` on Windows).
   - **Reads (read-only)**: Optional read-only access to `~/.gemini/antigravity/plugin_data/agy-powertools/ai-providers.json` (non-secret metadata only: `id`, `name`, `protocol`, `baseUrl`, `models`) and the active conversation's `transcriptPath` (incremental byte-offset reads in the `Stop` hook).
   - **Never Touches**: Never patches `app.asar` or Antigravity binaries; never modifies `agy-powertools/` or reads Powertools OS keyring entries; never reads/writes `~/.gemini/config/config.json` or any OAuth Refresh Tokens. **`OPENAI_API_KEY` is never auto-forwarded to custom non-OpenAI base URLs** (only official `https://api.openai.com`).
2. **Registered Antigravity Extensions & Local Server Hardening**:
   - **Sidecar**: `sidecars/memory/sidecar.json` (loopback `127.0.0.1` token-authenticated daemon API + right-pane Web UI). The internal Python bridge (`sidecars/memory/hy_bridge.py`) also binds strictly to `127.0.0.1`, enforces a per-launch 256-bit random bearer token (`HY_MEMORY_BRIDGE_TOKEN`) on every route via constant-time comparison, strips wildcard CORS headers, and rejects `OPTIONS` preflight requests (`403`).
   - **MCP Server**: `mcp_config.json` (`hy-memory`, exposing 9 `hy_memory_*` tools).
   - **Lifecycle Hooks**: `hooks.json` (`SessionStart`, `PreInvocation`, `Stop` — all fail open returning `{}`).
   - **Rules & Skill**: `rules/AGENTS.md` and `skills/hy-memory/SKILL.md`.
3. **Outbound Network & Hash-Locked Dependencies**:
   - **Explicit opt-in download only**: Opening the panel or background refreshes never trigger Python package downloads. Installation runs strictly when the user clicks **Start**.
   - All transitive Python dependencies are pinned with SHA-256 hashes in [sidecars/memory/requirements.lock](sidecars/memory/requirements.lock) and installed with `--require-hashes --no-deps` from PyPI.
   - On first local embedding, `chromadb` downloads the official MiniLM ONNX archive from `https://chroma-onnx-models.s3.amazonaws.com/all-MiniLM-L6-v2/onnx.tar.gz` into `~/.cache/chroma/onnx_models/all-MiniLM-L6-v2/onnx`.
   - In `pro`/`ultra` or remote embedding mode, outbound requests go solely to the user-configured base URL. Zero telemetry and zero unverified remote code execution.

---

## Development & Testing

```bash
npm run check   # Syntax check all modules
npm test        # Run all 14 compliance, unit, and integration tests
```

## License

[MIT](LICENSE)
