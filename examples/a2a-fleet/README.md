# A2A Agent Fleet — 同局域网多站点 Agent 网关调度

基于 agentgateway 的 A2A 路由/治理能力 + 两个自研控制面组件，把分布在多个站点的
CLI 编码 agent（Claude Code、Codex、deepseek-herness-agent/dsh 等）注册成统一的
A2A agent 池，供任务编排系统按站点/能力发现并经网关派发任务。

```
 任务编排系统（PM 系统）
        │ ①发现: GET /v1/agents?capability=&site=
        │ ②派发: POST {a2aUrl} (A2A JSON-RPC message/send)
        ▼                                     ▲注册/心跳(租约)
 agentgateway（每站点一套，Hybrid 模式）      │
        │        ▲ traffic.route 路由        │
        │        │（registry 经 admin API    │
        │        │  推送，NOTIFY 扇出全网）   │
        ▼        │                           │
 各站点 runner ──┴───────────────────────────┘
   （包装本机 CLI agent 为 A2A server，
     任务在独立工作目录中执行）
```

## 组件

| 目录 | 角色 |
|---|---|
| `../../registry/` | 控制面：agent 注册/心跳租约/发现 API/路由渲染与推送（Go，stdlib） |
| `../../runner/` | 站点数据面守护进程：A2A server + CLI agent 适配执行（Go，stdlib） |
| `gateway-baseline.yaml` | 网关基线配置模板（人管：端口/存储/数据库） |
| `registry.env` | registry 环境变量模板 |
| `configs/runner-*.json` | runner 配置样例（smoke 用 mock / 生产用真实 CLI） |
| `docker-compose.yaml` | Postgres + 网关的站点容器栈 |
| `smoke-test.sh` | Stage A 冒烟测试（无需网关/Postgres） |

## 所有权边界（重要）

- **基线文件（人/gitops）**：storage、database、gateways 端口、全局策略。
- **`traffic.route` 资源（机器）**：`a2a-*` 命名的路由全部归 registry 独占渲染与
  删除；人工不要在 UI/文件里编辑 `a2a-` 前缀的路由，会被下一轮 reconcile 覆盖。

## 冒烟测试（Stage A）

```bash
./smoke-test.sh   # 需要 go/python3/curl，约 40s，19 项断言
```

覆盖：注册与租约、能力/站点发现、A2A 派发（message/send → tasks/get → completed）、
kill -9 崩溃路径（租约过期 → draining → offline → 摘路由）、SIGTERM 优雅路径（立即注销）。
registry 未配置 `GATEWAY_ADMIN_URLS` 时自动进入 dry-run（只记日志不推送）。

## 生产部署（Stage B）

1. **Postgres**（全局一份，如 253）：`docker compose up -d postgres`，建库 `agentgateway`。
2. **各站点网关**：改 `gateway-baseline.yaml` 的 `config.database.url` 指向共享
   Postgres（同机 compose 时用 `postgres://agw:agw@postgres:5432/agentgateway`），
   `ADMIN_ADDR` 绑内网（仅 registry 可达），起网关。
3. **registry**（中心，如 253）：`set -a; . registry.env; set +a && cd registry && go run .`。
   Hybrid 模式下只需推送一台网关的 admin API，LISTEN/NOTIFY 自动扇出到全部实例。
4. **各站点 runner**：按 `configs/runner-prod-sample.json` 改 id/site/endpoint/registry
   地址与 token；确认 CLI 已安装且登录态可用（`claude`、`codex`、dsh 各自的鉴权）。
5. **验证**（经网关全链路）：

```bash
# agent card（网关会把 url 改写回网关地址，客户端拿不到 runner 真实地址）
curl -s http://<网关>:15001/a2a/agents/runner-office-01/.well-known/agent-card.json | jq

# 派发任务（skill 指定适配器）
curl -s -X POST http://<网关>:15001/a2a/agents/runner-office-01/ \
  -H 'Content-Type: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"message/send","params":{"message":{"role":"user","kind":"message","messageId":"m1","parts":[{"kind":"text","text":"<任务描述>"}]},"metadata":{"skill":"claude-code"}}}'

# 轮询结果
curl -s -X POST http://<网关>:15001/a2a/agents/runner-office-01/ \
  -H 'Content-Type: application/json' \
  -d '{"jsonrpc":"2.0","id":2,"method":"tasks/get","params":{"id":"<task-id>"}}'
```

## 编排系统集成要点

- 发现：`GET /v1/agents?capability=<skill>&site=<site>`，响应含 `a2aUrl`
  （= 站点网关入口 + 路由前缀）与 `busyTasks/capacity`（选空闲 runner）。
- 派发：对 `a2aUrl` 发 `message/send`（`metadata.skill` 选适配器），异步任务，
  `tasks/get` 轮询到 `completed/failed/canceled`；产物在 `artifacts[0].parts[0].text`。
- 进度回写（Phase 2 规划）：runner 作为 PM 系统 MCP client，接单后
  `mgmt_add_progress`、交付时 `mgmt_add_deliverable`。

## 安全注意

- runner 监听地址、网关数据面/admin 面、Postgres、registry API 都只绑内网；
  admin 面（15000）绝不暴露公网。
- `REGISTRY_TOKEN` / `GATEWAY_PUSH_TOKEN` 换成强随机值；runner 与 registry 间
  后续可升级 mTLS。
- 任务 prompt 会原样传给 CLI agent——编排系统侧按不可信输入治理（提示词注入防护）。