# LadderAirport 概念说明

LadderAirport 是自建代理机群的控制面（Panel）。Panel 管理若干节点，把入站配置下发给节点上的 sing-box，再把这些节点组合成订阅分发给客户端。

## 对象及其关系

| 对象 | 说明 |
|------|------|
| 节点（node） | 运行 `ladder-agent` 的一台机器，Agent 在进程内运行 sing-box（可选内嵌 FRPS）。客户端类型有 linux、openwrt、android |
| 入站（inbound） | 协议模板：VLESS（含 Reality）、VMess、Trojan、Hysteria2、TUIC、AnyTLS、Shadowsocks、HTTP、SOCKS5 等。入站要**关联到节点**才会在该节点上运行；同一个入站可以关联多台机器 |
| 订阅（subscription） | 给客户端的配置输出，格式有 Clash、sing-box、V2Ray 分享链接。订阅勾选「协议 + 机器」组合、代理链和外部源 |
| 外部源（external source） | 第三方机场订阅，定期抓取后合并进订阅 |
| 代理链（proxy chain） | 2–8 个节点入站按顺序串联，在客户端配置里组合（第 N 跳 detour 到第 N−1 跳），不在服务端中转 |
| 路由规则（route rule） | 有序的分流规则（匹配类型 + 动作）。`global` 全局路由规则下发到所有节点的 sing-box；`subscription` 订阅级路由规则只注入其「生效订阅」的输出，由客户端执行 |
| 用户（proxy user） | 每个用户有独立凭据；订阅绑定用户后，订阅内容改用该用户的凭据。用户能访问哪些机器上的哪些入站，由其有效订阅决定 |
| 协议证书 | 通过 ACME 为入站签发的 TLS 证书，依赖托管域名 |
| 托管域名 | Panel 通过 DNS 服务商 API 把域名解析到节点 |
| 管理面 PKI | Panel 与 push 节点之间 mTLS 用的证书体系 |

## 控制方式

- **push**：Panel 通过 mTLS gRPC 主动连到节点。日志、探测等即时操作都可用。
- **uplink**：节点主动通过 HTTP/WebSocket 连 Panel，适合 NAT 后的机器。WebSocket 在线时即时操作可用；断开时只能看到最近一次上报，日志不可用。

## 订阅合并顺序

过滤占位地址 → 去重 → 节点改名 → 追加代理链。本地节点之间不去重；外部节点只在完整客户端配置与已有节点相同时才删掉。

## 节点状态

- `online` / `running`：在线。
- `unreachable`：Panel 连不上节点（push），或节点长时间没有上报（uplink）。`last_error` 一般能说明原因。
- `unauthorized`：节点拒绝了 Panel 的凭据，常见于证书或令牌不匹配。

## 日志

节点日志有两个来源：`agent`（Agent 自身，例如下发、上报、证书）和 `proxy`（sing-box，例如入站连接、握手失败、DNS）。sing-box 行格式为 `[连接号 耗时] inbound/类型[入站名]: 内容`。常见问题：

- `REALITY: processed invalid connection`：有人在用错误的参数探测 Reality 入站，多数是扫描流量，少量出现无需处理。
- `TLS handshake: ... bad certificate`：客户端不信任服务端证书，检查证书和 SNI。
- `dns: exchange failed`：节点 DNS 解析失败，检查节点 DNS 设置。

## 排障建议

1. `fleet_overview` 看整体问题。
2. `get_node` 看节点状态、版本与 `last_error`。
3. `node_logs`（`level=warn`）看最近的警告和错误；需要跨节点时用 `search_fleet_logs`。
4. `preview_node_config` 核对实际生成的入站、路由与 DNS。
5. 客户端连不上时，再用 `preview_subscription` 确认订阅里有没有这个节点、地址和端口是否正确。
