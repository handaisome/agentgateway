# runner — 站点侧 A2A agent 守护进程

把本机安装的 CLI 编码 agent（Claude Code、Codex、deepseek-herness-agent/dsh、
任意命令模板 agent）包装成标准 A2A server，向中心 registry 维持心跳租约，
按派发任务在独立工作目录中执行。纯 Go stdlib，单二进制。

调用方（任务编排系统）**只经 agentgateway 路由到达 runner**：网关的 a2a 过滤器
会把 agent card 的 url 改写回网关地址，runner 真实地址不暴露。

## 配置 v2（agentfleet 控制面，`-config runner.json`）

```json
{
  "runnerId": "runner-office-01",     // 全局唯一，^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$
  "name": "Office runner 01",
  "site": "site-a",
  "listenAddr": "192.168.10.21:9100",
  "advertiseEndpoint": "192.168.10.21:9100",
  "control": {
    "url": "http://192.168.0.253:6690",
    "tokenFile": "/etc/fleet/runner.token",
    "enrollToken": "<one-time>",
    "intervalSeconds": 15,
    "protocolVersion": 2
  },
  "workspaceRoots": ["/srv/agw-fleet/work"],
  "maxConcurrentTasks": 2,
  "taskWorkDir": "/srv/agw-fleet/work",
  "taskTimeoutSeconds": 3600,
  "workspaceRetentionDays": 0,
  "adapters": []
}
```

v2 行为：

1. `tokenFile` 不存在 → `POST /inf/fleet/runner/enroll`（一次性 enrollToken），
   成功后 0600 写入；token 文件即后续所有控制面调用的凭据。
2. 每 `intervalSeconds` 拉 `/inf/fleet/runner/state`；revision 变化时校验并热加载
   adapters，原子写 `desired.json`（与 token 同目录），失败保留 last-known-good
   并上报 `degraded`。
3. 同一循环上报 `/status`（心跳 + observedRevision + card/skills + busy/capacity）。
4. 任务事件按 `(taskId, seq)` 写 `outbox.jsonl`，断网/重启后继续重试；
   `taskId` 取 `metadata.fleetTaskId`（旧客户端无该字段时 runner 自生成）。

`workspaceRetentionDays` > 0 时，启动即清理、之后每 6h 清理 `taskWorkDir/workspaces/`
下超过该天数未修改的持久 workspace；0 = 永久保留（默认）。持久 workspace 是
**站点本地**目录：v3 约定一个 runner 承载一个 agent，不做跨 runner 迁移。

**adapters 可留空**：由控制面下发覆盖。校验规则：runtimeKind ∈
claude|codex|command|mock；model 必须在 `limits.allowedModels`；binary 必须可执行；
`binding.workspaceRoot` 必须落在 `workspaceRoots` 内。

**工具授权桥**：profile 设 `permissionPrompt: true`（仅 `runtimeKind=claude`）时，runner 在
启动时于 token 同目录生成 `mcp-fleet-approval.json`，并给 claude 追加
`--mcp-config <该文件> --permission-prompt-tool mcp__fleet_approval__approve`。需要审批的
工具调用经 `permission-mcp` 子命令上报 agentfleet，等待平台允许/拒绝；超时（默认 300s，
可用 `FLEET_PERMISSION_TIMEOUT_SECONDS` 调整）按拒绝处理。每任务注入 `FLEET_TASK_ID`
供 MCP 子进程定位任务。详见 `fio/docs/agent-fleet-permissions.md`。

旧 registry 模式（A 过渡）：保留 `id` + `registry` 字段，两者同时配置时以
`control.url` 为准。环境变量覆盖：`RUNNER_ID` `RUNNER_SITE` `RUNNER_ENDPOINT`
`REGISTRY_URL` `REGISTRY_TOKEN` `RUNNER_CONTROL_URL` `RUNNER_CONTROL_TOKEN_FILE`
`RUNNER_ENROLL_TOKEN`。

## 适配器类型

| type | 执行方式 |
|---|---|
| `claude` | `claude -p <task> --output-format json`（产物取 JSON 的 `result` 字段） |
| `codex` | `codex exec --skip-git-repo-check <task>` |
| `command` | 任意程序 + `argsTemplate`（`{{.task}}` 占位）——dsh/deepseek-herness-agent 用这个，按真实 CLI 调整 |
| `mock` | 进程内模拟（sleep + 回显 prompt），冒烟测试用 |

公共字段：`binary`（覆盖默认程序名）、`extraArgs`（追加参数）、`workingDir`
（覆盖全局 taskWorkDir）、`description`/`tags`（进 agent card 的 skills）。
**新增一种 agent 支持 = 加一段配置，不改代码。**

