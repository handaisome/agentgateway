# 前后端分离部署（frontend / backend split）

默认形态下，agentgateway 的 Web UI 在**编译期**内嵌进 Rust 二进制，由数据面进程的 admin
端口（默认 `localhost:15000`）连同管理 API 一起对外服务。本示例演示如何把两者**分开部署**：

- **后端**：只跑网关数据面 + 管理 API，不内嵌 UI（`AGENTGATEWAY_NO_UI=1` 构建）
- **前端**：`ui/dist` 静态产物独立托管（nginx / 任意静态服务器），通过绝对地址或反向
  代理访问后端 API

```
 拓扑 A（推荐，同域反代，无 CORS/cookie 问题）
 ┌────────────┐   /ui/* 静态文件    ┌──────────────────────────┐
 │  浏览器     │ ◄────────────────── │ nginx (前端主机 :8081)   │
 │            │   /api/* 反向代理    │  ├─ alias → ui/dist      │
 └────────────┘ ─────────────────► │  └─ proxy_pass ───────────│──► agentgateway :15000
                                    └──────────────────────────┘    (AGENTGATEWAY_NO_UI=1)

 拓扑 B（跨域直连）
 浏览器 ─► nginx 静态托管 ui/dist (:8081)
        └─ fetch http://后端:15000/api/*（需 ADMIN_CORS_ORIGINS 放行前端源）
```

## 1. 构建后端（不含内嵌 UI）

在仓库根目录：

```bash
AGENTGATEWAY_NO_UI=1 cargo build --release -p agentgateway-app
# 产物: target/release/agentgateway
```

- `AGENTGATEWAY_NO_UI=1` 让 `build.rs` 即使看到 `ui/dist` 也不内嵌（不设置且 `ui/dist`
  存在时会内嵌；显式 `ui` feature 仍强制内嵌）。
- 管理 API 与 UI 的 `/api/*` 路由**不受影响**，照常由该进程提供。

## 2. 构建前端

```bash
cd ui
pnpm install
# 拓扑 A（nginx 同域反代，推荐）：不需要 VITE_AGENTGATEWAY_API，路由挂在 /ui 下
VITE_ROUTER_BASE_PATH=/ui pnpm build
# 拓扑 B（跨域直连后端）：
# VITE_AGENTGATEWAY_API=http://<后端主机>:15000 pnpm build
```

产物为 `ui/dist/`，把整个目录拷到前端主机的静态目录（如 `/opt/agentgateway/ui/dist/`）。

## 3. 后端配置

`/opt/agentgateway/config.yaml`（standalone）：

```yaml
config:
  # 拓扑 A：nginx 与后端同机时用 127.0.0.1 即可
  # 拓扑 B：需要让前端可达，如 0.0.0.0:15000（用防火墙限制来源）
  adminAddr: 127.0.0.1:15000

  # 数据库等其余配置见 standalone 部署文档
```

启动：

```bash
./agentgateway -f /opt/agentgateway/config.yaml
```

### CORS（仅拓扑 B 需要）

后端 admin API 的 CORS 允许源默认只含本机开发端口。跨域直连时，用环境变量追加前端源
（逗号分隔；`*` 表示任意源，但与 `credentials: include` 的会话 cookie 不兼容，慎用）：

```bash
ADMIN_CORS_ORIGINS=http://<前端主机>:8081 ./agentgateway -f /opt/agentgateway/config.yaml
```

非法条目会被忽略并打 warn 日志；额外源是**追加**到默认白名单，不是替换。

## 4. nginx（拓扑 A）

见同目录 `nginx-ui.conf`。要点：

- `/ui/` alias 到 `ui/dist`，SPA 回退 `try_files ... /ui/index.html`
- `/api/` 原样反代到后端（不要剥前缀，后端路由本身以 `/api/` 开头）
- SSE/流式接口（Playground 等）需要 `proxy_buffering off` 与 HTTP/1.1

## 5. 验证

```bash
# 后端只出 API、不出 UI
curl -s http://127.0.0.1:15000/api/runtime | head -c 200
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:15000/ui/   # 期望 404

# 前端 + 反代
curl -s -o /dev/null -w '%{http_code}\n' http://<前端主机>:8081/ui/    # 期望 200
curl -s http://<前端主机>:8081/api/runtime | head -c 200                # 期望 JSON
```

## 注意事项

- **会话 cookie**：拓扑 B 跨站部署时，OIDC 登录态 cookie 受 SameSite 限制可能带不过去；
  无认证（basicAuth 之外的裸端口）或拓扑 A 无此问题。生产建议拓扑 A。
- **UI 无认证风险**：admin API 与 UI 一样，暴露前务必配认证（`ui.policies.oidc/basicAuth`）
  并用防火墙/安全组限制来源。
- 前端版本与后端版本应保持一致（同一 release 分支构建），API 无兼容性承诺。