# runner — 站点侧 A2A agent 守护进程

把本机安装的 CLI 编码 agent（Claude Code、Codex、deepseek-herness-agent/dsh、
任意命令模板 agent）包装成标准 A2A server，向中心 registry 维持心跳租约，
按派发任务在独立工作目录中执行。纯 Go stdlib，单二进制。

调用方（任务编排系统）**只经 agentgateway 路由到达 runner**：网关的 a2a 过滤器
会把 agent card 的 url 改写回网关地址，runner 真实地址不暴露。

## 配置（JSON 文件，`-config runner.json`）

```json
{
  "id": "runner-office-01",          // 全局唯一，^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$
  "name": "Office runner 01",
  "site": "site-a",                  // 站点标签，发现 API 按此过滤
  "listenAddr": "192.168.10.21:9100",
  "advertiseEndpoint": "192.168.10.21:9100",  // 网关切到本 runner 用的 host:port（缺省同 listenAddr）
  "registry": { "url": "http://192.168.0.253:8700", "token": "<shared>", "intervalSeconds": 10 },
  "maxConcurrentTasks": 2,
  "taskWorkDir": "/srv/agw-fleet/work",
  "taskTimeoutSeconds": 3600,
  "adapters": [ "... 见下 ..." ]
}
```

环境变量覆盖：`RUNNER_ID` `RUNNER_SITE` `RUNNER_ENDPOINT` `REGISTRY_URL` `REGISTRY_TOKEN`。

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

## A2A 接口

- `GET <任意路径>/.well-known/agent-card.json`（兼容旧版 `agent.json`）→ agent card
- `POST <任意路径>` → JSON-RPC：
  - `message/send`：异步建任务，`params.metadata.skill` 选适配器（缺省第一个），
    立即返回 `submitted/working` 状态的任务对象
  - `tasks/get` / `tasks/cancel`：轮询与取消
  - `message/stream`：Phase 1 未实现（返回 UnsupportedOperation，用轮询）
- 任务终态：`completed`（产物在 `artifacts[0].parts[0].text`，截断 8000 字符）/
  `failed`（含错误与超时信息）/ `canceled`

## 执行模型

- 每任务独立目录 `<taskWorkDir>/<task-id>/`，全量输出 tee 到 `output.log`
- 进程独立进程组（Setpgid），取消/超时 SIGKILL 整棵进程树
- 并发 = `maxConcurrentTasks` 个 worker，超出排队；心跳上报 `busyTasks/capacity`
- 优雅退出：SIGTERM → 停止接单 → 取消在途任务 → 向 registry 注销（路由立即摘除）；
  崩溃（kill -9）则由 registry 租约过期走 draining → offline

## 部署要点

- systemd/docker 均可；容器内务必设 `advertiseEndpoint` 为网关可达地址
- runner 监听端口仅内网可达；CLI 的登录态/鉴权（claude、codex、dsh 各自体系）
  在宿主或镜像里预先配好
- A2A server 当前反射任意浏览器 Origin 的 CORS（演练场页面直连派发所需）；
  runner 本身无鉴权，若将来加鉴权需同步收紧为 Origin 白名单
- 任务 prompt 原样传给 CLI——编排系统侧按不可信输入治理