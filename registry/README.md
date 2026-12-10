# registry — A2A fleet 控制面

agent 注册中心 + agentgateway 路由渲染器。纯 Go stdlib，单二进制，无外部依赖
（持久化为 JSON 快照文件；多实例 HA 属 Phase 2+）。

## 职责

1. **租约管理**：runner 注册 + 心跳续约；TTL 过期 → `draining`（路由保留，
   发现摘除，让在途调用跑完）→ 宽限期过 → `offline`（删路由）。
2. **路由渲染与推送**：为每个 online/draining agent 渲染一条 agentgateway
   `traffic.route` 资源，经网关 admin API（config-resource REST）推送。
   Hybrid+Postgres 模式推一台即可（LISTEN/NOTIFY 扇出全部网关实例）；
   File 模式需列出每台网关。未配置推送目标时自动 **dry-run**（只记日志）。
3. **发现 API**：供任务编排系统按 site/capability/status 查询，响应携带
   路由前缀与站点网关入口 URL。

## API

| 方法 | 路径 | 说明 |
|---|---|---|
| POST | `/v1/agents` | 注册/重注册（需 bearer，若设了 `REGISTRY_TOKEN`） |
| PUT | `/v1/agents/{id}/heartbeat` | 心跳续约 + 上报 busyTasks/capacity |
| DELETE | `/v1/agents/{id}` | 优雅下线（立即摘路由） |
| GET | `/v1/agents?site=&capability=&status=` | 发现（status 默认 online，`all` 不过滤） |
| GET | `/v1/agents/{id}` | 单个查询 |
| GET | `/v1/healthz` | 健康检查 |

```bash
curl -s -X POST http://127.0.0.1:8700/v1/agents -H 'Authorization: Bearer <token>' \
  -H 'Content-Type: application/json' \
  -d '{"id":"runner-office-01","site":"site-a","endpoint":"192.168.10.21:9100","capabilities":["claude-code","codex"],"capacity":2}'
```

`id` 约束：`^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$`（直接用作路由资源名的一部分）。

## 渲染的路由形状（每 agent 一条）

```json
{
  "name": "a2a-<agent-id>",
  "matches": [{ "path": { "pathPrefix": "/a2a/agents/<agent-id>/" } }],
  "policies": { "a2a": {} },
  "backends": [{ "host": "<endpoint>",
    "policies": { "health": { "eviction": { "consecutiveFailures": 3, "duration": "30s" } } } }]
}
```

健康逐出是数据面兜底（请求级 5xx/连接失败自动摘除）；租约是控制面主判据。

## 配置（环境变量，样例见 ../examples/a2a-fleet/registry.env）

`REGISTRY_ADDR` `REGISTRY_TOKEN` `REGISTRY_STATE_FILE` `REGISTRY_LEASE_TTL`
`REGISTRY_GRACE_PERIOD` `REGISTRY_SWEEP_INTERVAL` `REGISTRY_RECONCILE_INTERVAL`
`GATEWAY_ADMIN_URLS` `GATEWAY_PUSH_TOKEN` `GATEWAY_ENTRY_URLS` `REGISTRY_ROUTE_PREFIX`

## 运行

```bash
go build -o registry . && ./registry        # 或 go run .
```

状态快照 `REGISTRY_STATE_FILE`（原子写，重启恢复）；默认 `registry-state.json`。