## 任务级模型指定（modelRef）

派发方在 `message.metadata.modelRef` 指定本次任务使用的模型
（`provider:model_id` 或裸 `model_id`，真源 = 平台 asset 模型资产）。runner 行为：

1. 任务开始时凭 runner 令牌 `GET /inf/fleet/runner/tasks/{taskId}/model-runtime`
   拉取运行时 `{provider, protocol, model, apiBase, apiKey}`（agentfleet 代理
   asset 解析，内存短 TTL 缓存；密钥不进 A2A 消息体）。拉取失败 → 任务 failed。
2. 协议闸门：claude 适配器只接受 `anthropic` 协议端点；codex 只接受 `openai`
   wire；不兼容组合直接 failed（openai 兼容端点需经转换网关注册为资产）。
3. **非侵入注入**（per-task 进程级，不写 `~/.claude`、`~/.codex`、desired.json）：
   - claude：env `ANTHROPIC_BASE_URL` / `ANTHROPIC_AUTH_TOKEN` + argv `--model`
   - codex：任务目录生成 0600 临时 `CODEX_HOME`（config.toml 用 `env_key` 间接
     引用密钥，文件本身不含密钥）+ env `CODEX_HOME` / `FLEET_PROVIDER_API_KEY`
     + argv `-m`
   - command：env `FLEET_MODEL_PROVIDER/PROTOCOL/ID/API_BASE/API_KEY` +
     `argsTemplate` 支持 `{{.model}}` 占位符
4. 默认值链：任务 modelRef > profile.model（revision 快照，非空时同样下发
   `--model`/`-m`）> CLI 自身默认。不带 modelRef 的任务零额外开销。

密钥只存在于子进程 env / 600 权限临时文件，随任务目录生命周期销毁；
runner 日志与 `desired.json` 永不出现 apiKey。设计详见
`fio/docs/agent-fleet-model-dispatch.md`。

## A2A 接口

- `GET <任意路径>/.well-known/agent-card.json`（兼容旧版 `agent.json`）→ agent card
- `POST <任意路径>` → JSON-RPC：
  - `message/send`：异步建任务，`params.metadata.skill` 选适配器（缺省第一个），
    立即返回 `submitted/working` 状态的任务对象
  - `tasks/get` / `tasks/cancel`：轮询与取消
  - `message/stream`：Phase 1 未实现（返回 UnsupportedOperation，用轮询）
- 任务终态：`completed`（产物在 `artifacts[0].parts[0].text`，最多保留 256K 字符；
  更大的设备由 agentfleet 落盘换成签名 URL）/
  `failed`（含错误与超时信息）/ `canceled`

## 执行模型

- 每任务独立目录 `<taskWorkDir>/<task-id>/`，全量输出 tee 到 `output.log`
- 取消/超时杀整棵进程树：Linux/macOS 用进程组 `SIGKILL(-pgid)`，
  Windows 用 Job Object `TerminateJobObject`（见下）
- 并发 = `maxConcurrentTasks` 个 worker，超出排队；心跳上报 `busyTasks/capacity`
- 优雅退出：SIGTERM/SIGINT → 停止接单 → 取消在途任务 → 向 registry 注销（路由立即摘除）；
  崩溃（kill -9）则由 registry 租约过期走 draining → offline

## 平台支持

单二进制、纯 stdlib，同一份代码跨平台编译：

| 平台 | 支持 | 进程树终止 | 沙箱 `sandbox:true` | 备注 |
|---|---|---|---|---|
| Linux | ✅ | 进程组 SIGKILL + `Pdeathsig` | ✅ mount/pid/ipc/uts 命名空间 | 生产推荐；runner 崩溃时子进程随父退出 |
| macOS | ✅ | 进程组 SIGKILL | ❌ 配置即报错退出 | 无 `Pdeathsig`，runner 崩溃可能遗留 CLI 子进程 |
| Windows | ✅ | Job Object（`KILL_ON_JOB_CLOSE`） | ❌ 配置即报错退出 | 见下方 Windows 注意事项 |

交叉编译（无 cgo，任意宿主可产出）：

```bash
GOOS=windows GOARCH=amd64 go build -o runner.exe ./...
GOOS=darwin  GOARCH=arm64 go build -o runner-darwin ./...
GOOS=linux   GOARCH=arm64 go build -o runner-linux  ./...
```

**分发产物（管理台「接入引导」下载用）**：

```bash
./scripts/build-dist.sh        # 产出 6 个平台二进制 + manifest.json + Windows 服务安装脚本到 dist/
```

