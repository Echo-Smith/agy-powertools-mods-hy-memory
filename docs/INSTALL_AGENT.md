# Agent Installation Guide (`agy-powertools-mods-hy-memory`)

This document instructs an AI coding agent (such as Antigravity) how to safely install or upgrade **Hy-Memory for Antigravity** (`agy-powertools-mods-hy-memory`) on macOS, Linux, or Windows.

## Hard Safety Rules

1. **Install side-by-side**: Only write to `~/.gemini/config/plugins/agy-powertools-mods-hy-memory/` (`%USERPROFILE%\.gemini\config\plugins\agy-powertools-mods-hy-memory\` on Windows).
2. **Never modify** `~/.gemini/config/plugins/agy-powertools/`, `~/.gemini/config/config.json`, or Antigravity's `app.asar` / installation binaries.
3. **Never delete** `~/.gemini/antigravity/plugin_data/agy-powertools-mods-hy-memory/` during an install or upgrade (that directory stores the user's memories and snapshots).
4. **Never call restricted mutation RPCs** (`JetboxWriteState`, `InstallCustomization`, `DeletePlugin`) to enable the plugin; always hand the user the `customization://agy-powertools-mods-hy-memory` link.

## Step 1: Clone to a temporary folder and run the installer

### macOS / Linux
```bash
TMP_DIR="$(mktemp -d)"
git clone --depth 1 https://github.com/Echo-Smith/agy-powertools-mods-hy-memory.git "$TMP_DIR/hy-memory"
chmod +x "$TMP_DIR/hy-memory/install.sh"
"$TMP_DIR/hy-memory/install.sh"
rm -rf "$TMP_DIR"
```

### Windows (PowerShell)
```powershell
$TmpDir = Join-Path ([System.IO.Path]::GetTempPath()) ("agy-hy-memory-" + [System.Guid]::NewGuid().ToString("N"))
git clone --depth 1 https://github.com/Echo-Smith/agy-powertools-mods-hy-memory.git $TmpDir
& (Join-Path $TmpDir "install.ps1")
Remove-Item -Recurse -Force $TmpDir
```

## Step 2: Verify the installation

Confirm that `plugin.json` exists inside `~/.gemini/config/plugins/agy-powertools-mods-hy-memory/` and parses cleanly with `"name": "agy-powertools-mods-hy-memory"`.

## Step 3: Hand back to the user

Reply concisely with:
1. Confirmation that `agy-powertools-mods-hy-memory` has been installed to `~/.gemini/config/plugins/agy-powertools-mods-hy-memory/`.
2. The direct Antigravity plugin link so the user can enable it (keyed on directory name):
   `[Hy-Memory for Antigravity](customization://agy-powertools-mods-hy-memory)`
   *(Note: if clicking the link shows "No plugin found", ask the user to refresh or restart Antigravity once so the UI picks up the newly created directory.)*
3. Remind the user to open the right-hand **Hy-Memory** side pane and click **Start (启动)** once on first run to bootstrap the isolated Python venv (`hy-memory==2.0.17` + local 384-dim ONNX model, no API key required in default `lite` mode).
