# 节点 DNS

节点 DNS 是这台节点上的 sing-box 用来解析两类名字的配置：

- 全局路由规则在本机组合的代理链首跳主机名（只解析出站的 `server`，不把用户目标解析成 IP）
- 路由最终落到本机 `direct` 时的用户目标

组合出的链把域名原样交给上游，用户目标由链的出口节点用它自己的 DNS 解析。

DNS 存在这条 Agent 上，没有全局层，也没有单独的设备表。Panel 里一台已注册的 Agent 就是 `nodes` 里的一行，对应一个 sing-box 进程。同一台物理机如果跑了两个 Agent，会是两行，各自一份 DNS，不会互相覆盖。因此配置放在 `nodes.dns_json`，只作用于这一台。

编辑入口在节点列表：点节点名或「详情」，在打开的 Agent 详情里选「DNS」页签。这一页和「连接 / NAT」分开。服务器是一份可增删、上下移动的列表。每行只有两个字段：名称和 URL。「恢复默认」把列表换回下面四台 DoH，不改地址策略、嗅探和 ECS。保存只提交 DNS，不会立刻下发，下一次下发或节点拉取配置时生效。保存时按行校验，错误写成「第 N 行「名称」：…」。

## URL

Panel 在生成节点配置时把 URL 拆成 sing-box 1.12 的 typed server：`type`、`server`、`server_port`，HTTPS / HTTP/3 还有 `path`，TLS 类还有 `tls.enabled` 和 `tls.server_name`。`server_name` 默认就是 URL 里的主机，证书按这个名字校验；行上单独保存了 `server_name` 时改用它，用于证书不含该 IP 的 DoH/DoT。IP 主机不会作为 SNI 发出，但会用来核对证书里的 IP。

| URL | 生成结果 |
|-----|----------|
| `udp://IP[:端口]`，或只写 IP | UDP，默认端口 53。地址必须是 IP |
| `tcp://IP[:端口]` | TCP，默认端口 53。地址必须是 IP |
| `tls://主机[:端口]` | TLS，默认端口 853 |
| `https://主机[:端口]/路径` | HTTPS，默认端口 443，路径默认 `/dns-query` |
| `quic://主机[:端口]` | QUIC，默认端口 853 |
| `h3://主机[:端口]/路径` | HTTP/3，默认端口 443，路径默认 `/dns-query` |

没有协议的主机名会被拒绝。URL 不能带用户名、查询参数或片段。默认端口在保存时会从 URL 里去掉。名称 1 到 32 个字母、数字、`_` 或 `-`，不能以 `_` 或 `-` 开头，不能重复，也不能叫 `dns-system`。最多 32 行。

## 列表怎么用

上报的 sing-box 低于 1.14 时，列表顺序的含义只有一条：第一行是 `dns.final`。节点上的查询都走它。其余行会写进 `dns.servers`，但没有规则指向它们。sing-box 1.12 没有故障转移，也没有健康检查。

1.14 及更新的核心会按顺序尝试。每一行先 `evaluate`，超时 2 秒。传输失败、超时、SERVFAIL，或 NOERROR 但没有任何地址，都改试下一行。NXDOMAIN 视为确定结果，不再往下试。最后一行是 `dns.final`，前面都失败时原样返回它的结果。用来引导主机名的 `dns-system` 不参加这串查询。

链出站的 `domain_resolver` 仍指向第一行。1.14 在填了 `server` 时会跳过 DNS 规则，而且有多台 DNS 时又必须填写，否则启动失败。所以下一跳主机名只用第一行，用户目标的 `resolve` 才走上面的故障转移。

界面上没有逐行启用开关。没有在 Agent 里做健康探测再改写 final。

默认顺序是 AliDNS、DNSPod、Cloudflare、Google。因此新建节点的 final 是 AliDNS（`doh-ali`）。这和以前按域名拆开用的规则不同：不再有 `.cn`、`geosite-cn` 或「AAAA 走 Google」。

| 顺序 | 名称 | URL |
|------|------|-----|
| 1，默认 final | `doh-ali` | `https://223.5.5.5/dns-query` |
| 2 | `doh-dnspod` | `https://1.12.12.12/dns-query` |
| 3 | `doh-cf` | `https://1.1.1.1/dns-query` |
| 4 | `doh-google` | `https://8.8.8.8/dns-query` |

这四个地址的证书 SAN 都包含该 IP，所以 `tls.server_name` 用 IP 本身即可，拨号不需要先解析 DoH 域名，也可以和出口网卡的 `bind_interface` 一起用。

## 主机名怎么解析

URL 的主机是 IP 时，这台 DNS 服务器直接拨号，不设 `domain_resolver`。

URL 的主机是域名时，生成配置会给它加上 `domain_resolver`，策略 `ipv4_only`：