把 `dist/` 下全部文件放到 nginx html 根目录的 `downloads/runner/`，管理台
`/admin/fleet/runners` 的接入引导会读取 `downloads/runner/manifest.json`
展示版本、校验和与对应平台的下载链接（清单缺失时按约定文件名降级）。

**Windows 服务（NSSM，推荐）**

`scripts/install-windows-service.ps1` 会把 runner 注册成开机自启的 Windows 服务，
支持崩溃自动重启、日志滚动与 Ctrl+C 优雅停止（等待 20s）：

```powershell
# 管理员 PowerShell，进入 runner 目录（含 exe、runner.json、nssm.exe）
.\install-windows-service.ps1 -ConfigPath .\runner.json -DataDir C:\fleet
```

若脚本被 Windows 标记为“来自网络”而拒绝执行，先 `Unblock-File .\install-windows-service.ps1`，
或用 `powershell -ExecutionPolicy Bypass -File .\install-windows-service.ps1`。

脚本默认查找同目录的 `agentgateway-runner-windows-*.exe`、`runner.json` 和
`nssm.exe`，并提示输入服务账户密码。**必须用实际用户账户运行**（默认当前用户）：
LocalSystem 的 `%USERPROFILE%` 是 `systemprofile`，Claude Code/Codex 的登录态找不到。
服务已存在时脚本会“停止 → 重配 → 启动”，可用于升级；卸载用 `-Uninstall`。

排障：

- 启动报 **1069（登录失败）**：`secpol.msc` → 本地策略 → 用户权限分配 → “作为服务登录”，加入该账户。
- Claude/Codex 找不到登录态：确认服务账户能看到 `C:\Users\<用户>\.claude`；必要时显式注入
  `nssm set fleet-runner AppEnvironmentExtra USERPROFILE=C:\Users\<用户> HOME=C:\Users\<用户>`。
- 停止后服务又被拉起：检查 `AppExit` 策略；升级时用 `nssm stop` 而不是杀进程。

日常控制（等价于 systemctl）：

```powershell
nssm status  fleet-runner
nssm stop    fleet-runner
nssm start   fleet-runner
nssm restart fleet-runner
```

升级流程：`nssm stop fleet-runner` → 替换同路径 exe → `nssm start fleet-runner`；
`runner.token`、`desired.json`、`outbox.jsonl` 保留，无需重新 enroll。

**Windows 注意事项**

- npm 全局安装的 CLI 是 `claude.cmd`/`codex.cmd` 垫片，`CreateProcess` 不能直接
  执行；runner 自动经 `%COMSPEC% /c` 转一层。`binary` 填 `.cmd`/`.bat`/`.exe` 均可。
- 进程树终止靠 Job Object：`Start` 后把子进程加入开启了 `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`
  的 job。被宿主（如 CI/服务管理器）嵌套在 job 里时 `AssignProcessToJobObject`
  可能失败，此时退化为只杀直接子进程（不影响正常任务，只是遗留孙进程）。
- 退出信号只监听 `Ctrl+C`（Windows 不投递 SIGTERM）；停止服务请用
  `Ctrl+C` 或 `taskkill`，不要依赖 SIGTERM。
- 任务目录/工作区路径用 Windows 形式（如 `C:\\fleet\\work`）；`workspaceRoots`
  校验按本地路径比较，注意盘符大小写。
- CLI 的登录态按各自体系预先配好（Claude Code 的 `~/.claude` 在 Windows 是
  `%USERPROFILE%\\.claude`）；`envStripPrefixes` 默认剥离 `ANTHROPIC_`，避免
  runner 启动环境劫持 CLI 的模型地址。

## 部署要点

- systemd/docker 均可；容器内务必设 `advertiseEndpoint` 为网关可达地址
- runner 监听端口仅内网可达；CLI 的登录态/鉴权（claude、codex、dsh 各自体系）
  在宿主或镜像里预先配好
- A2A server 当前反射任意浏览器 Origin 的 CORS（演练场页面直连派发所需）；
  runner 本身无鉴权，若将来加鉴权需同步收紧为 Origin 白名单
- 任务 prompt 原样传给 CLI——编排系统侧按不可信输入治理
- 可选沙箱：`"sandbox": true` 让 adapter 进入新的 mount/pid/ipc/uts 命名空间
  （网络不隔离，CLI 仍需访问模型 API）；需要 `CAP_SYS_ADMIN`/root，默认关闭
- 可选 mTLS：`control.tlsCert / tlsKey / tlsCa` 对应 agentfleet `[server].tls_*`