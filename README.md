# Hy-Memory for Antigravity (`agy-powertools-mods-hy-memory`)

[English](README.en.md) | 中文

基于 [Tencent Hy-Memory](https://github.com/Tencent-Hunyuan/Hy-Memory) 打造的 Antigravity 2.0 外挂三层长期记忆插件。可**完全独立运行**，同时严格遵守 Antigravity 插件开发规范与 [Agy Powertools 社区伴生插件开发指南](https://github.com/WhiteBr1ck/agy-powertools/blob/main/docs/COMPANION_PLUGINS.md)，与 Antigravity 内置记忆和平共存。

---

## 核心特性

- **三层作用域隔离与自动沉淀**：
  - **个人（`personal`）**：跨项目偏好、编码习惯、长期规则与 L0 个人画像。
  - **项目（`project`）**：按工作区路径哈希隔离的架构决定、构建/测试命令与仓库约定，支持同项目跨会话自动复用。
  - **会话（`session`）**：当前对话上下文，后台按轮次自动向 `project → personal` 单向沉淀并生成 L3 会话叙事。
- **跨会话记忆渐进式披露（Progressive Disclosure）**：
  - `PreInvocation` Hook 仅在每轮首次模型调用（`invocationNum === 0`）触发并按轮次防重，默认仅注入轻量 1 行摘要与 `#id`，模型按需调用 `hy_memory_get` 或 `hy_memory_search` 展开全文，避免上下文膨胀。
- **与 Antigravity 内置记忆和平共存**：
  - 所有 9 个 MCP 工具均使用 `hy_memory_*` 专属前缀，零工具名冲突。
  - 所有数据严格隔离在 `~/.gemini/antigravity/plugin_data/agy-powertools-mods-hy-memory/`，绝不触碰 Antigravity 内置记忆目录、`brain/` 或 `config.json`。
  - 召回注入明确标注 `[External Hy-Memory Recall — Background Reference Only]`，不覆盖用户请求或内置规则。
- **开箱即用，全程无感**：
  - 默认 `lite` 模式 + 本地内置 ONNX MiniLM（384 维），**无需填写任何 API Key** 即可零成本本地运行。
  - 也可随时切到 `pro` / `ultra` 模式接入独立 OpenAI 兼容模型（支持只读带入 Powertools `ai-providers.json` 非敏感元数据）。
- **极简 0 Tab 右侧伴随面板**：
  - 主视图 0 Tab 单列流（搜索 + 快捷记一条 + 本轮召回折叠微条 + 统一记忆流 + 分页 + 5 秒撤销删除），后台 15 秒静默刷新；设置页收起项目静音、运行模式（`lite` 隐藏模型配置、`pro`/`ultra` 卡片化管理）、无损快照导出/恢复与二次确认清空数据。
  - 严格遵守 `COMPANION_PLUGINS.md`：零 `innerHTML` / `eval`、`.ptmod-hy-memory-*` 类名前缀与 `data-agy-ext-root` 隔离、原生主题 CSS 变量自适应。

---

## 安装与初次使用

### 方式一：一句提示词交给 Antigravity 自动安装（最推荐）

直接复制下面这句话发给 Antigravity，它会自动按 [docs/INSTALL_AGENT.md](docs/INSTALL_AGENT.md) 完成跨平台安装、校验并给出启用链接：

```text
请阅读 https://github.com/Echo-Smith/agy-powertools-mods-hy-memory/blob/main/docs/INSTALL_AGENT.md 并帮我安装 Hy-Memory for Antigravity 插件。
```

### 前置环境
- **Node.js** `>= 20`
- **Python** `3.11+` 或 **[uv](https://docs.astral.sh/uv/)**（首次启动自动创建隔离虚拟环境并安装 `hy-memory==2.0.17`，无需手动安装框架）

### 方式二：终端手动安装（与 `agy-powertools` 平级并排存放，也可脱离 Powertools 单独使用）

**macOS / Linux：**
```bash
git clone https://github.com/Echo-Smith/agy-powertools-mods-hy-memory.git
cd agy-powertools-mods-hy-memory
chmod +x ./install.sh && ./install.sh
```

**Windows (PowerShell)：**
```powershell
git clone https://github.com/Echo-Smith/agy-powertools-mods-hy-memory.git
cd agy-powertools-mods-hy-memory
.\install.ps1
```

安装完成后：
1. 打开 Antigravity 左侧栏 **Plugins**，启用 **Hy-Memory for Antigravity**；
2. 打开右侧 **Hy-Memory** 面板，点击右上角 **「启动」** 完成首次隔离 Python 环境初始化（仅首次需要，约 30 秒～2 分钟）；
3. 绿点亮起后即可全程无感使用，以后每次启动 Antigravity 自动后台就绪。

### 卸载

**macOS / Linux：**
```bash
./uninstall.sh              # 卸载插件本体，默认保留本地记忆数据
./uninstall.sh --purge-data # 同时彻底删除 plugin_data 下的本地记忆数据
```

**Windows (PowerShell)：**
```powershell
.\uninstall.ps1
.\uninstall.ps1 -PurgeData
```

---

## 运行时范围与安全透明披露（遵循 `COMPANION_PLUGINS.md`）

1. **本地文件访问范围**：
   - **写入**：仅限 `~/.gemini/antigravity/plugin_data/agy-powertools-mods-hy-memory/`（`settings.json` 权限 `0600`、`runtime.json` 权限 `0600`、状态、队列、隔离 Python venv、SQLite/Chroma 向量库、无损快照与轮转日志）以及当前对话的 `artifactDirectoryPath/scratch/.hy_memory_hook_state.json`（防重与增量字节偏移游标）；本地 ONNX 嵌入模型由 `chromadb` 缓存于 `~/.cache/chroma/onnx_models/all-MiniLM-L6-v2/onnx`（Windows：`%USERPROFILE%\.cache\chroma\onnx_models\all-MiniLM-L6-v2\onnx`）。
   - **只读**：可选只读读取 `~/.gemini/antigravity/plugin_data/agy-powertools/ai-providers.json`（仅 `id` / `name` / `protocol` / `baseUrl` / `models` 非敏感元数据）与当前会话的 `transcriptPath`（供 `Stop` Hook 增量读取）。
   - **绝不触碰**：不修改 `app.asar` 或 Antigravity 安装目录；不修改 `agy-powertools/` 目录与 Powertools 的任何配置或系统钥匙串；不读写 `~/.gemini/config/config.json` 或任何 OAuth Refresh Token；**自定义模型 Base URL 未填写密钥时绝不自动发送环境变量 `OPENAI_API_KEY`**（仅官方 `https://api.openai.com` 允许回退）。
2. **注册的 Antigravity 扩展点与本地服务安全**：
   - **Sidecar**：`sidecars/memory/sidecar.json`（127.0.0.1 令牌鉴权回环守护 API + 极简 Web UI）。底层 Python 桥接服务（`sidecars/memory/hy_bridge.py`）同样监听 `127.0.0.1` 并强制校验每次启动生成的 256 位随机令牌（`HY_MEMORY_BRIDGE_TOKEN`），剥离所有通配符 CORS 响应头并拒绝 `OPTIONS` 预检请求（返回 `403`）。
   - **MCP Server**：`mcp_config.json`（`hy-memory`，提供 9 个 `hy_memory_*` 工具）。
   - **Lifecycle Hooks**：`hooks.json`（`SessionStart`、`PreInvocation`、`Stop`，所有异常均 fail-open 返回 `{}`）。
   - **Rules & Skill**：`rules/AGENTS.md` 与 `skills/hy-memory/SKILL.md`。
3. **外部网络请求与依赖锁定**：
   - **仅在用户手动点击侧边栏「启动」时**才会触发初始化安装（打开面板或自动刷新绝不静默下载）。
   - Python 依赖通过 [sidecars/memory/requirements.lock](sidecars/memory/requirements.lock) 锁定全部传递依赖的 SHA-256 校验值，并使用 `--require-hashes --no-deps` 从 PyPI 校验安装。
   - 本地 ONNX 嵌入模型首次向量化时由 `chromadb` 从官方地址 `https://chroma-onnx-models.s3.amazonaws.com/all-MiniLM-L6-v2/onnx.tar.gz` 下载并缓存至上述 `~/.cache/chroma/onnx_models/all-MiniLM-L6-v2/onnx`。
   - `pro`/`ultra` 模式或远程 Embedding 仅访问用户显式配置的 Base URL。零遥测、零静默远程脚本执行。

---

## 开发与测试

```bash
npm run check   # 语法检查全部模块
npm test        # 运行 14 项合规、单元与集成测试
```

## 开源许可

[MIT](LICENSE)
