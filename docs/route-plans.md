# 路由规则

路由规则是一组有序的分流规则，按「匹配类型 + 动作」决定流量走代理、直连还是拦截。路由规则有两种作用范围：**全局**路由规则下发到节点 sing-box 的 `route.rules`，**订阅级**路由规则注入订阅渲染输出（Clash / sing-box），由客户端执行。

Web 端在「路由规则」页面维护。订阅级路由规则只有一个关联：选择的「生效订阅」（`subscription_id`）。路由规则属于哪个订阅，就在哪个订阅的输出里生效，不需要再去订阅里另行绑定。一个订阅可以拥有多个订阅级路由规则，按路由规则排序依次拼接，与多个全局路由规则在节点上的处理方式一致。订阅编辑对话框只展示它名下的路由规则，并链接到路由规则页。

## 作用范围

| 范围 | 生效位置 | 影响面 |
|------|----------|--------|
| `global` | 节点 sing-box 配置 | 该节点所有入站收到的流量 |
| `subscription` | 订阅渲染输出 | 生效订阅（`subscription_id`）的客户端配置 |

- 新增 / 修改 / 删除一个**已启用的全局路由规则**后，Panel 自动对所有节点触发一次重新下发（任务列表可见，失败不影响路由规则本身的保存）。
- 订阅级路由规则只影响渲染结果，不触发节点下发；客户端刷新订阅后生效。
- 作用范围（scope）创建后不可修改；订阅级路由规则可以改到另一个订阅（`PUT` 时提供 `subscription_id`），但不能清空。删除订阅会级联删除其名下订阅级路由规则。每组路由规则和其中的每一条都可以单独停用，停用后不进入任何输出。

## 规则

同一组路由规则内的各条规则按顺序排列，逐条匹配、命中即止。

匹配类型（`match_type`）：

| 类型 | 含义 | 示例 `match_value` |
|------|------|--------------------|
| `domain` | 完整域名 | `www.example.com` |
| `domain_suffix` | 域名后缀 | `example.com` |
| `domain_keyword` | 域名关键字 | `google` |
| `ip_cidr` | IP 段（须为合法 CIDR） | `203.0.113.0/24` |
| `process_name` | 客户端进程名（仅订阅输出生效，见下） | `telegram.exe` |

动作（`action`）：

| 动作 | 含义 | 说明 |
|------|------|------|
| `proxy` | 走代理 | 全局路由规则：必须提供 `target_chain_id`，引用一条**已启用**的代理链。订阅级路由规则：不需要代理链，提交的 `target_chain_id` 会被丢弃 |
| `direct` | 直连 | |
| `block` | 拦截 | |

## 节点侧行为（全局路由规则）

- `proxy` 动作把匹配流量送进目标代理链。节点在本机用 `detour` 把链组合成一串出站：不在链上的节点从第 1 跳开始组合，链上第 k 跳从第 k+1 跳开始，链出口映射为 `direct`。目标链未启用时跳过该规则并记录 debug 日志。
- 被已启用全局路由规则引用的代理链，启用、停用或修改后会自动触发一次全量节点下发。
- 组合出的链把目标域名原样交给上游，不在本机解析。只有出站为 `direct` 时才用本节点 DNS 解析用户目标。节点 DNS 的配置、DoH 上游和版本门槛见 [node-dns.md](node-dns.md)。
- `process_name` 规则在节点侧无意义（节点看到的是入站流量，不是本机进程），下发时直接跳过。
- 代理链定义「怎么走」，路由规则定义「哪些流量走」。代理链本身见 [proxy-chains.md](proxy-chains.md)。

## 订阅侧行为（订阅级路由规则）

- 规则注入到渲染输出的默认 CN 分流规则**之前**，保证优先于内置分流命中。
- `proxy` 动作在客户端落到「节点选择」策略组（Clash 选择组 / sing-box `proxy` selector），最终出口仍由客户端用户选择，因此订阅级规则不选代理链。订阅包含的代理链以 `dialer-proxy` / `detour` 组合后出现在「链式代理」组里，可在其中选用。
- `process_name` 仅在订阅输出中生效，匹配客户端本机进程（Clash 的 `PROCESS-NAME`、sing-box 的 `process_name`）。

## API

```
GET    /api/v1/route-plans
POST   /api/v1/route-plans
GET    /api/v1/route-plans/{id}
PUT    /api/v1/route-plans/{id}
DELETE /api/v1/route-plans/{id}
```

创建全局路由规则示例：

```bash
curl -X POST "${PANEL}/api/v1/route-plans" \
  -H "Cookie: ..." -H 'Content-Type: application/json' \
  -d '{
    "name": "流媒体走 IPLC 链",
    "scope": "global",
    "rules": [
      {"match_type": "domain_suffix", "match_value": "example.com", "action": "proxy", "target_chain_id": "<chain-id>"},
      {"match_type": "ip_cidr", "match_value": "203.0.113.0/24", "action": "block"}
    ]
  }'
```

创建订阅级路由规则时改为 `"scope": "subscription"` 并提供 `"subscription_id"`，保存后即注入该订阅的渲染输出（仅 Clash / sing-box 格式，v2ray 链接格式不注入）。`process_name` 规则只在订阅级路由规则中有实际效果。

订阅接口不再接受 `route_plan_id`：传入非空值会返回 400 并提示改在路由规则中选择订阅，订阅对象也不再返回该字段。

## 从双重绑定迁移

早期版本的订阅级路由规则要关联两次：路由规则的所属订阅，以及订阅上的 `route_plan_id`，只有后者决定是否生效。升级后 Panel 启动时执行一次迁移（记录在 `store_migrations` 表中，只运行一次），保持每个订阅原来的实际输出：

- 被自己所属订阅绑定的路由规则保持不变。
- 只被其他订阅绑定的路由规则，归属改为第一个绑定它的订阅；其余绑定者各得到一份副本，名称为「原名 · 订阅名」。
- 没有被任何订阅绑定的路由规则原本不生效，迁移后改为停用，需要时手动启用。
- 订阅级规则上残留的 `target_chain_id` 全部清空（它从未参与渲染），相应代理链不再被这些规则占用。
- 所有订阅的 `route_plan_id` 清空。