- 列表里有 IP 行时，指向**第一台 IP 行**的名称。后面的主机名都用这一台，不要求它是 final。
- 列表里一台 IP 都没有时，在 `dns.servers` 末尾追加一台 `type: local`、标签 `dns-system` 的系统解析器，主机名的 `domain_resolver` 指向它。这是宿主机自己的解析器，只在这种情况下出现。final 仍是用户的第一行，不是 `dns-system`。

出口网卡非空时，用户的每一行和这台系统解析器都带同一个 `bind_interface`。DNS 服务器自己拨号，不 detour 到 `direct`（那样会成环）。

## 旧数据

读 `dns_json` 时，旧行 `{tag,type,server,server_port,path,server_name,enabled}` 会转成 `{name,url}`。名称用原来的 `name` 或 `tag`。URL 由类型、地址、端口、路径拼出来；旧行的 `server_name` 与 URL 主机不同时保留为行上的 `server_name`，生成配置时继续作为 SNI。`enabled: false` 的旧行丢弃，不再下发。服务器列表为空时只补回上面四台默认服务器，策略、嗅探、缓存等其他设置保持不变；只有完全空的配置才整体恢复默认值。下一次保存会把新的 `{name,url,server_name}` 写回数据库。

缓存默认：`independent_cache`，容量 2048，`reverse_mapping` 开启，不禁用过期。地址策略默认 `prefer_ipv4`，用在路由规则的 `resolve` 动作上。ECS `client_subnet` 默认空；填了 IP 会存成 `/32` 或 `/128`，并写到 `dns.client_subnet`。

## 路由

sing-box 不低于 1.12 时，节点配置还会：

1. 入站嗅探内层 TLS / HTTP / QUIC（默认开，超时 300ms）。`sniff_override_destination` 默认开，把 IP 目标改成嗅探到的域名，域名路由规则才能命中。路由规则最前面还有一条 `action: sniff`。
2. 域名、后缀、关键字规则。
3. 路由规则里有 `ip_cidr` 条目时，在这些规则前插入 `action: resolve`，不指定 server。1.12 因此只查 `dns.final`；1.14 会走上面的故障转移规则。策略用节点上的地址策略。
4. `direct` 出站不设 `domain_resolver`。用户目标由上一条 `resolve` 解析，不在 `direct` 上另做一次查找。
5. 组合链的首跳出站设置 `domain_resolver`，server 为第一行 DNS，策略 `ipv4_only`。只解析首跳主机名，不把 DNS detour 进这条链；后续各跳经 `detour` 拨出，主机名交给上游。1.14 上这个查找不走故障转移规则。

出口网卡非空时，`direct`、链出站和每一台下发的 DNS 服务器都带同一个 `bind_interface`。节点 DNS 不再附带 `geosite-cn` rule-set。

## 平台

- Android 节点（`client_type=android`）不下发 `bind_interface`。Agent 在 Android 上还会从 `dns.servers` 里剥掉这个字段，避免推下来的旧配置拨号失败。空的 `client_type` 仍按 Linux 处理，可以绑定网卡。
- OpenWrt 节点不改 dnsmasq，不监听 53，不劫持局域网 DNS。DoH 由 sing-box 自己拨出。

## 版本

版本门槛只比较主、次、修订号，忽略预发布和 git describe 后缀：`1.13.0-beta.1`、`1.13.0-3-gabc` 都按 1.13 处理。

Panel 只在上报的 `singbox_version` 能解析且不低于 1.12.0 时写入新的 `dns` 块、嗅探和 `domain_resolver`。版本为空或更低时，下发的 JSON 与原来一样，旧 Agent 不受影响。

1.13 起不再写入入站上的 `sniff` / `sniff_override_destination` / `sniff_timeout` / `domain_strategy`。1.14 解析时直接拒绝这些字段。1.14 Agent 会在启动前把它们从入站上删掉，所以一份 1.12 配置仍能启动。路由规则里的 `action: sniff` 仍然下发，域名规则匹配嗅探到的名字。`sniff_override_destination` 没有替代字段，删掉之后拨号目标保持原来的地址。

故障转移规则只在不低于 1.14.0 时下发。1.12 节点仍只查询第一行。1.14 不再下发已废弃的 `independent_cache`。旧的 DNS 服务器地址写法（`address: "https://..."` 这种 legacy 格式）和 DNS 规则里的 `outbound` 项在 1.14 已删除；节点配置本来就不用它们。

这台 1.14 Agent 在收到的配置没有 `dns`（或 `servers` 为空）时，会注入同一组 DoH 默认值和故障转移规则，`dns.final` 是最后一行，并给链出站补上指向第一行的 `domain_resolver`。出口网卡会从 `direct` 出站抄到 DNS 服务器上。配置里已经有 DNS 时，Agent 原样保留，不会自行补规则。1.12 Agent 没有这段逻辑。
