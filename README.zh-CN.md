# ArbitrageOS 独立只读实时观测台前端 (`cex-arbitrage-desk-web`)

**[English](./README.md)** | **简体中文**

**ArbitrageOS 五仓库商业级量化套利套件**中的 **独立只读实时行情、收益归因与审计观测台前端仓库**（默认监听 `:3001`，唯一对接物理只读后端 [`arb-desk-api (:8081)`](https://github.com/dhlyf666666/cex-arbitrage-desk-api)）。

本仓库在 Git 代码权限与运行时均与系统管理后台彻底分离：**不包含任何管理后台页面、密钥配置表单、策略修改或暂停/停机按钮**，可安全交付给财务审计、LP 股东、风控观察员或部署于交易大厅大屏。

---

## ArbitrageOS 五大物理独立 Git 仓库全景

| 独立仓库 | 服务职责 | 默认端口 | 部署安全分区 |
|----------|---------|---------|-------------|
| **[`cex-arbitrage-system`](https://github.com/dhlyf666666/cex-arbitrage-system)** | Rust 核心量化引擎与 **`arb-admin-api`** 管控调度后端 | `:8080` | 内网核心管控区 |
| **[`cex-arbitrage-worker`](https://github.com/dhlyf666666/cex-arbitrage-worker)** | 跨机房纯血无头高频执行节点 (**`arb-worker`**) | `:9091+` | 交易所就近机房 (东京/香港/新加坡) |
| **[`cex-arbitrage-desk-api`](https://github.com/dhlyf666666/cex-arbitrage-desk-api)** | 物理只读脱敏观测后端 (**`arb-desk-api`**，零策略/密钥代码) | `:8081` | 办公 / 审计隔离区 (DMZ) |
| **[`cex-arbitrage-admin-web`](https://github.com/dhlyf666666/cex-arbitrage-admin-web)** | **独立系统管理后台前端** | `:3000` | 内网核心管控区 |
| **[`cex-arbitrage-desk-web`](https://github.com/dhlyf666666/cex-arbitrage-desk-web)** *(本仓库)* | **独立只读实时观测台前端** | `:3001` | 办公 / 审计隔离区 (DMZ) |

---

## 核心特性与安全隔离保障

- **100% 纯只读零越权攻击面**：仅对接 `arb-desk-api (:8081)` 的 Bearer 登录会话（默认审计账号如 `auditor / auditor123`）与 `/ws?token=...` 实时流；自动化测试 `npm test` 强制校验代码中不存在任何后台路由或写操作函数。
- **4 大分类 · 10 个 Apple HIG 高对比度观测页面（支持中英双语与浅色/深色外观）**：
  1. **实时收益总览**：受保护总资产净值（含跨所在途）、扣费后累计落袋净利曲线、运行中策略看板。
  2. **实时套利机会中心**：按跨所现货搬砖、期现吃息、单所三角循环、插针脱钩狙击分类筛选实时信号。
  3. **实时盘口与资金费率对比**：Binance、OKX、Bybit、AstralX（OpenAPI V10）四所现货/永续盘口深度对比与 >25% 高年化资金费率高亮排行。
  4. **行情连接分片与省流监控**：实时观测各所 WebSocket 连接池分片负载与闲置频道退订节省带宽比。
  5. **期现对冲持仓监控**：跟踪强平安全距离、5 格 ADL 自动减仓灯号与已结算利息。
  6. **成交对账单与碎币监控**：双边成交与单边异常平仓记录，支持带身份认证一键导出 Excel/CSV 对账单。
  7. **收益与成本构成瀑布流**：毛差价/利息/返佣与吃单费/滑点拆解，以及 50ms/150ms 信号存活率实测。
  8. **黑天鹅三大保护盾与告警中心**：防暂停充提假差价、防稳定币脱锚、单所故障隔离状态与风控拒单原因。
  9. **分布式执行节点集群拓扑**：各机房 `arb-worker` 心跳、交易所 RTT 延迟、防脑裂租约代次与故障漂移记录。
  10. **单节点内部多核分片负载**：$O(1)$ 倒排索引裁剪率、洪峰旧行情合并数与 `catch_unwind` 沙箱健康度。

## 界面预览

![实时收益总览](./docs/assets/desk-overview.png)
![实时盘口与资金费率对比](./docs/assets/desk-market-orderbooks.png)

---

## 快速启动

```bash
git clone https://github.com/dhlyf666666/cex-arbitrage-desk-web.git
cd cex-arbitrage-desk-web

# 运行自动化只读隔离与语法测试
npm test

# 启动独立只读实时观测台前端 (:3001 -> 对接 arb-desk-api :8081)
ARB_DESK_WEB_PORT=3001 ARB_DESK_API_URL="http://127.0.0.1:8081" npm start
```

### Nginx 容器化独立部署

```bash
docker build -t cex-arbitrage-desk-web .
docker run -d -p 3001:3001 --name arb-desk-web cex-arbitrage-desk-web
```

---

## 赞助与开源协议

- **TRON (TRC20) 赞助地址**：`TAyjKbXhFkoiX3LfXjXXyiYJvs6tsq9uzu`
- 基于 [MIT License](./LICENSE) 开源发布。
