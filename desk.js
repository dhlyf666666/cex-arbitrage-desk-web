// ============================================================================
// ArbitrageOS v4.0 — Standalone Read-Only Observation Desk (cex-arbitrage-desk-web)
// Connects EXCLUSIVELY to standalone arb-desk-api (:8081). Zero Admin/Write Code.
// ============================================================================

const _runtimeCfg = (typeof window !== 'undefined' && window.__ARB_DESK_CONFIG__) ? window.__ARB_DESK_CONFIG__ : {};
const _searchParams = new URLSearchParams(window.location.search);

/**
 * 规范化用户或构建期环境变量输入的只读后端根地址（自动补齐协议并移除末尾 `/api` 或斜杠）。
 * @param {string} raw 原始后端地址字符串
 * @returns {string}
 */
function normalizeDeskApiOriginInput(raw) {
    let val = String(raw || '').trim();
    if (!val) return '';
    if (!/^https?:\/\//i.test(val)) {
        const isLocalOrIp = /^(localhost|127\.0\.0\.1|\d{1,3}(?:\.\d{1,3}){3})(:\d+)?(\/|$)/i.test(val);
        val = `${isLocalOrIp ? 'http' : 'https'}://${val}`;
    }
    val = val.replace(/\/+$/, '');
    if (/\/api$/i.test(val)) {
        val = val.replace(/\/api$/i, '');
    }
    return val;
}

/**
 * 转义动态展示文本中的 HTML 特殊字符，消除 DOM XSS 注入面。
 * @param {unknown} raw 原始字符串
 * @returns {string}
 */
function escapeHtml(raw) {
    return String(raw ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

/**
 * 解析当前生效的只读观测网关地址：禁用 URL 查询参数静默覆盖网关，防止会话令牌外泄。
 * @returns {string}
 */
function computeDefaultDeskApiOrigin() {
    const envBase = normalizeDeskApiOriginInput(_runtimeCfg.deskApiBase);
    const prevEnvBase = localStorage.getItem('arb_v4_desk_env_api_origin') || '';
    if (envBase && envBase !== prevEnvBase) {
        localStorage.setItem('arb_v4_desk_env_api_origin', envBase);
        localStorage.removeItem('arb_v4_desk_api_origin');
    }
    const saved = normalizeDeskApiOriginInput(localStorage.getItem('arb_v4_desk_api_origin'));
    if (saved) return saved;
    if (_runtimeCfg.sameOriginProxy) return window.location.origin;
    if (envBase) return envBase;
    if (window.location.port === '8081') return window.location.origin;
    return `${window.location.protocol}//${window.location.hostname || '127.0.0.1'}:8081`;
}

const DESK_SESSION_STORAGE_KEY = 'arb_v4_desk_session_token';
let deskApiOrigin = computeDefaultDeskApiOrigin();
let sessionToken = localStorage.getItem(DESK_SESSION_STORAGE_KEY) || '';
let currentUser = null;

let currentView = 'desk-overview';
const _urlLang = _searchParams.get('lang');
if (_urlLang === 'en' || _urlLang === 'zh') {
    localStorage.setItem('arb_lang', _urlLang);
}
let currentLang = (_urlLang === 'en' || _urlLang === 'zh') ? _urlLang : (localStorage.getItem('arb_lang') || 'zh');
let adminDarkTheme = localStorage.getItem('arb_desk_dark') === 'true';
let latestState = null;
let wsConnected = false;
let activeWs = null;
let wsReconnectTimer = null;
let activeGuideArch = 'spatial_taker_taker';
let activeGuideCustomTitle = null;
let oppFilterType = 'all';
let bookFilterType = 'all';
let execFilterType = 'all';
let attrDimFilter = 'all';

function isEn() {
    return currentLang === 'en';
}

function t(zh, en) {
    return currentLang === 'en' ? en : zh;
}

function formatHostShort(originUrl) {
    try {
        return new URL(originUrl).host;
    } catch (_) {
        return originUrl;
    }
}

function updateApiOriginBadge() {
    const hostShort = formatHostShort(deskApiOrigin);
    const badge = document.getElementById('badge-api-origin');
    if (badge) badge.textContent = `Desk-API: ${hostShort}`;
    const loginLbl = document.getElementById('login-api-label');
    if (loginLbl) loginLbl.textContent = hostShort;
    const metricsLink = document.getElementById('link-metrics');
    if (metricsLink) metricsLink.href = `${deskApiOrigin}/metrics`;
}

function configureDeskApiPrompt() {
    const input = window.prompt(
        t(
            '配置独立只读后端 arb-desk-api 地址（输入 reset 恢复默认 :8081；切换网关将自动退出当前会话）：',
            'Configure standalone read-only arb-desk-api URL (enter "reset" for default :8081; switching host clears current session):'
        ),
        deskApiOrigin
    );
    if (!input) return;
    const trimmed = input.trim();
    const prevOrigin = deskApiOrigin;
    if (trimmed.toLowerCase() === 'reset') {
        localStorage.removeItem('arb_v4_desk_api_origin');
    } else {
        localStorage.setItem('arb_v4_desk_api_origin', normalizeDeskApiOriginInput(trimmed));
    }
    deskApiOrigin = computeDefaultDeskApiOrigin();
    updateApiOriginBadge();
    if (activeWs) {
        try { activeWs.close(); } catch (_) {}
    }
    if (deskApiOrigin !== prevOrigin) {
        sessionToken = '';
        currentUser = null;
        localStorage.removeItem(DESK_SESSION_STORAGE_KEY);
        showLoginGate();
        return;
    }
    if (sessionToken) {
        bootstrapDeskSession();
    }
}

// 页面名称、用途和检索词集中维护，侧栏、页头和详情页返回按钮使用同一套名称。
const DESK_MENU_GROUPS = {
    'dgrp-overview': {
        zh: ['收益与策略', '净值、盈亏构成、策略运行'],
        en: ['Performance', 'Equity, profit and strategies'],
        pages: {
            'desk-overview': {
                zh: ['收益总览', '查看账户净值、累计净利润、今日回撤和策略概况。'],
                en: ['Performance overview', 'Track equity, cumulative net profit, daily drawdown and strategy status.'],
                terms: '总资产 资金 盈亏 曲线 收入 利润 PnL 净值 资产总览 HLP 金库'
            },
            'desk-waterfall': {
                zh: ['盈亏构成', '拆分价差、资金费、返佣、手续费和滑点，查看利润来源。'],
                en: ['PnL breakdown', 'Break down spreads, funding, rebates, fees and slippage to see what drives profit.'],
                terms: '收益构成账单 净利润归因 手续费 成本 盈亏分析 PnL 收益来源'
            },
            'desk-live-monitor': {
                zh: ['实盘运行看板', '查看实盘和小额试跑策略的运行状态、节点延迟和开单进度。'],
                en: ['Live strategy monitor', 'Check live and trial strategies, worker latency and distance to the entry threshold.'],
                terms: '实盘监控 实盘策略实况 运行中 停机 卡片 策略详情 价差 套利 rtt live'
            },
            'desk-strategy-records': {
                zh: ['全部策略明细', '按策略、交易所和币对筛选持仓、订单、成交与候选差价。'],
                en: ['All strategy records', 'Filter positions, orders, executions and spreads by strategy, exchange or pair.'],
                terms: '全部策略 汇总 策略总览 执行记录 影子策略 跨策略 交易明细',
                tabs: {
                    positions: ['当前持仓', 'Positions', '对冲持仓 在途仓位 策略持仓 当前仓位 open positions'],
                    executions: ['成交与回滚', 'Executions', '回滚失败 策略成交 成交流水 交易记录 执行记录 双腿成交 rollback fills'],
                    history: ['仓位历史', 'Position history', '已平仓 历史持仓 历史仓位 平仓记录 closed'],
                    orders: ['委托订单', 'Orders', '策略订单 历史订单 挂单 撤单'],
                    trades: ['交易所成交', 'Exchange fills', '成交记录 成交号 撮合 交易明细 trades'],
                    candidates: ['候选差价', 'Candidate spreads', '候选价差 触发条件 开单门槛'],
                    balances: ['现货余额', 'Spot balances', '账户余额 币种余额 现货持仓 钱包 可用资金']
                }
            },
        }
    },
    'dgrp-portfolio': {
        zh: ['持仓与交易', '交易所账本、对冲风险、执行流水'],
        en: ['Positions & trades', 'Ledger, hedges and executions'],
        pages: {
            'desk-exchange-ledger': {
                zh: ['交易所账本', '核对交易所同步的合约仓位、委托订单和逐笔成交。'],
                en: ['Exchange ledger', 'Reconcile positions, orders and individual fills reported by the exchanges.'],
                terms: '交易所订单与仓位 交易所持仓 账户持仓 真实仓位 对账 挂单 成交号 exchange ledger',
                tabs: {
                    positions: ['实时仓位', 'Positions', '交易所持仓 账户持仓 合约持仓 实盘仓位'],
                    orders: ['委托订单', 'Orders', '交易所订单 挂单 撤单 历史订单 订单号 委托单'],
                    trades: ['成交记录', 'Fills', '交易所成交 交易流水 撮合成交 成交号 trades']
                }
            },
            'desk-derivatives': {
                zh: ['对冲持仓风险', '查看每笔对冲持仓的强平距离、保证金、ADL 和累计资金费。'],
                en: ['Hedge risk', 'Inspect liquidation distance, margin, ADL and accrued funding per hedge.'],
                terms: '期现对冲持仓 爆仓 仓位风险 合约风险 清算'
            },
            'desk-oms': {
                zh: ['执行流水与导出', '按执行结果核对双腿成交和回滚，导出 CSV 对账单。'],
                en: ['Executions & export', 'Review paired fills and rollbacks by outcome and export a CSV statement.'],
                terms: '历史成交流水 全局成交 成交明细 成交记录 CSV 对账 导出 失败',
                tabs: {
                    executions: ['成交流水', 'Executions', '导出 CSV 回滚'],
                    dust: ['碎币余额', 'Dust balances', '零散余额'],
                    triangles: ['三角套利路径', 'Triangular routes', '三角闭环']
                }
            },
        }
    },
    'dgrp-signals': {
        zh: ['机会与信号', '实时机会、算法排名、信号衰减'],
        en: ['Signals & analysis', 'Opportunities and model results'],
        pages: {
            'desk-opportunities': {
                zh: ['实时套利机会', '按算法查看最新币对、交易路径、扣费后价差和预估收益。'],
                en: ['Live opportunities', 'Inspect recent routes, spreads after fees and estimated returns by algorithm.'],
                terms: '实时机会信号 最新信号 净差价 机会流'
            },
            'desk-leaderboard': {
                zh: ['算法信号排行', '按捕获机会数比较算法，查看平均差价和累计理论收益。'],
                en: ['Algorithm rankings', 'Compare signal counts, average spreads and estimated profit by algorithm.'],
                terms: '算法对比榜 排名 排行榜 信号次数 机会占比 leaderboard'
            },
            'desk-decay': {
                zh: ['信号衰减', '比较信号出现 50 毫秒与 150 毫秒后还剩多少可交易价差。'],
                en: ['Signal decay', 'Compare the spread remaining 50 ms and 150 ms after detection.'],
                terms: '信号衰减实测 存活率 50ms 150ms 速度 残余'
            },
            'desk-quant': {
                zh: ['量化模型表现', '查看模型训练状态、模拟信号到期后的胜率和扣费收益。'],
                en: ['Model performance', 'Check model training, simulated win rate and returns after fees at expiry.'],
                terms: 'AI 验真 模型训练 量化验真 GBDT 样本 特征 预测'
            },
        }
    },
    'dgrp-markets': {
        zh: ['行情与费率', '买卖盘口、资金费率、行情连接'],
        en: ['Markets & rates', 'Order books, funding and feeds'],
        pages: {
            'desk-market': {
                zh: ['实时买卖盘口', '对比各交易所的买一、卖一、报价深度和点差。'],
                en: ['Live order books', 'Compare best bids, asks, depth and spreads across exchanges.'],
                terms: '行情 现货盘口 合约盘口 行情价格 盘口报价 最新价格 orderbook'
            },
            'desk-funding': {
                zh: ['永续资金费率', '按交易所和币对比较永续资金费率与折合年化。'],
                en: ['Perpetual funding rates', 'Compare funding rates and annualized rates by exchange and pair.'],
                terms: '资金费率 资金费收益 收息 funding APR'
            },
            'desk-ws': {
                zh: ['行情连接状态', '查看行情连接、订阅频道、分片负载和退订情况。'],
                en: ['Market data connections', 'Review feed connections, subscriptions, shard load and idle channels.'],
                terms: '行情连接负载 WebSocket WS 断线 数据源 延迟 行情订阅'
            },
        }
    },
    'dgrp-system': {
        zh: ['风险与系统', '告警拒单、节点延迟、运行负载'],
        en: ['Risk & system', 'Alerts, workers and load'],
        pages: {
            'desk-shields': {
                zh: ['风险告警与拒单', '查看告警、拒单原因、交易所隔离和稳定币锚定状态。'],
                en: ['Alerts & risk rejections', 'Check alerts, rejected orders, exchange isolation and stablecoin pegs.'],
                terms: '安全护盾与告警 风控异常 风控拒单 拦截记录 脱锚 停机 告警历史',
                tabs: {
                    alerts: ['告警历史', 'Alerts', '告警通知 异常记录'],
                    rejects: ['风控拒单', 'Risk rejections', '拒单记录 拦截原因 下单失败 拦截记录'],
                    status: ['风控状态', 'Risk status', '稳定币锚定 脱锚 交易所隔离 实时保护 安全护盾']
                }
            },
            'desk-fleet': {
                zh: ['执行节点状态', '查看各执行节点的在线状态、交易所延迟、负载和承载策略。'],
                en: ['Worker status', 'Check worker availability, exchange latency, load and assigned strategies.'],
                terms: '在线 心跳 机房 租约 cpu rtt ping worker 服务器 延迟 执行节点集群',
                tabs: {
                    nodes: ['执行节点', 'Workers', '运行负载'],
                    migrations: ['迁移记录', 'Migrations', '故障转移 漂移 接管']
                }
            },
            'desk-cluster': {
                zh: ['计算分片与负载', '查看分片队列积压、计算耗时和策略沙箱异常。'],
                en: ['Compute load', 'Review queue depth, processing time and strategy failures.'],
                terms: '单机分片并发 吞吐 运行平面 沙箱 崩溃 性能',
                tabs: {
                    shards: ['分片队列', 'Shard queues', '积压 吞吐'],
                    sandboxes: ['策略沙箱', 'Sandboxes', '故障隔离 崩溃'],
                    planes: ['运行平面', 'Runtime planes', '']
                }
            },
        }
    },
};

// 反向索引保证每个页面只有一条导航路径。
const menuPages = new Map();
for (const [groupId, group] of Object.entries(DESK_MENU_GROUPS)) {
    for (const [view, page] of Object.entries(group.pages)) {
        menuPages.set(view, { ...page, groupId });
    }
}

/** 按当前语言返回目标页面的分组、标题和观测范围。 */
function getMenuPage(view) {
    const page = menuPages.get(view);
    const language = isEn() ? 'en' : 'zh';
    const [title, description] = page[language];
    const [category] = DESK_MENU_GROUPS[page.groupId][language];
    return { category, title, description };
}

const I18N = {
    zh: {
        mdhub_overview: '总览',
        mdhub_signals: '机会',
        mdhub_portfolio: '对冲',
        mdhub_markets: '盘口',
        mdhub_menu: '全部菜单'
    },
    en: {
        mdhub_overview: 'Overview',
        mdhub_signals: 'Signals',
        mdhub_portfolio: 'Hedges',
        mdhub_markets: 'Books',
        mdhub_menu: 'Menu'
    }
};

const DEPTH_LABELS = {
    bbo: '一档极速 (BBO)',
    l2_top5: '5档深度 (标准)',
    l2_top20: '20档深度 (防滑点)',
    l2_incremental50: '50档全深度'
};

const DEPTH_LABELS_EN = {
    bbo: 'BBO (Top-of-Book)',
    l2_top5: 'L2 Top-5 (Standard)',
    l2_top20: 'L2 Top-20 (Anti-Slip)',
    l2_incremental50: 'L2 50-Lvl Full Book'
};

function depthLabel(k) {
    return (isEn() ? DEPTH_LABELS_EN : DEPTH_LABELS)[k] || k;
}

const STAGE_LABELS = {
    backtest: '仅回测',
    shadow_paper: '模拟试跑 (不真下单)',
    canary_live: '小额验证 ($250上限)',
    production_live: '正式全额运行'
};

const STAGE_LABELS_EN = {
    backtest: 'Backtest Only',
    shadow_paper: 'Shadow Paper (No Live Orders)',
    canary_live: 'Canary Live ($250 Cap)',
    production_live: 'Production Live'
};

function stageLabel(k) {
    return (isEn() ? STAGE_LABELS_EN : STAGE_LABELS)[k] || k;
}

const ARCH_LABELS = {
    spatial_taker_taker: '跨所现货双边吃单套利',
    spatial_maker_taker: '主从被动挂单对冲套利',
    perp_spatial_taker: '跨所双永续极速价差套利',
    perp_basis_mean_reversion: '跨所永续基差均值回归',
    derivatives_funding_lifecycle: '同所期现对冲吃资金费率',
    cross_perp_funding_arb: '跨所双永续资金费率差套利',
    auto_graph_triangular: '单交易所三角循环套利',
    stablecoin_bridge_fx: '稳定币桥梁隐含汇率套利',
    vip_volume_rebalance_assist: 'VIP 刷量与零费率搬仓',
    dislocation_wick_sniper: '主从盘插针脱钩狙击套利',
    quant_xs_momentum: '量化多空截面强弱对冲',
    quant_obi_reversal: '量化微观盘口失衡反转',
    quant_vol_breakout: '量化波动率突破共振 CTA',
    quant_ml_gbdt: '量化机器学习自进化 GBDT',
    quant_hl_cascade: '量化链上强平瀑布与拥挤反转'
};

const ARCH_LABELS_EN = {
    spatial_taker_taker: 'Cross-CEX Spot Taker-Taker',
    spatial_maker_taker: 'Lead-Lag Maker-Taker Rebate',
    perp_spatial_taker: 'Cross-Venue Dual-Perp Spatial',
    perp_basis_mean_reversion: 'Cross-Perp Spread Z-Score Mean-Rev',
    derivatives_funding_lifecycle: 'Single-Venue Spot-Perp Funding',
    cross_perp_funding_arb: 'Cross-Venue Dual-Perp Funding Diff',
    auto_graph_triangular: 'Single-Venue Triangular Cycle',
    stablecoin_bridge_fx: 'Stablecoin Bridge Implied FX',
    vip_volume_rebalance_assist: 'Zero-Fee Rebalance & VIP Assist',
    dislocation_wick_sniper: 'Anchor-Target Dislocation & Wick Sniper',
    quant_xs_momentum: 'Quant Cross-Sectional L/S Momentum',
    quant_obi_reversal: 'Quant Micro OBI & Z-Score Reversal',
    quant_vol_breakout: 'Quant Volatility Breakout CTA',
    quant_ml_gbdt: 'Quant Self-Evolving GBDT ML',
    quant_hl_cascade: 'Quant On-Chain OI Liquidation Cascade'
};

function archLabel(k) {
    return (isEn() ? ARCH_LABELS_EN : ARCH_LABELS)[k] || k;
}

const STRATEGY_GUIDES = {
    spatial_taker_taker: {
        title: '跨所现货搬砖（两边同时一买一卖）',
        oneLiner: '同一个币，哪家交易所便宜就在哪家买，同一秒在贵的那家卖掉，赚中间的差价。',
        example: `比如现在 <strong>ETH</strong> 在币安卖 <strong>3400 刀</strong>，在欧易能卖到 <strong>3408 刀</strong>，两边差了 8 刀。<br/>
如果你从币安买了再提币去欧易卖，路上等好几分钟，差价早没了。所以正确做法是<strong>提前在币安放好 U，在欧易放好 1 个 ETH</strong>：<br/>
• <strong>第 1 步（同一秒）</strong>：币安花 3400 U <strong>买进 1 个 ETH</strong>；<br/>
• <strong>第 2 步（同一秒）</strong>：欧易<strong>卖出 1 个 ETH</strong> 拿到 3408 U。<br/>
<strong>最终结果：</strong>你手里的 ETH 总数还是 1 个没少（只是从欧易挪到了币安），扣掉两边大约 5 刀手续费，你的 U <strong>当场白多了 3 刀</strong>！`,
        prepAndParams: `<strong>1. 开跑前要放什么钱？</strong><br/>
两边交易所<strong>都要放一半 U、一半币</strong>（比如各放 2000 U + 0.5 个 ETH）。只放 U 没币是卖不出去的！<br/>
<span class="muted">（怕手里拿的币跌价？去左边菜单【现货底仓保值对冲】开个等量 1 倍空单锁住，币价怎么跌都不亏本金。）</span><br/><br/>
<strong>2. 参数怎么填？</strong><br/>
• <strong>最低净利要求</strong>：填 <strong>4 ~ 6</strong> 就行（系统已经自动把手续费扣掉了，这里填 5 的意思就是每 1000 刀扣完手续费至少净赚 0.5 刀才动手）；<br/>
• <strong>行情深度</strong>：BTC、ETH 这种大币选<strong>一档</strong>或 <strong>5 档</strong>；挂单少的小币选 <strong>20 档</strong>防止买贵。`,
        pitfalls: `• <strong>一边买成了、另一边没卖掉怎么办？</strong><br/>
偶尔另一边被人抢先买走了，系统会在几毫秒内自动把刚买进来的币原价卖掉（最多亏几美分手续费），绝不会让你单边套住。<br/><br/>
• <strong>一边的币卖光了怎么办？</strong><br/>
跑久了可能欧易的币卖完了、全变成币安的币了。你可以等反向差价出来让它自己搬回去，或者去【跨所资金与划转】挑条便宜的链提过去。<br/><br/>
• <strong>差价大得离谱敢做吗？</strong><br/>
有时候某家交易所暂停充提，价格会差出好几个点（假差价）。系统发现差价太大或充提暂停会自动不买，防你买进提不出来。`
    },
    spatial_maker_taker: {
        title: '跨所挂单搬砖（先挂单省手续费，成交再去另一家补货）',
        oneLiner: '不急着两边直接硬买，先在一家挂个单等着别人来买（省一半手续费），一旦成交立刻去另一家补回来。',
        example: `上面第 1 种策略虽然快，但两边都是直接吃现成的单子，<strong>要交两份最贵的手续费</strong>，平时常见的小差价根本不够交手续费。<br/>
这个策略换了个聪明打法：<br/>
• 比如现在币安 SOL 卖 <strong>100 刀</strong>，你就在 Bybit <strong>挂一个 100.12 刀的卖单</strong>等着（挂单手续费极低，有的平台甚至倒贴你返佣）；<br/>
• 只要有人把你 Bybit 100.12 刀的单子买走了，系统<strong>立马去币安花 100 刀买回来补上</strong>。<br/>
<strong>最终结果：</strong>省掉了一半手续费，别人做不了的小差价你全能做，一天能成交的次数比第 1 种多好几倍！`,
        prepAndParams: `<strong>1. 开跑前要放什么钱？</strong><br/>
和第 1 种一样，两边交易所都要放好 <strong>U 和对应的币</strong>。最好把挂单放在你手续费最便宜的那个交易所账号上。<br/><br/>
<strong>2. 参数怎么填？</strong><br/>
• <strong>最低净利要求</strong>：填 <strong>4 ~ 8</strong>（留一点余量，防止去另一家补货时价格跳了一丁点）；<br/>
• <strong>单笔下单金额</strong>：别设太大，<strong>300 ~ 1500 刀</strong>最好，单子小去另一家补货一秒就能补完；<br/>
• <strong>行情深度</strong>：建议选 <strong>20 档深度</strong>，看得更准。`,
        pitfalls: `• <strong>挂在那里的单子一直没成交要紧吗？</strong><br/>
不要紧，没成交一分钱手续费都不收；一旦另一家参考价格变了，系统会自动帮你撤单重新挂。<br/><br/>
• <strong>什么时候容易吃亏？</strong><br/>
如果刚好遇到大盘突然一根大针暴跌，别人把你的买单砸成交了，你去另一家卖的时候价格可能也掉了一点。所以单笔金额别填太大，震荡行情开它最舒服。`
    },
    derivatives_funding_lifecycle: {
        title: '期现套利吃利息（买现货 + 开等量空单，不赌涨跌白拿利息）',
        oneLiner: '买多少现货，就同时开多少 1 倍合约空单，把币价涨跌完全抵消掉，专门赚每 8 小时发一次的合约利息。',
        example: `行情好的时候大家都爱开合约做多，交易所规定<strong>每 8 小时（一天 3 次）让做多的人给做空的人发一笔“资金费利息”</strong>，很多时候年化能有 <strong>20% ~ 60% 以上</strong>。<br/>
假设你拿 <strong>10000 刀</strong> 出来做 ETH：<br/>
• 拿 <strong>5000 刀买进 ETH 现货</strong>，同时拿剩下 <strong>5000 刀开等量的 1 倍 ETH 空单</strong>；<br/>
• 如果 ETH <strong>涨了 500 刀</strong>：现货赚 500，空单亏 500 —— <strong>抵消完本金还是 10000 刀</strong>；<br/>
• 如果 ETH <strong>跌了 500 刀</strong>：现货亏 500，空单赚 500 —— <strong>抵消完本金依然是 10000 刀</strong>！<br/>
<strong>最终结果：</strong>币价怎么涨跌都伤不到你本金，但<strong>每过 8 小时你就白领一笔利息</strong>！一般拿 1~2 天就把手续费赚回来了，后面拿多久就纯赚多久。等哪天变成空头要倒贴钱了，系统自动帮你把现货和空单一起平掉。`,
        prepAndParams: `<strong>1. 开跑前要放什么钱？（最省心的一种！）</strong><br/>
<strong>只需要在一家交易所里放纯 USDT 就行！</strong>不用提前买币，也不用跨交易所转钱。<br/>
强烈建议用欧易或 Bybit 的<strong>「统一账户 (UTA)」</strong>，买进来的现货也能算保证金，抗暴涨能力强一倍。<br/><br/>
<strong>2. 参数怎么填？</strong><br/>
• <strong>单笔下单金额</strong>：适合大资金稳稳收息，填 <strong>1000 ~ 10000 刀</strong>都可以；<br/>
• <strong>行情深度</strong>：这个不拼毫秒手速，选默认的 <strong>5 档深度</strong>就够了。`,
        pitfalls: `• <strong>唯一的坑：币价猛涨把空单爆仓了怎么办？</strong><br/>
如果你杠杆开太高，遇到币价一天翻倍，现货虽然大赚，但合约空单可能保证金不够被强平。所以系统默认只开 1~3 倍低杠杆，而且只要离强平线不到 <strong>15%</strong>，系统会自动帮你减仓保命，绝不让它单边爆仓。<br/><br/>
• <strong>什么时候适合开？</strong><br/>
看观测端【实时盘口与费率】页面，哪个币标了绿色「高息推荐」（年化 > 25%）开哪个最划算。`
    },
    auto_graph_triangular: {
        title: '单所三角套利（一家交易所内 U → 币A → 币B → 换回 U）',
        oneLiner: '只用一家交易所里的纯 USDT，趁三个币之间的兑换汇率瞬间没对齐，1 秒内倒腾三手换一圈，手里的 U 就变多了。',
        example: `平时大家都在买 <code>BTC/USDT</code> 和 <code>ETH/USDT</code>，其实交易所里还有个直接拿比特币换以太坊的盘子叫 <strong><code>ETH/BTC</code></strong>。<br/>
当比特币突然猛拉的一瞬间，<code>BTC/USDT</code> 已经涨上去了，但 <code>ETH/BTC</code> 还没反应过来，这时候拿 BTC 换 ETH 就等于打折买！系统 1 秒内连走三步：<br/>
• <strong>第 1 步</strong>：拿 <strong>1000 USDT</strong> 买成 BTC；<br/>
• <strong>第 2 步</strong>：立刻拿这些 BTC 换成便宜的 ETH；<br/>
• <strong>第 3 步</strong>：立刻把 ETH 卖回成 USDT —— 到手变成 <strong>1001.5 USDT</strong>！<br/>
<strong>最终结果：</strong>一圈转完不到 1 秒，<strong>手里拿的还是纯 USDT，没留任何币，白赚 1.5 刀</strong>。`,
        prepAndParams: `<strong>1. 开跑前要放什么钱？</strong><br/>
<strong>只在一家交易所（最推荐币安，币对最全）放纯 USDT 就行</strong>，不用去别的交易所开户，也不用提前囤币。<br/>
<strong>重点：一定要开 BNB 抵扣手续费！</strong>因为转一圈要交 3 次手续费，手续费省一点，能做的机会就多一倍。<br/><br/>
<strong>2. 参数怎么填？</strong><br/>
• <strong>最低净利要求</strong>：填 <strong>5 ~ 8</strong>（系统已经扣完 3 次手续费了，这里填的是转完一圈还得净剩多少）；<br/>
• <strong>单笔下单金额</strong>：币换币的盘子没那么厚，填 <strong>500 ~ 2000 刀</strong>最稳，太大了容易买贵。`,
        pitfalls: `• <strong>换了前两步，第三步价格突然变了怎么办？</strong><br/>
系统发现第三步不划算时，会直接把中间拿到的币卖回成 USDT 退出，不把币留在手里过夜。<br/><br/>
• <strong>账户里多出几毛钱卖不掉的零头碎币？</strong><br/>
连换三次经常会剩一点点尾数，去观测端【成交记录与碎币】点一下「一键把碎币换成 USDT」就清干净了。`
    },
    vip_volume_rebalance_assist: {
        title: '自动平衡仓位 & 刷 VIP 交易量（省提币费的辅助工具）',
        oneLiner: '注意：这个不是用来赚差价的！是趁两边价格持平不亏钱时，免费帮你把两边的币和 U 重新平分好，顺便刷交易量升 VIP 的工具。',
        example: `<strong>什么时候最需要开它？</strong><br/>
• <strong>场景 1（不花提币费把仓位搬平）</strong>：比如你跑了一上午跨所搬砖，结果币安的 ETH 全卖光只剩 U 了，欧易的 U 全买成 ETH 了，两边卡住没法继续跑了。如果去链上提币，又要交提币费又要干等十几分钟。开了它之后，只要两边价格刚好差不多（<strong>算上手续费不亏钱</strong>），它就自动在币安买回 ETH、欧易卖掉 ETH —— <strong>一分钱不亏就把两边仓位重新平分好了</strong>！<br/><br/>
• <strong>场景 2（刷交易量升交易所 VIP）</strong>：交易所 VIP 越高手续费越便宜。它专门挑“不亏钱打平”的机会帮你凑够 30 天交易量，等你升了 VIP，前面几个主力策略每天能省下一大笔手续费。`,
        prepAndParams: `<strong>参数怎么填？</strong><br/>
• <strong>最低净利要求</strong>：填 <strong>0.1 ~ 1</strong> 就行（意思是不亏钱、保本或者微赚几美分就可以动手搬仓）；<br/>
• <strong>单笔下单金额</strong>：填 <strong>500 ~ 2000 刀</strong>分批慢慢搬；<br/>
• 平时仓位挺平衡、也不急着刷 VIP 的时候，把它设成<strong>「已暂停」</strong>关掉就行。`,
        pitfalls: `• <strong>会不会为了刷量一直亏手续费？</strong><br/>
不会，系统算死了一定要覆盖掉两边手续费（不亏钱）才会动手，而且同样受全局每日最大亏损停机线保护，放心用。`
    },
    dislocation_wick_sniper: {
        title: '主从盘插针脱钩狙击（抓小所流动性真空大针，大所同步锁仓吃大肉）',
        oneLiner: '拿币安和欧易两家大所当真实价格标尺，趁某个薄盘交易所被砸出大针或做市商撤单脱钩时瞬间抄底，同一秒在币安开空单把风险锁死，等价格恢复平仓吃大肉。',
        example: `平时第 1 种跨所搬砖策略看到差价超过 <strong>1.5%</strong> 会自动拒单（怕是黑客盗币或暂停充提的假差价）。但币圈经常有<strong>真送钱的插针</strong>：某个二线所挂单薄，大户一脚市价单把 <strong>SOL 从 100 刀砸到 96.8 刀（跌了 3.2%）</strong>，而同一秒<strong>币安和欧易都稳稳停在 100 刀</strong>！<br/>
系统靠<strong>「双大所比对」</strong>一眼认出这是单所插针，1 秒内干两件事：<br/>
• <strong>第 1 步（抄底针尖）</strong>：立马在插针的那家交易所花 <strong>968 U 抄底买进 10 个 SOL 现货</strong>；<br/>
• <strong>第 2 步（大所锁死风险）</strong>：<strong>同一毫秒在币安开出 10 个 SOL 的 1 倍永续空单（开在 100 刀）</strong>！<br/>
<strong>最终结果：</strong>哪怕下一秒大盘真崩到 80 刀，你币安空单赚的钱也完全兜底！而几秒钟后小所价格弹回 100 刀，两边一平仓，<strong>单笔直接净赚 30 多刀（3%+ 暴利）</strong>！`,
        prepAndParams: `<strong>1. 开跑前要放什么钱？</strong><br/>
• 在容易出插针的目标交易所放好 <strong>USDT</strong>（专门用来接下插针抄底；如果手头也有现货，遇到向上暴拉插针也能高价卖掉并在大所买回）；<br/>
• 在<strong>币安主账户</strong>放好 <strong>USDT 合约保证金</strong>，用来在抄底的同一毫秒开 1 倍对冲空单锁住利润。<br/><br/>
<strong>2. 参数怎么填？</strong><br/>
• <strong>脱钩触发区间</strong>：默认 <strong>1.6% ~ 12%（160 ~ 1200 bps）</strong>才出手，既避开普通小差价，又防住暴雷归零币；<br/>
• <strong>单笔下单金额</strong>：薄盘交易所针尖挂单有限，填 <strong>600 ~ 2500 刀</strong>最容易一口气吃满针尖；<br/>
• <strong>行情深度</strong>：必须选 <strong>20 档深度 (L2Top20)</strong>，系统算完针尖真实可成交均价依然暴赚才会扣扳机。`,
        pitfalls: `• <strong>怎么防止买到交易所暴雷、黑客增发或关门停提的“死币”？（四道保命铁律）</strong><br/>
1. <strong>双大所铁锚校验</strong>：必须<strong>币安 + 欧易</strong>两家大所价格完全一致（差距 &lt; 0.25%），证明全网基本面没崩，纯粹是那一家小所流动性断档；<br/>
2. <strong>充提开放硬校验</strong>：一旦目标交易所暂停了该币种的充币或提币，风控当场一票否决绝不抄底；<br/>
3. <strong>12% 暴雷熔断顶</strong>：如果偏离超过 12%（比如跌了 40%），极可能是合约漏洞增发或交易所跑路，系统自动放弃不接飞刀；<br/>
4. <strong>币安 1 倍空单秒锁</strong>：绝不裸拿现货赌反弹，抄底同时币安空单已经锁死利润！`
    },
    perp_spatial_taker: {
        title: '跨所双永续极速价差套利（双边合约多空对锁，免囤币、低手续费）',
        oneLiner: '在合约价格偏低的交易所开多永续，同时在合约价格偏高的交易所开空永续——手续费比现货低 60% 以上，且无需预先在各所囤币即可双向抓山寨币价差。',
        example: `跨所现货双吃最大的痛点是两家所吃单费加起来高达 20~30 bps，且必须在贵的那家提前存有现货。<strong>双永续极速价差</strong>直接解决了这两个难题：<br/>
• 永续吃单费通常仅 <strong>4~6 bps/边（双边共约 10 bps）</strong>，只要山寨币跨所差出 <strong>13 bps (0.13%)</strong> 以上就能净赚钱；<br/>
• 两家交易所都只需要放 <strong>纯 USDT 保证金</strong>，随时可以做空溢价交易所、做多折价交易所，待两所合约价格向指数价回归即可平仓落袋！`,
        prepAndParams: `• <strong>资金准备</strong>：在参与的 2~5 家交易所合约账户各放 <strong>USDT 保证金</strong>即可，无需买任何现货底仓。<br/>• <strong>建议参数</strong>：最低净利 <strong>1.8 ~ 3.0 bps</strong>，深度选 <strong>5 档 (L2Top5)</strong>，单笔 <strong>$500 ~ $1,500</strong>。`,
        pitfalls: `• 合约有效杠杆务必控制在 <strong>1x ~ 2x</strong>，避免极端插针触发单边减仓；系统自动跳过 >150 bps 的异常脱钩行情。`
    },
    perp_basis_mean_reversion: {
        title: '跨所永续基差 Z-Score 统计均值回归（捕捉统计偏离脉冲）',
        oneLiner: '实时计算两家交易所永续价差的滚动均值与标准差，当瞬时价差偏离历史基线达 2.2 倍标准差（Z-Score ≥ 2.2）且覆盖手续费时反向双边锁仓。',
        example: `有些二线所永续平时长期比币安贴水 -4 bps（滚动均值 -4 bps，标准差 3 bps）。某秒跟单盘突然把二线所拉高到 +8 bps（偏离基线 +12 bps，<strong>Z-Score = 4.0</strong>）：<br/>
• 系统在币安开多永续、在二线所开空永续，等几分钟回归 -4 bps 常态即可收获 12 bps 统计回归收益。`,
        prepAndParams: `• <strong>资金准备</strong>：多所合约账户纯 <strong>USDT</strong>。<br/>• <strong>建议参数</strong>：系统自动预热 12+ 个采样点后才允许触发，最低回归净利建议 <strong>2.0 ~ 3.5 bps</strong>。`,
        pitfalls: `• 遇到单边交易所停机或 >150 bps 极端黑天鹅时系统自动屏蔽统计回归信号，防止把结构性脱锚误判为均值回归。`
    },
    cross_perp_funding_arb: {
        title: '跨所双永续资金费率差套利（多负费率所 + 空正费率所，双向吃息）',
        oneLiner: '不再苦等全市场高正费率：只要 A 所与 B 所的永续资金费率出现分歧（例如 Bybit 为 -2.1 bps 而 Hotcoin 为 +1.7 bps），做多负费率所 + 做空正费率所即可两头同时收利息！',
        example: `传统同所期现吃息只有在牛市正费率很高时才有机会；但在震荡或熊市，不同交易所多空散户结构不同，经常出现<strong>跨所费率劈叉</strong>：<br/>
• 假设 <code>ARB/USDT</code> 在 Bybit 费率为 <strong>-2.16 bps/8h</strong>（空头赔钱给多头），在 Hotcoin 为 <strong>+1.71 bps/8h</strong>（多头赔钱给空头）；<br/>
• 我们在 <strong>Bybit 开多永续（每 8 小时白拿 +2.16 bps）</strong>，同时在 <strong>Hotcoin 开空永续（每 8 小时再白拿 +1.71 bps）</strong>，合起来每 8 小时净收 <strong>+3.87 bps（折合年化 42.4% APR）</strong>，且双边合约建仓费仅约 11 bps，不到 1 天即可回本！`,
        prepAndParams: `• <strong>资金准备</strong>：在 2~5 家交易所合约账户备好 <strong>纯 USDT</strong>，保持 <strong>1x ~ 2x</strong> 低杠杆。<br/>• <strong>建议参数</strong>：费率差折合年化 ≥ 18%~25%，最大逆向建仓基差 ≤ 8 bps。`,
        pitfalls: `• 关注两边资金费率结算时间点与费率反转，当两所费率差收窄至接近 0 时平仓换车到更高费率差币种。`
    },
    stablecoin_bridge_fx: {
        title: '稳定币桥梁隐含汇率套利（利用 USDC/USDT、FDUSD/USDT 零费/超低费通道）',
        oneLiner: '利用主流交易所稳定币直兑对（USDC/USDT、FDUSD/USDT）免佣或 0.01% 超低手续费优势，捕捉同一币种在 USDT 盘与 USDC/FDUSD 盘之间的瞬时隐含汇率差。',
        example: `普通三角套利（USDT→BTC→ETH→USDT）要交 3 份高额现货吃单费（共约 30 bps）；而<strong>稳定币桥梁环（USDT → USDC/FDUSD → SOL → USDT）</strong>中，稳定币兑换腿手续费仅 <strong>0 ~ 1 bps</strong>，总摩擦立降三分之一以上！当行情剧烈波动时，<code>SOL/USDC</code> 盘口往往比 <code>SOL/USDT</code> 慢半拍，系统瞬间在单所内闭环换回更多 USDT。`,
        prepAndParams: `• <strong>资金准备</strong>：单家主流交易所（首选 <strong>币安 / OKX / Bybit</strong>）现货账户放 <strong>纯 USDT</strong>。<br/>• <strong>建议参数</strong>：最低净利 <strong>1.0 ~ 2.0 bps</strong>，单笔 <strong>$500 ~ $1,500</strong>。`,
        pitfalls: `• 系统内置稳定币脱锚护盾（USDC/FDUSD 偏离 $1.00 超过安全阈值时自动熔断），避免稳定币本身剧烈脱锚风险。`
    },
    quant_xs_momentum: {
        title: '量化多空截面强弱对冲（做多最强逼空币 + 做空最弱拥挤币）',
        oneLiner: '结合风险调整动量、前 10 档盘口支撑与资金费率拥挤度对全市场永续合约实时打分，等市值做多最强币、做空最弱币，剥离大盘涨跌风险。',
        example: `同时做多 $500 强势负费率合约 + 做空 $500 弱势高费率合约，纯赚强弱分化收益，完全不受 VIP0 费率掣肘。`,
        prepAndParams: `• 永续合约账户放 <strong>纯 USDT</strong>；最低预期净利 <strong>8.0 bps</strong>，深度选 <strong>20 档</strong>。`,
        pitfalls: `• 系统自动在 15 分钟窗口后按真实盘口与双边手续费验真模拟胜率。`
    },
    quant_obi_reversal: {
        title: '量化微观盘口失衡与短时超调反转（OBI + Z-Score 均值回归）',
        oneLiner: '捕捉 5 分钟 Z-Score ≥ 2.15 短时极端偏离且 L2 前 10 档逆向挂单墙显著吸收抛压的均值回归脉冲。',
        example: `1 分钟急跌超调后底部买墙厚度达卖盘 2 倍以上且微价格上翘时触发超跌回归信号。`,
        prepAndParams: `• 永续合约账户放 <strong>纯 USDT</strong>；最低扣费净利 <strong>6.0 bps</strong>，深度选 <strong>20 档</strong>。`,
        pitfalls: `• 严格要求 OBI 与微价格反向吸收确认，杜绝盲目接飞刀。`
    },
    quant_vol_breakout: {
        title: '量化波动率通道突破与跨所共振 CTA（顺势趋势跟踪）',
        oneLiner: '突破 15 分钟高低波动率通道且多交易所共振、盘口顺向推力确认、资金费率未过热时顺势开仓。',
        example: `捕捉横盘蓄势后的主升/主跌突破波段，单笔空间大，天然覆盖普通账户手续费。`,
        prepAndParams: `• 永续合约账户放 <strong>纯 USDT</strong>；最低扣费净利 <strong>8.0 bps</strong>，深度选 <strong>20 档</strong>。`,
        pitfalls: `• 趋势策略依靠高盈亏比获利，建议与截面多空或费率吃息组合运行。`
    },
    quant_ml_gbdt: {
        title: '量化机器学习自进化直方图 GBDT（自动训练 + 样本外门禁）',
        oneLiner: '服务端纯 Rust 流式读取本地 Snappy Parquet 样本自动训练双森林 GBDT，仅在 15m 隔离带样本外盲测扣费净利为正时自动热更新上线。',
        example: `自动执行前 70% 训练 → 15m 隔离带 → 后 30% 样本外盲测；盲测扣完手续费与点差仍正收益才允许上线推理。`,
        prepAndParams: `• 全自动闭环运行（训练内存 &lt; 15 MB），每 6 小时滚动重训适应最新行情。`,
        pitfalls: `• 样本未达标或样本外不赚钱时自动拦截静默，绝不裸奔过拟合模型。`
    },
    quant_hl_cascade: {
        title: 'Hyperliquid 链上强平瀑布与多空拥挤反转（链上透明 OI + 预言机溢价）',
        oneLiner: '读取 Hyperliquid L1 链上公开透明的未平仓合约量（OI）、预言机溢价与 1 小时资金费率，捕捉连环强平出清反弹与高杠杆拥挤衰竭。',
        example: `当 1 分钟急跌 ≥16 bps 且链上 OI 同步骤降 ≥0.60%（高倍多头已爆仓出清）、L2 买盘前 5 档重新垫厚吸收抛压时触发强平超调回归信号；同步支持 PAXG/USDT（7×24h 黄金）与 HYPE/USDT 跨所汇率折算套利。`,
        prepAndParams: `• Hyperliquid 账户准备 <strong>USDC</strong>（系统自动按实时 USDC/USDT 汇率折算）；最低扣费净利 <strong>6.0 bps</strong>，深度选 <strong>20 档</strong>。`,
        pitfalls: `• 严格要求链上 OI 出清与盘口逆向挂单吸收双重确认，杜绝在未爆完的下跌中继盲目接刀。`
    }
};

const STRATEGY_GUIDES_EN = {
    spatial_taker_taker: {
        title: 'Cross-Exchange Spot Spatial Arbitrage (Simultaneous Buy & Sell)',
        oneLiner: 'Buy a coin on whichever exchange is cheaper and sell the exact same amount in the same millisecond on the pricier exchange to pocket the spread.',
        example: `Suppose <strong>ETH</strong> is trading at <strong>$3,400</strong> on Binance while selling at <strong>$3,408</strong> on OKX — an $8 spread.<br/>
If you bought on Binance and withdrew on-chain to OKX, the spread would vanish long before confirmation. Instead, you <strong>pre-position USDT on Binance and 1 ETH on OKX</strong>:<br/>
• <strong>Leg 1 (Same millisecond)</strong>: Spend 3,400 USDT on Binance to <strong>buy 1 ETH</strong>;<br/>
• <strong>Leg 2 (Same millisecond)</strong>: <strong>Sell 1 ETH</strong> on OKX for 3,408 USDT.<br/>
<strong>Net Result:</strong> Your total ETH holding is still 1 ETH (shifted from OKX to Binance), and after ~$5 in dual-leg fees your USDT balance is <strong>instantly +$3 richer</strong> with zero directional exposure.`,
        prepAndParams: `<strong>1. Capital Preparation</strong><br/>
Hold <strong>50% USDT and 50% Coin on both exchanges</strong> (e.g., $2,000 USDT + 0.5 ETH each). You cannot sell on the expensive venue without inventory!<br/>
<span class="muted">(Worried about coin price drops? Open a 1x short hedge in [Spot Inventory Hedge] to lock 100% of your USD principal.)</span><br/><br/>
<strong>2. Recommended Parameters</strong><br/>
• <strong>Min Net Edge</strong>: Set <strong>4 ~ 6 bps</strong> (fees are already deducted automatically; 5 bps = at least $0.50 net profit per $1,000 traded);<br/>
• <strong>Market Depth</strong>: Use <strong>BBO</strong> or <strong>L2 Top-5</strong> for BTC/ETH; use <strong>L2 Top-20</strong> for thinner altcoins to avoid slippage.`,
        pitfalls: `• <strong>What if one leg fills and the other misses?</strong><br/>
If liquidity disappears on the second leg, the engine automatically flattens the filled leg within milliseconds (costing only a few cents in fees) so you never hold naked directional risk.<br/><br/>
• <strong>What if one side runs out of coin inventory?</strong><br/>
Wait for reverse spreads to naturally move inventory back, or use [Cross-Exchange Transfers] to rebalance via low-fee chains like Arbitrum.<br/><br/>
• <strong>Are huge 3%+ spreads safe?</strong><br/>
Abnormally wide spreads usually mean deposits/withdrawals are suspended. Our Fake-Spread Trap Shield automatically blocks entry above 150 bps or on frozen wallets.`
    },
    spatial_maker_taker: {
        title: 'Cross-Exchange Maker-Taker Arbitrage (Rest Limit Order First to Cut Fees in Half)',
        oneLiner: 'Instead of paying two expensive Taker fees, rest a limit order on one exchange first (near-zero fee or Maker rebate) and immediately hedge on the second exchange once filled.',
        example: `Strategy #1 is fast, but crossing the spread on both sides pays <strong>two Taker fees</strong>, making small everyday spreads unprofitable.<br/>
Maker-Taker flips the fee math in your favor:<br/>
• Suppose SOL is <strong>$100.00</strong> on Binance. You rest a passive <strong>Limit Sell at $100.12</strong> on Bybit (paying ~0 Maker fee or earning a negative Maker rebate);<br/>
• The instant someone buys your $100.12 order on Bybit, the engine <strong>immediately buys SOL at $100.00 on Binance</strong> to replenish inventory.<br/>
<strong>Net Result:</strong> Cutting fees in half unlocks tight spreads other bots ignore, multiplying daily trade frequency several times over!`,
        prepAndParams: `<strong>1. Capital Preparation</strong><br/>
Just like Strategy #1, hold both <strong>USDT and Base Coin</strong> across your paired exchanges. Place the passive Maker leg on the account with your best Maker fee / VIP rebate.<br/><br/>
<strong>2. Recommended Parameters</strong><br/>
• <strong>Min Net Edge</strong>: Set <strong>4 ~ 8 bps</strong> (leaves a small cushion in case the hedge venue ticks by 1-2 bps);<br/>
• <strong>Order Notional</strong>: Keep moderate at <strong>$300 ~ $1,500</strong> so the Taker hedge leg fills 100% on top-of-book depth;<br/>
• <strong>Market Depth</strong>: <strong>L2 Top-20</strong> is recommended for accurate depth VWAP tracking.`,
        pitfalls: `• <strong>Does an unfilled resting limit order cost anything?</strong><br/>
Zero! Unfilled Maker orders pay $0 in fees, and whenever the reference venue moves, the engine cancels and re-quotes automatically.<br/><br/>
• <strong>When should I be careful?</strong><br/>
During sudden flash crashes, an aggressive sweep can fill your Maker bid right as the hedge venue ticks lower. Keep single-order size modest — range-bound markets are its sweet spot.`
    },
    derivatives_funding_lifecycle: {
        title: 'Delta-Neutral Cash & Carry (Buy Spot + Short 1x Perp to Collect Funding Yield)',
        oneLiner: 'Buy Spot and short the exact same quantity on 1x Perpetual futures so price swings cancel out to zero while collecting 8-hour funding payments.',
        example: `In bullish markets, Perpetual traders pay shorts a <strong>Funding Fee every 8 hours (3x/day)</strong> — often yielding <strong>20% ~ 60%+ APR</strong>.<br/>
Suppose you allocate <strong>$10,000</strong> to ETH Cash & Carry:<br/>
• Buy <strong>$5,000 of ETH Spot</strong> and open a matching <strong>$5,000 1x ETH Perp Short</strong>;<br/>
• If ETH <strong>rises +$500</strong>: Spot gains +$500, Perp short loses -$500 — <strong>principal stays $10,000</strong>;<br/>
• If ETH <strong>drops -$500</strong>: Spot loses -$500, Perp short gains +$500 — <strong>principal still stays $10,000</strong>!<br/>
<strong>Net Result:</strong> Zero price-direction risk while collecting funding payouts every 8 hours. Entry fees typically break even in 1-2 days, and the system unwinds both legs automatically if funding turns negative.`,
        prepAndParams: `<strong>1. Capital Preparation (Simplest Setup!)</strong><br/>
<strong>You only need pure USDT on a single exchange!</strong> No pre-bought coins and no cross-exchange transfers needed.<br/>
Using an OKX or Bybit <strong>Unified Trading Account (UTA)</strong> is highly recommended so your Spot leg counts as shared margin collateral.<br/><br/>
<strong>2. Recommended Parameters</strong><br/>
• <strong>Order Notional</strong>: Scales smoothly for larger capital — <strong>$1,000 ~ $10,000</strong> per tranche;<br/>
• <strong>Market Depth</strong>: Not a sub-millisecond race; standard <strong>L2 Top-5</strong> depth is ideal.`,
        pitfalls: `• <strong>What if a violent rally threatens to liquidate the short leg?</strong><br/>
We cap leverage at 1x-3x, and if Liquidation Distance ever drops below <strong>15%</strong>, the engine automatically deleverages both legs synchronously before liquidation can occur.<br/><br/>
• <strong>Which coin should I pick?</strong><br/>
Check [Orderbooks & Funding] on the Observation Desk and target pairs badged green with <strong>High Yield (> 25% APR)</strong>.`
    },
    auto_graph_triangular: {
        title: 'Single-Exchange Triangular Arbitrage (USDT -> Coin A -> Coin B -> USDT)',
        oneLiner: 'Using pure USDT inside one exchange, exploit fleeting cross-rate mispricings across three pairs within <1 second to end up with more USDT.',
        example: `Everyone watches <code>BTC/USDT</code> and <code>ETH/USDT</code>, but exchanges also list the direct cross pair <strong><code>ETH/BTC</code></strong>.<br/>
When BTC spikes abruptly, <code>BTC/USDT</code> jumps first while <code>ETH/BTC</code> lags by a fraction of a second — letting you buy ETH at an implied discount:<br/>
• <strong>Leg 1</strong>: Spend <strong>1,000 USDT</strong> to buy BTC;<br/>
• <strong>Leg 2</strong>: Immediately swap that BTC into discounted ETH via <code>ETH/BTC</code>;<br/>
• <strong>Leg 3</strong>: Immediately sell ETH back into USDT — receiving <strong>1,001.50 USDT</strong>!<br/>
<strong>Net Result:</strong> All 3 legs finish in under 1 second, leaving you in <strong>100% pure USDT with +$1.50 net profit</strong> and zero overnight coin inventory.`,
        prepAndParams: `<strong>1. Capital Preparation</strong><br/>
<strong>Deposit pure USDT on a single exchange (Binance recommended for deepest cross-pair liquidity)</strong>.<br/>
<strong>Tip: Enable BNB fee discount!</strong> Because a cycle pays 3 legs of fees, a 25% BNB fee discount doubles the number of profitable cycles.<br/><br/>
<strong>2. Recommended Parameters</strong><br/>
• <strong>Min Net Edge</strong>: Set <strong>5 ~ 8 bps</strong> (all 3 leg fees are already deducted by the engine);<br/>
• <strong>Order Notional</strong>: Cross pairs (<code>ETH/BTC</code>, <code>SOL/BTC</code>) have thinner books — <strong>$500 ~ $2,000</strong> avoids slippage.`,
        pitfalls: `• <strong>What if Leg 3 moves after Leg 1 & 2 fill?</strong><br/>
The coordinator immediately exits the intermediate coin back to USDT at market so you never hold unhedged altcoins overnight.<br/><br/>
• <strong>Tiny leftover coin fractions?</strong><br/>
3-leg fills leave small lot-step dust; click [Sweep Dust to USDT] in [Trade Blotter & Dust] anytime to convert them cleanly.`
    },
    vip_volume_rebalance_assist: {
        title: 'Zero-Fee Inventory Rebalancer & VIP Volume Farming Assistant',
        oneLiner: 'Note: This is an operational utility, not a profit-seeking alpha bot! It rebalances split coin/USDT inventory at break-even (saving withdrawal fees) while building 30-day VIP volume.',
        example: `<strong>When is this tool most useful?</strong><br/>
• <strong>Use Case 1 (Zero-Withdrawal-Fee Inventory Rebalance)</strong>: After a busy morning of spatial arbitrage, Binance might hold only USDT while OKX holds all your ETH. Instead of paying on-chain gas fees and waiting 15 minutes, this bot waits for moments when prices align at <strong>zero net loss after fees</strong>, buying ETH back on Binance and selling on OKX for free!<br/><br/>
• <strong>Use Case 2 (Climbing Exchange VIP Fee Tiers)</strong>: Higher 30-day volume unlocks lower Taker/Maker fees across all your primary alpha strategies.`,
        prepAndParams: `<strong>Recommended Parameters</strong><br/>
• <strong>Min Net Edge</strong>: Set <strong>0.1 ~ 1.0 bps</strong> (executes at break-even or +a few cents after covering dual-leg fees);<br/>
• <strong>Order Notional</strong>: <strong>$500 ~ $2,000</strong> in gradual tranches;<br/>
• Keep it <strong>Paused</strong> whenever your inventory is already balanced and you aren't farming a VIP tier.`,
        pitfalls: `• <strong>Could it bleed fees trying to farm volume?</strong><br/>
No — the engine strictly requires gross spread to cover 100% of dual-leg fees (net >= +0.1 bps) and remains bound by the global Daily Drawdown Kill-Switch.`
    },
    dislocation_wick_sniper: {
        title: 'Anchor-Target Dislocation & Flash-Wick Sniper (Dual-Anchor Consensus + 1x Perp Lock)',
        oneLiner: 'Use Binance + OKX dual-anchor consensus as your true fair-price ruler: when a thin/lagging exchange suffers a 1.6%~12% flash wick, snipe the discounted Spot and simultaneously lock 100% directional risk with a 1x Perp short on Binance.',
        example: `Standard spatial arbitrage blocks spreads above <strong>1.5% (150 bps)</strong> to avoid frozen-wallet traps. Yet crypto venues frequently suffer genuine <strong>single-venue liquidity vacuums</strong>: suppose a whale market-sells on a thinner exchange, wicking <strong>SOL from $100.00 down to $96.80 (-3.2%)</strong> while <strong>both Binance and OKX stand rock-solid at $100.00</strong>!<br/>
Using <strong>Dual-Anchor Consensus</strong>, the sniper verifies global fair value hasn't broken and fires two legs in the same millisecond:<br/>
• <strong>Leg 1 (Snipe the Wick)</strong>: Spend <strong>968 USDT</strong> on the dislocated exchange to <strong>buy 10 SOL Spot</strong> at the wick tip;<br/>
• <strong>Leg 2 (Lock Delta on Primary Anchor)</strong>: Simultaneously open a <strong>10 SOL 1x Perp Short at $100.00 on Binance</strong>!<br/>
<strong>Net Result:</strong> Even if the entire market crashes to $80 a second later, your Binance Perp short protects 100% of principal! Once the thin book mean-reverts back to $100, unwinding both legs pockets <strong>+$30+ net profit (>3% capture in one shot)</strong>!`,
        prepAndParams: `<strong>1. Capital Preparation</strong><br/>
• Hold <strong>USDT</strong> on thinner/secondary exchanges to snipe downward flash wicks (and optional working Spot inventory to sell upward short-squeeze spikes);<br/>
• Hold <strong>USDT Perp margin on your Primary Anchor (Binance)</strong> so the instant 1x short hedge executes without margin rejection.<br/><br/>
<strong>2. Recommended Parameters</strong><br/>
• <strong>Dislocation Band</strong>: Default <strong>160 ~ 1,200 bps (1.6% ~ 12.0%)</strong> — above normal spatial spreads, capped below catastrophic exploit drops;<br/>
• <strong>Order Notional</strong>: Thin-book wicks have limited tip liquidity — <strong>$600 ~ $2,500</strong> fills cleanly without self-slippage;<br/>
• <strong>Market Depth</strong>: Always use <strong>L2 Top-20</strong> so L2 VWAP confirms real fillable depth at the wick price.`,
        pitfalls: `• <strong>How do we avoid catching a "falling knife" from an exchange hack, token exploit, or frozen wallet? (4 Iron Safeguards)</strong><br/>
1. <strong>Dual-Anchor Consensus (&le; 25 bps)</strong>: Both <strong>Binance AND OKX</strong> must agree tightly on fair value, proving the move is an isolated single-venue liquidity vacuum rather than a fundamental crash;<br/>
2. <strong>Mandatory Open-Wallet Gate</strong>: If deposits or withdrawals on the target exchange are suspended in [Coin Precision & Wallets], RiskEngine vetoes the snipe immediately;<br/>
3. <strong>1,200 bps (12%) Exploit Ceiling</strong>: Deviations >12% (e.g., -40% infinite-mint exploit or insolvency) are automatically blocked;<br/>
4. <strong>Instant 1x Perp Delta Lock</strong>: Never holds naked Spot hoping for a bounce — directional Beta is neutralized on millisecond zero!`
    },
    perp_spatial_taker: {
        title: 'Cross-Venue Dual-Perp Spatial Arbitrage (Low Fees, Zero Coin Inventory)',
        oneLiner: 'Go Long Perp on the cheaper exchange and Short Perp on the richer exchange simultaneously — cutting Spot Taker fees by 60%+ with zero pre-positioned coin inventory.',
        example: `Instead of paying 20~30 bps in dual Spot Taker fees and holding Spot bags across exchanges, Perp Taker fees average 4~6 bps/leg (~10 bps total), unlocking frequent 12~35 bps altcoin lead-lag spreads using pure USDT margin.`,
        prepAndParams: `• Hold <strong>USDT Perp margin</strong> across ≥2 exchanges.<br/>• Set Min Net Edge to <strong>1.8 ~ 3.0 bps</strong> and Depth to <strong>L2 Top-5</strong>.`,
        pitfalls: `• Keep effective leverage at 1x~2x so volatile altcoins never trigger premature margin liquidation.`
    },
    perp_basis_mean_reversion: {
        title: 'Cross-Perp Spread Z-Score Statistical Mean-Reversion',
        oneLiner: 'Tracks rolling Perp spread mean and std-dev across venues, entering delta-neutral Long/Short Perp trades when Z-Score >= 2.2.',
        example: `Captures temporary 2.2+ sigma basis spikes relative to each exchange pair's own historical rolling spread baseline and harvests the reversion back to mean.`,
        prepAndParams: `• Pure <strong>USDT Perp margin</strong> on ≥2 exchanges; Min Net Edge <strong>2.0 ~ 3.5 bps</strong>.`,
        pitfalls: `• Automatically suppresses signals above 150 bps so black-swan exchange dislocations are never treated as routine mean-reversion.`
    },
    cross_perp_funding_arb: {
        title: 'Cross-Venue Dual-Perp Funding Rate Differential Arbitrage',
        oneLiner: 'Long Perp on a negative/low-funding exchange and Short Perp on a positive/high-funding exchange to earn funding yield on both legs simultaneously.',
        example: `If Exchange A quotes -2.16 bps/8h while Exchange B quotes +1.71 bps/8h, going Long on A + Short on B collects +3.87 bps every 8h (42.4% APR) even in neutral or bearish markets!`,
        prepAndParams: `• Pure <strong>USDT Perp margin</strong> on 2~5 venues at 1x~2x leverage; break-even typically < 1.5 days.`,
        pitfalls: `• Monitor funding convergence and rotate into higher-differential pairs once rates equalize.`
    },
    stablecoin_bridge_fx: {
        title: 'Zero/Low-Fee Stablecoin Bridge Implied FX Arbitrage',
        oneLiner: 'Uses zero-fee or 0.01%-fee USDC/USDT & FDUSD/USDT spot pairs to capture implied FX lag between USDT-quoted and USDC/FDUSD-quoted crypto books.',
        example: `Replaces one expensive crypto leg with a 0~1 bps stablecoin FX leg (USDT -> USDC/FDUSD -> Asset -> USDT), lowering 3-leg fee friction by 35%+.`,
        prepAndParams: `• Pure <strong>USDT Spot balance</strong> on Binance, OKX, or Bybit; Min Net Profit <strong>1.0 ~ 2.0 bps</strong>.`,
        pitfalls: `• Protected automatically by the built-in Stablecoin Depeg Shield.`
    },
    quant_xs_momentum: {
        title: 'Quant Cross-Sectional Long/Short Momentum Basket',
        oneLiner: 'Pairs equal-notional Long Strongest + Short Weakest Perp contracts scored by risk-adjusted momentum, L2 support, and funding crowding.',
        example: `Neutralizes BTC market swings while harvesting cross-coin dispersion that easily beats VIP0 fees.`,
        prepAndParams: `• Pure <strong>USDT Perp margin</strong>; Min Net Edge <strong>8.0 bps</strong>; Depth <strong>L2 Top-20</strong>.`,
        pitfalls: `• Verified automatically against live 15m post-fee orderbook markouts.`
    },
    quant_obi_reversal: {
        title: 'Quant Microstructure OBI & Z-Score Reversal',
        oneLiner: 'Captures Z-Score >= 2.15 short-term extremes confirmed by L2 Top-10 liquidity absorption.',
        example: `Enters mean-reversion Perp trades after sharp spikes when orderbook imbalance flips >= 24%.`,
        prepAndParams: `• Pure <strong>USDT Perp margin</strong>; Min Net Edge <strong>6.0 bps</strong>; Depth <strong>L2 Top-20</strong>.`,
        pitfalls: `• Mandatory OBI + Microprice confirmation blocks catching unabsorbed crashes.`
    },
    quant_vol_breakout: {
        title: 'Quant 15m Volatility Breakout & Consensus CTA',
        oneLiner: 'Enters directional Perp trends on 15m channel breakouts confirmed by 2x volatility thrust and uncrowded funding.',
        example: `Targets multi-tens-of-bps trend bursts where VIP0 fees are a minor fraction of gross edge.`,
        prepAndParams: `• Pure <strong>USDT Perp margin</strong>; Min Net Edge <strong>8.0 bps</strong>; Depth <strong>L2 Top-20</strong>.`,
        pitfalls: `• Combine with market-neutral carry strategies for smooth portfolio equity.`
    },
    quant_ml_gbdt: {
        title: 'Quant Self-Evolving Histogram GBDT (Zero-Touch Auto-ML)',
        oneLiner: 'Pure-Rust streaming trainer fits dual Long/Short Histogram GBDT forests on 17 microstructure features and hot-loads models only after passing Purged Walk-Forward OOS gates.',
        example: `Enforces 70% Train -> 15m Embargo -> 30% Blind OOS validation; automatically rejects models with negative post-fee OOS edge.`,
        prepAndParams: `• Zero Python dependencies (&lt;15 MB RAM); automatic 6-hour rolling retrain.`,
        pitfalls: `• Stays silent until blind OOS net edge clears +0.50 bps.`
    },
    quant_hl_cascade: {
        title: 'Hyperliquid On-Chain OI Liquidation Cascade & Crowding Reversal',
        oneLiner: 'Uses Hyperliquid L1 transparent Open Interest, Oracle Premium, and 1-hour funding rates to capture post-liquidation exhaustion bounces and crowded-leverage unwinds.',
        example: `Triggers when 1m OI drops >=0.60% alongside >=16 bps price spikes and L2 Top-5 orderbook absorption, normalized across USDC/USDT live FX.`,
        prepAndParams: `• Hyperliquid <strong>USDC Perp margin</strong>; Min Net Edge <strong>6.0 bps</strong>; Depth <strong>L2 Top-20</strong>.`,
        pitfalls: `• Requires verified OI flush + L2 OBI absorption before entry.`
    }
};

const STRATEGY_DEPLOY_SPECS = {
    spatial_taker_taker: {
        badge: '极速拼延迟 · 双边吃单',
        prereq: '• <strong>账户与底仓</strong>：至少 2 家交易所开通现货交易 API（<strong>严禁勾选提币权限</strong>），且两边必须各预留 <strong>50% USDT + 50% 目标现货</strong>（可配合【现货底仓保值对冲】开 1x 空单防币价下跌）。<br/>• <strong>费率硬门槛</strong>：双边吃单付 2 份 Taker 费，散户默认费率（双边共 20 bps）几乎无利可图；<strong>必须开启 BNB/OKB 抵扣（降至 ≤ 7.5 bps/边）或具备 VIP1+ / 零费率币对</strong>。',
        latency: '• <strong>推荐延迟</strong>：Worker 到主所 <strong>≤ 5 ms</strong>、辅所 <strong>≤ 20 ms</strong>（强烈建议绑定 <strong>东京 ap-northeast-1</strong> 节点贴近币安）。<br/>• <strong>高延迟后果</strong>：若延迟 <strong>&gt; 30~50 ms</strong>，订单在途时盘口易被同行抢空，导致第 1 腿成交、第 2 腿撤单并频繁触发<strong>自动平仓回滚</strong>，虽无裸敞口但会磨损手续费；<strong>家用宽带（&gt;80 ms）不建议实盘开启</strong>。',
        minCapital: '• <strong>单笔硬下限</strong>：交易所限制约 $10，考虑步长截断与回滚余量<strong>单笔建议 ≥ $50</strong>。<br/>• <strong>建议启动总资金</strong>：<strong>≥ $2,000</strong>（如两家所各放 $500 U + $500 等值主流币）；主力舒适规模 <strong>$10,000 ~ $100,000</strong>。',
        defaultCfg: '• <strong>系统默认参数</strong>：币对 <code>BTC / ETH / SOL</code> ｜ 深度 <strong>一档 BBO</strong> ｜ 最低净利 <strong>4.2 bps</strong>（已扣双边手续费） ｜ 单笔 <strong>$1,500</strong> ｜ 滑点缓冲 <strong>1.0 bps</strong>。<br/>• <strong>调参建议</strong>：首次上线先选「小额验证 ($250 上限)」；若跑挂单较薄的山寨币，务必改为 <strong>20 档深度</strong>并将最低净利调至 <strong>6 ~ 8 bps</strong>。'
    },
    spatial_maker_taker: {
        badge: '高频高性价比 · 省一半手续费',
        prereq: '• <strong>账户分工</strong>：<strong>挂单腿（Maker）</strong>放在 Maker 费率最低甚至有负费率返佣的平台（如 Bybit / OKX，0 ~ 2 bps）；<strong>对冲腿（Taker）</strong>放在深度最厚的定价主所（币安）。<br/>• <strong>底仓要求</strong>：做现货需双所预留 <strong>USDT + 对应币</strong>；若做双永续合约跨所基差，两边只需放纯 <strong>USDT 保证金</strong>。',
        latency: '• <strong>推荐延迟</strong>：到<strong>挂单所机房 ≤ 3~8 ms</strong>（挂 Bybit 绑<strong>新加坡节点</strong>，挂欧易绑<strong>香港节点</strong>），到对冲主所 ≤ 25 ms。<br/>• <strong>高延迟后果</strong>：最怕<strong>“撤单慢半拍”</strong>——主所暴跌时若撤单延迟 <strong>&gt; 30 ms</strong>，旧挂单易被毒流砸穿，转身去主所对冲时价格已跌，产生逆向选择滑点。',
        minCapital: '• <strong>单笔硬下限</strong>：<strong>≥ $50</strong>（防止挂单部分成交后，去对冲所补货金额低于交易所 $10 最小门槛）。<br/>• <strong>建议启动总资金</strong>：<strong>≥ $1,500</strong>（双所各 $750 等值资产）；舒适运行规模 <strong>$5,000 ~ $50,000</strong>。',
        defaultCfg: '• <strong>系统默认参数</strong>：默认处于<strong>「模拟试跑（不真下单）」</strong> ｜ 币对 <code>ARB / SOL</code> ｜ 深度 <strong>20 档 (L2Top20)</strong> ｜ 最低净利 <strong>2.5 bps</strong> ｜ 单笔 <strong>$800</strong> ｜ 挂单超时重挂 <strong>2200 ms</strong>。<br/>• <strong>调参建议</strong>：先在观测端确认 <strong>50ms 信号存活率 ≥ 85%</strong> 再切实盘；单笔不宜超过盘口前 3 档挂单量的 30%。'
    },
    derivatives_funding_lifecycle: {
        badge: '新手首选 · 大资金稳健吃息',
        prereq: '• <strong>账户强烈建议</strong>：优先开启欧易（OKX）或 Bybit 的<strong>「统一交易账户 (UTA)」</strong>——买进的现货可直接折算 85%~98% 共享保证金给永续空单兜底，抗暴涨插针能力翻倍。<br/>• <strong>底仓要求</strong>：<strong>极简！只需在单家交易所放纯 USDT</strong>，无需提前买币，无需跨所转钱。',
        latency: '• <strong>推荐延迟</strong>：<strong>≤ 100~150 ms 即可稳定运行</strong>（对延迟最不敏感的模型，普通云服务器均可跑，默认绑<strong>香港节点</strong>）。<br/>• <strong>高延迟后果</strong>：持仓周期为 8 小时至数周，建仓慢几十毫秒几乎不影响吃息收益；仅需保持连接稳定以确保极端暴涨 <strong>&lt;15% 强平距离自动减仓保护</strong>及时触发。',
        minCapital: '• <strong>单笔硬下限</strong>：<strong>≥ $100</strong>（即 $50 买现货 + $50 开 1x 空单，满足主流合约最小张数）。<br/>• <strong>建议启动总资金</strong>：<strong>≥ $1,000 纯 USDT</strong> 即可跑通；<strong>资金容量上限最高（$10,000 ~ $500,000+）</strong>，大资金自动走 TWAP 分批建仓。',
        defaultCfg: '• <strong>系统默认参数</strong>：币对 <code>ETH / SOL</code> ｜ 深度 <strong>5 档 (L2Top5)</strong> ｜ 建仓门槛 <strong>≥ 2.5 bps/8h（年化 ≥ 25% APR）</strong> ｜ 自动退场线 <strong>&lt; 5.0% APR</strong> ｜ 最长回本周期 <strong>2.5 天</strong> ｜ 单笔 <strong>$2,000</strong>（TWAP 切片 $1,000）。<br/>• <strong>调参建议</strong>：合约有效杠杆务必保持在 <strong>1x ~ 2x</strong>，切勿贪高杠杆导致牛市频繁触发保护减仓。'
    },
    auto_graph_triangular: {
        badge: '单所纯 U 闭环 · 极度拼同机房速度',
        prereq: '• <strong>交易所与币对</strong>：必须选交叉计价盘（如 <code>ETH/BTC</code>、<code>SOL/BTC</code>）深度最好的交易所——<strong>首选币安（Binance）</strong>。<br/>• <strong>费率生命线</strong>：转一圈连交 <strong>3 次手续费</strong>！<strong>必须开启 BNB 手续费 75 折抵扣（账户常备 $20~$50 BNB 别断粮）</strong>或具备 VIP 低费率，否则三腿手续费高达 30 bps 极难成交。',
        latency: '• <strong>推荐延迟</strong>：<strong>极度严苛，强烈要求 ≤ 2~5 ms</strong>（必须部署在币安同区机房 <strong>东京 ap-northeast-1</strong>）。<br/>• <strong>高延迟后果</strong>：第 2 腿交叉盘挂单薄，若延迟 <strong>&gt; 15~20 ms</strong>，往往第 1 腿刚买完 BTC，第 2 腿折扣价已被抢光，系统被迫市价卖回 USDT 退出，频繁产生几美分滑点磨损。',
        minCapital: '• <strong>单笔硬下限</strong>：<strong>≥ $80 ~ $100</strong>（确保连乘 3 次步长取整后每条腿均高于交易所 $10 最小下单额）。<br/>• <strong>建议启动总资金</strong>：<strong>≥ $800 纯 USDT</strong>；注意<strong>单笔有上限（建议 ≤ $2,000）</strong>，交叉盘较薄，单笔太大自身滑点会吃光利润。',
        defaultCfg: '• <strong>系统默认参数</strong>：自动发现 <code>USDT-BTC-ETH / SOL</code> 等闭环 ｜ 深度 <strong>5 档 (L2Top5)</strong> ｜ 扣完 3 腿费后最低净利 <strong>3.5 bps</strong> ｜ 单笔 <strong>$1,200</strong>。<br/>• <strong>调参建议</strong>：若服务器延迟 &gt; 10 ms，请把最低净利调高至 <strong>6 ~ 8 bps</strong> 宁缺毋滥，并定期用「碎币归集」清理尾数。'
    },
    vip_volume_rebalance_assist: {
        badge: '运维辅助工具 · 默认按需开启',
        prereq: '• <strong>开启前提</strong>：当你跑跨所搬砖导致<strong>一边币卖空、另一边 U 花光（库存偏斜 &gt; 65%）</strong>，或距离交易所下一档 VIP 30 天交易量只差临门一脚时临时开启。<br/>• <strong>账户要求</strong>：两家交易所均已有现货底仓与 USDT，且建议开启平台币手续费抵扣。',
        latency: '• <strong>推荐延迟</strong>：<strong>≤ 15 ~ 25 ms</strong>（中等要求，东京/香港/新加坡节点均可）。<br/>• <strong>高延迟后果</strong>：若延迟 <strong>&gt; 50 ms</strong>，原本算好“刚好覆盖双边手续费打平”的搬仓单，第 2 腿可能滑点 1~2 bps 变成微亏几美分（虽通常仍比链上提币费便宜）。',
        minCapital: '• <strong>单笔硬下限</strong>：<strong>≥ $100</strong>。<br/>• <strong>建议适用总资金</strong>：跨所总资产 <strong>≥ $3,000</strong> 时价值明显（小资金偶发直接走 Arbitrum / Solana 链上提币仅几美分，无需开此策略）。',
        defaultCfg: '• <strong>系统默认参数</strong>：默认状态<strong>「已暂停」</strong> ｜ 最低净利要求 <strong>0.2 ~ 0.5 bps（严格保本红线，绝不亏手续费硬刷）</strong> ｜ 单笔切片 <strong>$500 ~ $1,500</strong> ｜ 深度 <strong>5 档</strong>。<br/>• <strong>调参建议</strong>：两边仓位恢复 45%~55% 平衡后建议手动暂停，将 API 下单限频配额留给主力赚钱策略。'
    },
    dislocation_wick_sniper: {
        badge: '黑天鹅捕手 · 单笔高暴利低频狙击',
        prereq: '• <strong>三所联动硬前提（缺一不可）</strong>：<br/>1) <strong>双大所铁锚在线</strong>：必须同时接入<strong>币安 + 欧易</strong>实时行情作公允价标尺（两所分歧 ≤ 25 bps 才放行）；<br/>2) <strong>目标所抄底弹药</strong>：在易插针的薄盘交易所备好 <strong>USDT</strong>，且该币种<strong>充提状态必须正常开放</strong>；<br/>3) <strong>主所对冲保证金</strong>：在<strong>币安永续合约账户</strong>备足 USDT 保证金，用于同毫秒开 1x 空单锁死下跌风险。',
        latency: '• <strong>推荐延迟</strong>：到目标狙击所 <strong>≤ 5~15 ms</strong>（如狙击 Bybit 绑<strong>新加坡节点</strong>），到币安合约网关 <strong>≤ 25 ms</strong>。<br/>• <strong>高延迟后果</strong>：爆仓大针在针尖停留仅 <strong>100 ~ 800 ms</strong>。延迟 <strong>&gt; 50 ms</strong> 会导致 IOC 抄底单到达时针尖已被吃光（安静撤单不亏钱，但抢不到肉）；对冲腿也必须低延迟秒锁空单。',
        minCapital: '• <strong>单笔硬下限</strong>：<strong>≥ $50</strong>。<br/>• <strong>建议启动总资金</strong>：<strong>≥ $2,000</strong>（如目标所放 $1,000 U 接针 + 币安合约放 $1,000 U 保证金）；单笔建议控制在 <strong>$500 ~ $1,500</strong>，针尖挂单薄，单笔适中才能一口吃满不滑点。',
        defaultCfg: '• <strong>系统默认参数</strong>：币对 <code>SOL / ETH / ARB</code> ｜ 深度 <strong>必须 20 档 (L2Top20)</strong> ｜ 脱锚触发带 <strong>160 ~ 1200 bps（偏离 1.6% ~ 12% 才出手，&gt;12% 防暴雷自动熔断）</strong> ｜ 单笔 <strong>$800</strong> ｜ 强制开启<strong>币安 1x 永续对冲锁仓</strong>。<br/>• <strong>调参建议</strong>：严禁把触发线调低到 80 bps 以下，也<strong>绝不要关闭大所合约对冲开关</strong>裸接飞刀！'
    },
    perp_spatial_taker: {
        badge: '高频免囤币 · 手续费立省 60%',
        prereq: '• <strong>账户准备</strong>：2~5 家交易所开通永续合约交易，仅需备好 <strong>纯 USDT 保证金</strong>，无需购买任何山寨币现货库存。',
        latency: '• <strong>推荐延迟</strong>：到各交易所合约网关 <strong>≤ 15~25 ms</strong>（新加坡或东京节点最佳）。',
        minCapital: '• <strong>建议启动总资金</strong>：<strong>≥ $1,000 纯 USDT</strong>（每所 $300~$500 U 即可多币种并发扫描）。',
        defaultCfg: '• <strong>推荐参数</strong>：24+ 活跃多所币对 ｜ 深度 <strong>5 档 (L2Top5)</strong> ｜ 最低净利 <strong>1.8 ~ 2.5 bps</strong> ｜ 单笔 <strong>$800</strong>。'
    },
    perp_basis_mean_reversion: {
        badge: '量化统计套利 · Z-Score 脉冲捕捉',
        prereq: '• <strong>账户准备</strong>：2~5 家交易所合约账户备好 <strong>纯 USDT</strong>，自动采样 48 点滚动基线。',
        latency: '• <strong>推荐延迟</strong>：<strong>≤ 25~40 ms</strong>（统计回归窗口通常持续数秒至数分钟）。',
        minCapital: '• <strong>建议启动总资金</strong>：<strong>≥ $1,000 纯 USDT</strong>。',
        defaultCfg: '• <strong>推荐参数</strong>：触发阈值 <strong>Z-Score ≥ 2.2</strong> ｜ 最低回归净利 <strong>2.0 bps</strong> ｜ 深度 <strong>5 档</strong>。'
    },
    cross_perp_funding_arb: {
        badge: '全天候吃息王牌 · 熊市震荡市通吃',
        prereq: '• <strong>账户准备</strong>：2~5 家交易所合约账户备好 <strong>纯 USDT</strong>（一线所与二线所混搭费率劈叉最多）。',
        latency: '• <strong>推荐延迟</strong>：<strong>≤ 100 ms 即可</strong>，8 小时结算周期对毫秒延迟不敏感。',
        minCapital: '• <strong>建议启动总资金</strong>：<strong>≥ $1,000 纯 USDT</strong>，资金容量极高。',
        defaultCfg: '• <strong>推荐参数</strong>：费率差门槛 <strong>≥ 1.5~2.0 bps/8h（年化 ≥ 16%~22% APR）</strong> ｜ 回本周期 <strong>≤ 2.0 天</strong>。'
    },
    stablecoin_bridge_fx: {
        badge: '低摩擦单所闭环 · 稳定币免佣红利',
        prereq: '• <strong>账户准备</strong>：币安 / OKX / Bybit 单所现货账户备好 <strong>纯 USDT</strong>，确保同时订阅 <code>USDC/USDT</code>、<code>FDUSD/USDT</code> 与对应计价盘。',
        latency: '• <strong>推荐延迟</strong>：<strong>≤ 5~15 ms</strong>（同机房捕捉稳定币计价盘滞后）。',
        minCapital: '• <strong>建议启动总资金</strong>：<strong>≥ $800 纯 USDT</strong>。',
        defaultCfg: '• <strong>推荐参数</strong>：深度 <strong>5 档 (L2Top5)</strong> ｜ 最低净利 <strong>1.0 ~ 1.5 bps</strong> ｜ 单笔 <strong>$1,000</strong>。'
    },
    quant_xs_momentum: {
        badge: '市场中性量化 · 无视 VIP0 手续费',
        prereq: '• 永续合约账户放 <strong>纯 USDT</strong>，自动跨 24+ 币种截面打分并采集列式特征。',
        latency: '• <strong>推荐延迟</strong>：<strong>≤ 50~100 ms</strong>。',
        minCapital: '• <strong>建议资金</strong>：<strong>≥ $1,000 USDT</strong>。',
        defaultCfg: '• <strong>参数</strong>：深度 <strong>20 档</strong> ｜ 最低净利 <strong>8.0 bps</strong>。'
    },
    quant_obi_reversal: {
        badge: '微观盘口量化 · 5分钟超调回归',
        prereq: '• 永续合约账户放 <strong>纯 USDT</strong>，基于实时 20 档盘口失衡度。',
        latency: '• <strong>推荐延迟</strong>：<strong>≤ 15~35 ms</strong>。',
        minCapital: '• <strong>建议资金</strong>：<strong>≥ $800 USDT</strong>。',
        defaultCfg: '• <strong>参数</strong>：Z-Score <strong>≥ 2.15</strong> + OBI10 <strong>≥ 0.24</strong> ｜ 最低净利 <strong>6.0 bps</strong>。'
    },
    quant_vol_breakout: {
        badge: '趋势突破 CTA · 高盈亏比波段',
        prereq: '• 永续合约账户放 <strong>纯 USDT</strong>，无需 VIP 费率优惠。',
        latency: '• <strong>推荐延迟</strong>：<strong>≤ 30~60 ms</strong>。',
        minCapital: '• <strong>建议资金</strong>：<strong>≥ $800 USDT</strong>。',
        defaultCfg: '• <strong>参数</strong>：15m 通道突破 + 2x 波动率扩张 ｜ 最低净利 <strong>8.0 bps</strong>。'
    },
    quant_ml_gbdt: {
        badge: '纯 Rust 自进化 ML · 样本外门禁',
        prereq: '• 后台自动采样、训练、样本外盲测并热更新，零人工干预。',
        latency: '• <strong>推荐延迟</strong>：<strong>≤ 30~60 ms</strong>。',
        minCapital: '• <strong>建议资金</strong>：<strong>≥ $800 USDT</strong>。',
        defaultCfg: '• <strong>参数</strong>：≥1,200 条首训 ｜ 15m 隔离带 ｜ 样本外净利 <strong>≥ +0.50 bps</strong> 上线。'
    },
    quant_hl_cascade: {
        badge: '链上透明 OI · 强平瀑布捕手',
        prereq: '• Hyperliquid 账户配置 EIP-712 Agent 交易子私钥（Maker 1.5 bps / Taker 4.5 bps）。',
        latency: '• <strong>推荐延迟</strong>：<strong>≤ 15~35 ms</strong>（东京节点最佳）。',
        minCapital: '• <strong>建议资金</strong>：<strong>≥ $800 USDC</strong>。',
        defaultCfg: '• <strong>参数</strong>：1m 链上 OI 骤降 <strong>≥ 0.60%</strong> + L2 吸收 ｜ 最低净利 <strong>6.0 bps</strong>。'
    }
};

const STRATEGY_DEPLOY_SPECS_EN = {
    spatial_taker_taker: {
        badge: 'Ultra-Low-Latency · Dual IOC Taker',
        prereq: '• <strong>Accounts & Inventory</strong>: Spot trading API keys on ≥2 exchanges (<strong>NEVER enable withdrawal permission</strong>), pre-funded with <strong>50% USDT + 50% Base Coin on BOTH venues</strong> (use [Spot Inventory Hedge] 1x short to neutralize coin price drops).<br/>• <strong>Fee Prerequisite</strong>: Pays 2 Taker fees. Retail 10+10=20 bps fees erase most edges — <strong>enable BNB/OKB fee discount (≤7.5 bps/leg) or VIP1+ / zero-fee pairs</strong>.',
        latency: '• <strong>Target RTT</strong>: <strong>≤ 5 ms</strong> to primary exchange, <strong>≤ 20 ms</strong> to secondary (colocate on <strong>Tokyo ap-northeast-1</strong> near Binance).<br/>• <strong>High-Latency Impact</strong>: At <strong>&gt; 30~50 ms</strong>, quotes get picked off in-flight, causing Leg-2 IOC misses and frequent <strong>single-leg auto-rollbacks</strong> (eroding fees). <strong>Do NOT run live over home broadband (&gt;80 ms)</strong>.',
        minCapital: '• <strong>Per-Order Hard Floor</strong>: Exchange minNotional is ~$10; keep <strong>≥ $50/order</strong> so lot-step rounding and emergency unwinds never hit min-notional rejections.<br/>• <strong>Recommended Total Capital</strong>: <strong>≥ $2,000</strong> ($500 USDT + $500 Coin per venue); optimal scale <strong>$10,000 ~ $100,000</strong>.',
        defaultCfg: '• <strong>System Defaults</strong>: Pairs <code>BTC / ETH / SOL</code> ｜ Depth <strong>1-Level BBO</strong> ｜ Min Net Edge <strong>4.2 bps</strong> (post-fee) ｜ Order Size <strong>$1,500</strong> ｜ Slippage Buffer <strong>1.0 bps</strong>.<br/>• <strong>Tuning Tip</strong>: Start in <code>CanaryLive ($250 cap)</code>; for thinner altcoins switch depth to <strong>L2 Top-20</strong> and raise min net edge to <strong>6 ~ 8 bps</strong>.'
    },
    spatial_maker_taker: {
        badge: 'Best Fee Efficiency · Cuts Taker Fees by 50%+',
        prereq: '• <strong>Venue Pairing</strong>: Place the passive <strong>Maker leg</strong> on your lowest-fee / rebate exchange (Bybit / OKX UTA, 0~2 bps Maker) and the <strong>Taker hedge leg</strong> on the deepest price-discovery exchange (Binance).<br/>• <strong>Inventory</strong>: Spot mode requires <strong>USDT + Coin</strong> on both venues; Perp Cross-Basis mode only needs <strong>USDT margin</strong>.',
        latency: '• <strong>Target RTT</strong>: <strong>≤ 3~8 ms</strong> to the Maker venue (bind <strong>Singapore node</strong> for Bybit, <strong>Hong Kong node</strong> for OKX) and ≤ 25 ms to the Taker hedge venue.<br/>• <strong>High-Latency Impact</strong>: Slow cancels (<strong>&gt; 30 ms</strong>) suffer <strong>adverse selection</strong> — toxic sweeps fill your stale quote during sudden BTC jumps before cancel arrives.',
        minCapital: '• <strong>Per-Order Hard Floor</strong>: <strong>≥ $50</strong> (ensures partial Maker fills still exceed the hedge venue $10 minimum notional).<br/>• <strong>Recommended Total Capital</strong>: <strong>≥ $1,500</strong> ($750 per venue); sweet spot <strong>$5,000 ~ $50,000</strong>.',
        defaultCfg: '• <strong>System Defaults</strong>: Stage <strong>ShadowPaper (zero real orders)</strong> ｜ Pairs <code>ARB / SOL</code> ｜ Depth <strong>L2 Top-20</strong> ｜ Min Net Edge <strong>2.5 bps</strong> ｜ Order Size <strong>$800</strong> ｜ Quote Refresh <strong>2,200 ms</strong>.<br/>• <strong>Tuning Tip</strong>: Verify <strong>50ms Alpha Survival ≥ 85%</strong> in Shadow mode before promoting to CanaryLive -> ProductionLive.'
    },
    derivatives_funding_lifecycle: {
        badge: 'Beginner-Friendly · Highest Capital Capacity',
        prereq: '• <strong>Account Mode (Crucial)</strong>: Use OKX or Bybit <strong>Unified Trading Account (UTA / Portfolio Margin)</strong> so purchased Spot collateral backs your 1x Perp Short with 85%~98% margin weight, doubling rally resilience.<br/>• <strong>Inventory</strong>: <strong>Pure USDT on a SINGLE exchange</strong> — zero pre-bought coins and zero cross-exchange transfers.',
        latency: '• <strong>Target RTT</strong>: <strong>≤ 100~150 ms is plenty</strong> (least latency-sensitive strategy; runs reliably on standard cloud VMs, defaulting to <strong>Hong Kong node</strong>).<br/>• <strong>High-Latency Impact</strong>: Holding periods span 8h to weeks, so 50ms entry lag is negligible; just maintain stable connectivity for the <strong>&lt;15% liquidation auto-deleverage shield</strong>.',
        minCapital: '• <strong>Per-Order Hard Floor</strong>: <strong>≥ $100</strong> ($50 Spot + $50 1x Perp Short to satisfy minimum contract multipliers).<br/>• <strong>Recommended Total Capital</strong>: <strong>≥ $1,000 pure USDT</strong>; scales cleanly to <strong>$10,000 ~ $500,000+</strong> via automated TWAP entry slicing.',
        defaultCfg: '• <strong>System Defaults</strong>: Pairs <code>ETH / SOL</code> ｜ Depth <strong>L2 Top-5</strong> ｜ Entry Floor <strong>≥ 2.5 bps/8h (≥ 25% APR)</strong> ｜ Auto-Exit <strong>&lt; 5.0% APR</strong> ｜ Max Breakeven <strong>2.5 days</strong> ｜ Tranche <strong>$2,000</strong> ($1,000 TWAP slice).<br/>• <strong>Tuning Tip</strong>: Keep effective Perp leverage at <strong>1x ~ 2x</strong> to survive sharp bull-market squeezes without premature deleveraging.'
    },
    auto_graph_triangular: {
        badge: 'Single-Venue Pure USDT · Extreme Colocation Speed',
        prereq: '• <strong>Exchange Choice</strong>: Requires deep cross-quote orderbooks (<code>ETH/BTC</code>, <code>SOL/BTC</code>, <code>SOL/ETH</code>) — <strong>Binance is strongly recommended</strong>.<br/>• <strong>Fee Lifeline</strong>: Pays <strong>3 Taker fees per cycle</strong>! <strong>Must enable 25% BNB fee discount (keep $20~$50 BNB buffer)</strong> or hold VIP tiers; otherwise 30 bps triple-leg fees block 90% of cycles.',
        latency: '• <strong>Target RTT</strong>: <strong>Strictly ≤ 2~5 ms</strong> (must run on <strong>Tokyo AWS ap-northeast-1</strong> adjacent to Binance matching engines).<br/>• <strong>High-Latency Impact</strong>: Cross-pair books (Leg 2) are thin; at <strong>&gt; 15~20 ms</strong>, Leg 2 often vanishes after Leg 1 fills, forcing an immediate scratch exit back to USDT with minor slippage.',
        minCapital: '• <strong>Per-Order Hard Floor</strong>: <strong>≥ $80 ~ $100</strong> (guarantees all 3 quantized legs clear the ~$10 exchange minNotional).<br/>• <strong>Recommended Total Capital</strong>: <strong>≥ $800 pure USDT</strong>; <strong>cap single orders at ≤ $2,000</strong> because cross-pair books slip quickly on oversized clips.',
        defaultCfg: '• <strong>System Defaults</strong>: Auto-discovers <code>USDT-BTC-ETH / SOL</code> cycles ｜ Depth <strong>L2 Top-5</strong> ｜ Min Net Profit <strong>3.5 bps</strong> (after all 3 fees) ｜ Order Size <strong>$1,200</strong>.<br/>• <strong>Tuning Tip</strong>: If RTT &gt; 10 ms, raise min net profit to <strong>6 ~ 8 bps</strong> and periodically click [Sweep Dust to USDT].'
    },
    vip_volume_rebalance_assist: {
        badge: 'Operational Utility · Enable On-Demand Only',
        prereq: '• <strong>When to Enable</strong>: Turn on temporarily when spatial trading leaves <strong>one venue out of Coin and the other out of USDT (skew &gt; 65%)</strong>, or when pushing 30-day volume toward the next VIP fee tier.<br/>• <strong>Accounts</strong>: Spot accounts on ≥2 venues with platform-token fee discounts enabled.',
        latency: '• <strong>Target RTT</strong>: <strong>≤ 15 ~ 25 ms</strong> (moderate; Tokyo, HK, or SG worker nodes all perform well).<br/>• <strong>High-Latency Impact</strong>: At <strong>&gt; 50 ms</strong>, a break-even (+0.2 bps) rebalance clip may slip 1~2 bps on Leg 2 (costing a few cents, though still cheaper than L1 withdrawal gas).',
        minCapital: '• <strong>Per-Order Hard Floor</strong>: <strong>≥ $100</strong>.<br/>• <strong>Recommended Portfolio Size</strong>: <strong>≥ $3,000</strong> total cross-venue inventory (smaller accounts can simply withdraw via Arbitrum/Solana for pennies).',
        defaultCfg: '• <strong>System Defaults</strong>: Default state <strong>Paused</strong> ｜ Min Net Edge <strong>0.2 ~ 0.5 bps (strict zero-loss floor)</strong> ｜ Clip Size <strong>$500 ~ $1,500</strong> ｜ Depth <strong>L2 Top-5</strong>.<br/>• <strong>Tuning Tip</strong>: Pause again once inventory returns to 45%~55% balance so API rate-limit quotas stay reserved for high-edge strategies.'
    },
    dislocation_wick_sniper: {
        badge: 'Flash-Wick Predator · High-Edge Event Sniper',
        prereq: '• <strong>3-Venue Triangle Prerequisite (All Mandatory)</strong>:<br/>1) <strong>Dual Primary Anchors Live</strong>: <strong>Binance + OKX</strong> feeds must both be online and agreeing within <strong>≤ 25 bps</strong>;<br/>2) <strong>Target Venue Ammo</strong>: Pre-fund <strong>USDT</strong> on thinner target exchanges, with <strong>deposits/withdrawals verified OPEN</strong>;<br/>3) <strong>Primary Perp Margin</strong>: Hold <strong>USDT Perp collateral on Binance</strong> to open the 1x short hedge on millisecond zero.',
        latency: '• <strong>Target RTT</strong>: <strong>≤ 5~15 ms</strong> to target thin exchange (e.g. <strong>Singapore node</strong> for Bybit) and <strong>≤ 25 ms</strong> to Binance Futures.<br/>• <strong>High-Latency Impact</strong>: Liquidation wicks last <strong>100 ~ 800 ms</strong>. Above <strong>50 ms</strong>, your IOC buy simply arrives late and cancels harmlessly (missed profit), while fast hedge latency is vital to lock Beta immediately.',
        minCapital: '• <strong>Per-Order Hard Floor</strong>: <strong>≥ $50</strong>.<br/>• <strong>Recommended Total Capital</strong>: <strong>≥ $2,000</strong> ($1,000 USDT on target venue + $1,000 USDT Perp margin on Binance); keep single snipes at <strong>$500 ~ $1,500</strong> to sweep thin wick tips cleanly.',
        defaultCfg: '• <strong>System Defaults</strong>: Pairs <code>SOL / ETH / ARB</code> ｜ Depth <strong>Mandatory L2 Top-20</strong> ｜ Trigger Band <strong>160 ~ 1,200 bps (1.6% ~ 12.0%; &gt;12% auto-vetoed as exploit/insolvency)</strong> ｜ Order Size <strong>$800</strong> ｜ <strong>1x Anchor Perp Hedge = ON</strong>.<br/>• <strong>Tuning Tip</strong>: Never lower trigger below 80 bps and <strong>never disable 1x Anchor Perp Hedging</strong>!'
    },
    perp_spatial_taker: {
        badge: 'Zero Coin Inventory · 60% Lower Fees',
        prereq: '• Pure <strong>USDT Perp margin</strong> across ≥2 exchanges; zero Spot inventory needed.',
        latency: '• <strong>Target RTT</strong>: <strong>≤ 15~25 ms</strong> to Perp gateways.',
        minCapital: '• <strong>Recommended Capital</strong>: <strong>≥ $1,000 USDT</strong> across venues.',
        defaultCfg: '• <strong>Defaults</strong>: 24+ active multi-venue pairs ｜ Depth <strong>L2 Top-5</strong> ｜ Min Net Edge <strong>1.8 ~ 2.5 bps</strong>.'
    },
    perp_basis_mean_reversion: {
        badge: 'Statistical Arb · Z-Score >= 2.2',
        prereq: '• Pure <strong>USDT Perp margin</strong> across ≥2 exchanges.',
        latency: '• <strong>Target RTT</strong>: <strong>≤ 25~40 ms</strong>.',
        minCapital: '• <strong>Recommended Capital</strong>: <strong>≥ $1,000 USDT</strong>.',
        defaultCfg: '• <strong>Defaults</strong>: Rolling 48-sample baseline ｜ Z-Score <strong>≥ 2.2</strong> ｜ Min Net Edge <strong>2.0 bps</strong>.'
    },
    cross_perp_funding_arb: {
        badge: 'All-Weather Yield · Dual-Leg Carry',
        prereq: '• Pure <strong>USDT Perp margin</strong> across Tier-1 + Tier-2 venues.',
        latency: '• <strong>Target RTT</strong>: <strong>≤ 100 ms</strong> (8h funding horizon).',
        minCapital: '• <strong>Recommended Capital</strong>: <strong>≥ $1,000 USDT</strong>.',
        defaultCfg: '• <strong>Defaults</strong>: Net Diff <strong>≥ 1.5~2.0 bps/8h (≥ 16%~22% APR)</strong> ｜ Breakeven <strong>≤ 2.0 days</strong>.'
    },
    stablecoin_bridge_fx: {
        badge: 'Low-Friction Single-Venue · 0~1 bps FX Leg',
        prereq: '• Pure <strong>USDT Spot</strong> on Binance / OKX / Bybit with USDC & FDUSD pairs subscribed.',
        latency: '• <strong>Target RTT</strong>: <strong>≤ 5~15 ms</strong>.',
        minCapital: '• <strong>Recommended Capital</strong>: <strong>≥ $800 USDT</strong>.',
        defaultCfg: '• <strong>Defaults</strong>: Depth <strong>L2 Top-5</strong> ｜ Min Net Profit <strong>1.0 ~ 1.5 bps</strong>.'
    },
    quant_xs_momentum: {
        badge: 'Market-Neutral Quant · VIP0 Friendly',
        prereq: '• Pure <strong>USDT Perp margin</strong> across active pairs.',
        latency: '• <strong>Target RTT</strong>: <strong>≤ 50~100 ms</strong>.',
        minCapital: '• <strong>Recommended Capital</strong>: <strong>≥ $1,000 USDT</strong>.',
        defaultCfg: '• <strong>Defaults</strong>: Depth <strong>L2 Top-20</strong> ｜ Min Net Edge <strong>8.0 bps</strong>.'
    },
    quant_obi_reversal: {
        badge: 'Microstructure Quant · OBI + Z-Score',
        prereq: '• Pure <strong>USDT Perp margin</strong> with L2 Top-20 depth.',
        latency: '• <strong>Target RTT</strong>: <strong>≤ 15~35 ms</strong>.',
        minCapital: '• <strong>Recommended Capital</strong>: <strong>≥ $800 USDT</strong>.',
        defaultCfg: '• <strong>Defaults</strong>: Z-Score <strong>≥ 2.15</strong> + OBI10 <strong>≥ 0.24</strong> ｜ Min Net Edge <strong>6.0 bps</strong>.'
    },
    quant_vol_breakout: {
        badge: 'Directional CTA · High Reward/Risk',
        prereq: '• Pure <strong>USDT Perp margin</strong>.',
        latency: '• <strong>Target RTT</strong>: <strong>≤ 30~60 ms</strong>.',
        minCapital: '• <strong>Recommended Capital</strong>: <strong>≥ $800 USDT</strong>.',
        defaultCfg: '• <strong>Defaults</strong>: 15m Channel Breakout ｜ Min Net Edge <strong>8.0 bps</strong>.'
    },
    quant_ml_gbdt: {
        badge: 'Self-Evolving GBDT · Purged OOS Gate',
        prereq: '• Zero-touch pure-Rust background training (&lt;15 MB RAM).',
        latency: '• <strong>Target RTT</strong>: <strong>≤ 30~60 ms</strong>.',
        minCapital: '• <strong>Recommended Capital</strong>: <strong>≥ $800 USDT</strong>.',
        defaultCfg: '• <strong>Defaults</strong>: Auto-trains at ≥1,200 rows ｜ 15m Embargo ｜ OOS Net Edge <strong>≥ +0.50 bps</strong>.'
    },
    quant_hl_cascade: {
        badge: 'Transparent L1 OI · Cascade Reversal',
        prereq: '• Hyperliquid EIP-712 Agent Sub-Key (1.5 bps Maker / 4.5 bps Taker).',
        latency: '• <strong>Target RTT</strong>: <strong>≤ 15~35 ms</strong>.',
        minCapital: '• <strong>Recommended Capital</strong>: <strong>≥ $800 USDC</strong>.',
        defaultCfg: '• <strong>Defaults</strong>: 1m OI Flush <strong>≥ 0.60%</strong> + OBI5 Absorption ｜ Min Net Edge <strong>6.0 bps</strong>.'
    }
};

function buildStrategyGuideHtml(archKey) {
    const dict = isEn() ? STRATEGY_GUIDES_EN : STRATEGY_GUIDES;
    const specDict = isEn() ? STRATEGY_DEPLOY_SPECS_EN : STRATEGY_DEPLOY_SPECS;
    const g = dict[archKey] || dict.spatial_taker_taker;
    const s = specDict[archKey] || specDict.spatial_taker_taker;
    return `
        <div class="guide-hero">
            <div class="guide-hero-top">
                <div class="guide-hero-title">${g.title}</div>
                <span class="guide-spec-badge">${s.badge}</span>
            </div>
            <div class="guide-hero-summary"><strong>${t('说明：', 'Summary: ')}</strong>${g.oneLiner}</div>
        </div>
        <div class="guide-specs-panel">
            <div class="guide-specs-header">${t('🧭 实盘落地标准与建议（开跑前必看）', '🧭 Production Deployment Standards & Recommendations')}</div>
            <div class="guide-grid">
                <div class="guide-card guide-spec-item">
                    <div class="guide-card-title">${t('🔑 先决条件（账户 · 费率 · 底仓）', '🔑 Prerequisites (Accounts · Fees · Inventory)')}</div>
                    <div class="guide-card-body">${s.prereq}</div>
                </div>
                <div class="guide-card guide-spec-item">
                    <div class="guide-card-title">${t('⚡ 网络延迟要求与超时影响', '⚡ Latency Requirement & High-RTT Impact')}</div>
                    <div class="guide-card-body">${s.latency}</div>
                </div>
                <div class="guide-card guide-spec-item">
                    <div class="guide-card-title">${t('💵 建议最低资金与单笔门槛', '💵 Minimum Capital & Order Size Floor')}</div>
                    <div class="guide-card-body">${s.minCapital}</div>
                </div>
                <div class="guide-card guide-spec-item">
                    <div class="guide-card-title">${t('⚙️ 系统默认配置与调参建议', '⚙️ System Defaults & Tuning Advice')}</div>
                    <div class="guide-card-body">${s.defaultCfg}</div>
                </div>
            </div>
        </div>
        <div class="guide-card">
            <div class="guide-card-title">${t('💡 举个真实例子：钱到底是怎么赚到手的？', '💡 Real-World Example: How Does It Make Money?')}</div>
            <div class="guide-card-body">${g.example}</div>
        </div>
        <div class="guide-grid">
            <div class="guide-card">
                <div class="guide-card-title">${t('💰 资金摆放细节 & 常用参数速查', '💰 Capital Layout & Quick Parameter Tips')}</div>
                <div class="guide-card-body">${g.prepAndParams}</div>
            </div>
            <div class="guide-card">
                <div class="guide-card-title">${t('⚠️ 会亏钱吗？内置了哪些保命护盾？', '⚠️ Key Risks & Built-in Safety Shields')}</div>
                <div class="guide-card-body">${g.pitfalls}</div>
            </div>
        </div>
    `;
}

/**
 * 策略原理弹窗两级分组 Tab 配置（每组 2~4 个胶囊，一键点选、无需下拉列表且不换行堆叠）。
 */
const GUIDE_CATEGORY_GROUPS = {
    spread: {
        zh: '跨所价差 (4)',
        en: 'Cross-Venue Spread (4)',
        items: [
            { key: 'spatial_taker_taker', zh: '跨所现货双吃', en: 'Spot Taker-Taker' },
            { key: 'spatial_maker_taker', zh: '主从挂单对冲', en: 'Maker-Taker' },
            { key: 'perp_spatial_taker', zh: '双永续价差', en: 'Dual-Perp Spatial' },
            { key: 'perp_basis_mean_reversion', zh: '永续基差回归', en: 'Perp Z-Score MR' }
        ]
    },
    funding: {
        zh: '资金费率 (2)',
        en: 'Funding Carry (2)',
        items: [
            { key: 'derivatives_funding_lifecycle', zh: '同所期现吃息', en: 'Spot-Perp Carry' },
            { key: 'cross_perp_funding_arb', zh: '双永续费率差', en: 'Cross-Perp Funding' }
        ]
    },
    cycle: {
        zh: '单所与插针 (4)',
        en: 'Cycle & Sniper (4)',
        items: [
            { key: 'auto_graph_triangular', zh: '单所三角套利', en: 'Triangular' },
            { key: 'stablecoin_bridge_fx', zh: '稳定币桥梁', en: 'Stablecoin FX' },
            { key: 'dislocation_wick_sniper', zh: '插针脱钩狙击', en: 'Wick Sniper' },
            { key: 'vip_volume_rebalance_assist', zh: '平衡仓位与VIP', en: 'VIP Rebalance' }
        ]
    },
    quant: {
        zh: '量化与 AI (5)',
        en: 'Quant & AI (5)',
        items: [
            { key: 'quant_xs_momentum', zh: '量化截面多空', en: 'XS Momentum' },
            { key: 'quant_obi_reversal', zh: '量化盘口反转', en: 'OBI Reversal' },
            { key: 'quant_vol_breakout', zh: '量化突破 CTA', en: 'Vol Breakout' },
            { key: 'quant_ml_gbdt', zh: '机器学习 GBDT', en: 'Auto-ML GBDT' },
            { key: 'quant_hl_cascade', zh: '链上强平瀑布', en: 'On-Chain Cascade' }
        ]
    }
};

/**
 * 反查指定策略模型归属的大类键名。
 * @param {string} archKey 策略模型键名
 * @returns {string}
 */
function resolveGuideCategoryKey(archKey) {
    for (const [catKey, cfg] of Object.entries(GUIDE_CATEGORY_GROUPS)) {
        if (cfg.items.some(item => item.key === archKey)) {
            return catKey;
        }
    }
    return 'spread';
}

/**
 * 一键切换策略原理弹窗的大类分段 Tab，并默认展示该大类下的首个策略。
 * @param {string} catKey 大类键名
 */
function selectGuideCategoryTab(catKey) {
    const cfg = GUIDE_CATEGORY_GROUPS[catKey] || GUIDE_CATEGORY_GROUPS.spread;
    if (cfg.items.length > 0) {
        renderModalStrategyGuide(cfg.items[0].key);
    }
}

/**
 * 渲染观测台策略原理弹窗及双层一键分段 Tab（4 大类 Tab + 类内 2~4 个策略 Tab）。
 * @param {string} archKey 策略模型键名
 */
function renderModalStrategyGuide(archKey) {
    activeGuideArch = archKey;
    const activeCat = resolveGuideCategoryKey(archKey);
    const catBar = document.getElementById('modal-guide-cat-tabs');
    if (catBar) {
        catBar.innerHTML = Object.entries(GUIDE_CATEGORY_GROUPS).map(([catKey, cfg]) => {
            const active = catKey === activeCat;
            const label = escapeHtml(isEn() ? cfg.en : cfg.zh);
            return `<button type="button" role="tab" class="inline-seg-btn${active ? ' active' : ''}" aria-selected="${active}" onclick="selectGuideCategoryTab('${catKey}')">${label}</button>`;
        }).join('');
    }
    const subBar = document.getElementById('modal-seg-strategy-guide');
    const activeCfg = GUIDE_CATEGORY_GROUPS[activeCat] || GUIDE_CATEGORY_GROUPS.spread;
    if (subBar) {
        subBar.innerHTML = activeCfg.items.map(item => {
            const active = item.key === archKey;
            const label = escapeHtml(isEn() ? item.en : item.zh);
            return `<button type="button" role="tab" class="inline-seg-btn${active ? ' active' : ''}" aria-selected="${active}" onclick="renderModalStrategyGuide('${item.key}')">${label}</button>`;
        }).join('');
    }
    const el = document.getElementById('modal-strategy-guide-content');
    if (el) el.innerHTML = buildStrategyGuideHtml(archKey);
}

/**
 * 更新观测台策略原理弹窗标题文案。
 */
function updateGuideModalHeaderTitle() {
    const titleEl = document.getElementById('modal-guide-title');
    if (!titleEl) return;
    if (activeGuideCustomTitle) {
        titleEl.textContent = t(`策略详解：${activeGuideCustomTitle}`, `Strategy Guide: ${activeGuideCustomTitle}`);
    } else {
        titleEl.textContent = t('策略原理与实盘部署门槛详解', 'Strategy Principles & Production Deployment Guide');
    }
}

function openStrategyGuideModal(archKey, customTitle) {
    const key = STRATEGY_GUIDES[archKey] ? archKey : 'spatial_taker_taker';
    activeGuideArch = key;
    activeGuideCustomTitle = customTitle || null;
    updateGuideModalHeaderTitle();
    renderModalStrategyGuide(key);
    openModal('modal-strategy-guide');
}

let _toastHideTimer = null;

/**
 * 将后端接口返回的英文提示与错误消息按当前界面语言本地化为中文。
 * @param {string} raw 原始提示文本
 * @returns {string}
 */
function localizeToastMessage(raw) {
    const text = String(raw || '').trim();
    if (!text || isEn()) return text;
    if (text === 'Signed out') return '已安全退出登录';
    if (/^RBAC Denied:/i.test(text)) return '权限不足：只读观测终端不支持该操作';
    return text;
}

/**
 * 在右下角显示悬浮提示胶囊，自动清理前序定时器防止连续提示提前消失。
 * @param {string} msg 提示文本
 * @param {boolean} [isError=false] 是否为错误提示
 */
function showToast(msg, isError = false) {
    const el = document.getElementById('toast');
    if (!el) return;
    if (_toastHideTimer) {
        clearTimeout(_toastHideTimer);
        _toastHideTimer = null;
    }
    el.textContent = localizeToastMessage(msg);
    el.className = isError ? 'toast glass show error' : 'toast glass show';
    _toastHideTimer = setTimeout(() => {
        el.className = 'toast glass';
        _toastHideTimer = null;
    }, 3500);
}

function roleDisplayLabel(role) {
    const map = isEn() ? {
        viewer: 'Read-Only Observer',
        quant_operator: 'QuantOperator (Read-Only View)',
        risk_officer: 'RiskOfficer (Read-Only View)',
        super_admin: 'SuperAdmin (Read-Only View)'
    } : {
        viewer: '只读观察员',
        quant_operator: '交易操作员 (只读视图)',
        risk_officer: '风控总监 (只读视图)',
        super_admin: '超级管理员 (只读视图)'
    };
    return map[role] || role;
}

function showLoginGate(errorMsg = '') {
    if (currentView === 'desk-strategy-records') closeStrategyRecords();
    resetMenuSearch();
    if (strategyPage) leaveStrategyPage();
    wsPausedByVisibility = false;
    if (wsVisibilityHibernateTimer) {
        clearTimeout(wsVisibilityHibernateTimer);
        wsVisibilityHibernateTimer = null;
    }
    if (wsReconnectTimer) {
        clearTimeout(wsReconnectTimer);
        wsReconnectTimer = null;
    }
    if (activeWs) {
        try { activeWs.onclose = null; activeWs.close(); } catch (_) {}
        activeWs = null;
    }
    document.getElementById('app-shell')?.classList.add('hidden');
    document.getElementById('auth-login-screen')?.classList.remove('hidden');
    const errBox = document.getElementById('login-error');
    if (errBox) {
        if (errorMsg) {
            errBox.textContent = errorMsg;
            errBox.classList.remove('hidden');
        } else {
            errBox.textContent = '';
            errBox.classList.add('hidden');
        }
    }
}

function enterAuthenticatedDesk(userObj) {
    currentUser = userObj;
    document.getElementById('auth-login-screen')?.classList.add('hidden');
    document.getElementById('app-shell')?.classList.remove('hidden');
    if (currentView === 'desk-strategy-records') openStrategyRecords();
    updateDeskUserPill();
}

function updateDeskUserPill() {
    if (!currentUser) return;
    const pill = document.getElementById('auth-user-pill');
    if (pill) {
        pill.textContent = `${currentUser.username} · ${roleDisplayLabel(currentUser.role)}`;
        setText('menu-account-name', pill.textContent);
    }
}

async function deskFetch(url, options = {}) {
    const headers = Object.assign({
        'Content-Type': 'application/json'
    }, options.headers || {});
    if (sessionToken) {
        headers['Authorization'] = `Bearer ${sessionToken}`;
    }
    const targetUrl = /^https?:\/\//i.test(url) ? url : `${deskApiOrigin}${url}`;
    const res = await fetch(targetUrl, Object.assign({}, options, { headers }));
    const data = await res.json().catch(() => ({}));

    if (res.status === 401 && !url.endsWith('/api/desk/auth/login') && !url.includes('/api/desk/auth/passkey/login/')) {
        sessionToken = '';
        currentUser = null;
        localStorage.removeItem(DESK_SESSION_STORAGE_KEY);
        showLoginGate(data.error || t('观测会话已过期或账号已被停用，请重新登录', 'Observation session expired or revoked. Please sign in again.'));
        throw new Error(data.error || 'Unauthorized');
    }

    if (!res.ok || data.ok === false) {
        throw new Error(data.error || data.message || `HTTP Error (${res.status})`);
    }
    return data;
}

/**
 * Base64URL 字符串解码为 Uint8Array（供 WebAuthn API 使用）。
 * @param {string} b64url Base64URL 编码文本
 * @returns {Uint8Array}
 */
function b64urlToBytes(b64url) {
    const pad = '='.repeat((4 - (b64url.length % 4)) % 4);
    const std = (b64url + pad).replace(/-/g, '+').replace(/_/g, '/');
    const bin = atob(std);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
    return out;
}

/**
 * ArrayBuffer 或 Uint8Array 编码为无填充 Base64URL 字符串。
 * @param {ArrayBuffer|Uint8Array} buf 二进制数据
 * @returns {string}
 */
function bytesToB64url(buf) {
    const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
    let bin = '';
    for (let i = 0; i < bytes.length; i += 1) bin += String.fromCharCode(bytes[i]);
    return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/**
 * 在观测端登录卡片顶部统一展示经过网络与混合内容诊断的错误信息。
 * @param {unknown} err 捕获的异常对象
 */
function renderDeskLoginError(err) {
    const errBox = document.getElementById('login-error');
    if (!errBox) return;
    const rawMsg = String(err?.message || err || '');
    const isNetErr = /failed to fetch|networkerror|load failed/i.test(rawMsg);
    const isMixedContent = window.location.protocol === 'https:' && /^http:\/\//i.test(deskApiOrigin);
    let friendlyMsg = rawMsg;
    if (isNetErr && isMixedContent) {
        friendlyMsg = t(
            `浏览器安全策略拦截：当前前端为 HTTPS（如 Vercel），无法直连明文 HTTP 后端 (${deskApiOrigin})，请将后端地址配置为 https:// 域名`,
            `Mixed Content blocked: HTTPS frontend cannot call plain HTTP backend (${deskApiOrigin}); please configure an https:// backend URL`
        );
    } else if (isNetErr) {
        friendlyMsg = t(
            `无法连接只读观测网关 ${deskApiOrigin}（请确认 arb-desk-api 服务已启动且网络可达）`,
            `Cannot reach Desk-API ${deskApiOrigin} (verify arb-desk-api is running and reachable)`
        );
    }
    errBox.textContent = friendlyMsg;
    errBox.classList.remove('hidden');
}

/**
 * 使用设备 Passkey 免输密码登录只读观测台（支持未填账号一键登录）。
 */
async function submitDeskPasskeyLogin() {
    const errBox = document.getElementById('login-error');
    const btn = document.getElementById('btn-passkey-login');
    if (errBox) errBox.classList.add('hidden');
    if (!window.PublicKeyCredential || !navigator.credentials) {
        renderDeskLoginError(new Error(t('当前浏览器或环境不支持 Passkey（需 HTTPS 或 localhost）', 'Passkey is not supported in this browser or context')));
        return;
    }
    const username = (document.getElementById('login-username')?.value || '').trim();
    if (btn) btn.disabled = true;

    try {
        const optRes = await fetch(`${deskApiOrigin}/api/desk/auth/passkey/login/options`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ username: username || null, rp_id: window.location.hostname })
        });
        const optData = await optRes.json().catch(() => ({}));
        if (!optRes.ok || !optData.ok || !optData.publicKey) {
            throw new Error(optData.error || `Passkey challenge failed (HTTP ${optRes.status})`);
        }
        const pk = optData.publicKey;
        const assertion = await navigator.credentials.get({
            publicKey: {
                challenge: b64urlToBytes(pk.challenge),
                rpId: pk.rpId,
                timeout: pk.timeout || 120000,
                userVerification: pk.userVerification || 'required',
                allowCredentials: (pk.allowCredentials || []).map(c => ({
                    type: c.type || 'public-key',
                    id: b64urlToBytes(c.id)
                }))
            }
        });
        if (!assertion || !assertion.response) {
            throw new Error(t('已取消 Passkey 验证', 'Passkey verification cancelled'));
        }
        const verifyRes = await fetch(`${deskApiOrigin}/api/desk/auth/passkey/login/verify`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                challenge_id: optData.challenge_id,
                credential_id: bytesToB64url(assertion.rawId),
                client_data_json: bytesToB64url(assertion.response.clientDataJSON),
                authenticator_data: bytesToB64url(assertion.response.authenticatorData),
                signature: bytesToB64url(assertion.response.signature)
            })
        });
        const data = await verifyRes.json().catch(() => ({}));
        if (!verifyRes.ok || !data.ok || !data.session?.token) {
            throw new Error(data.error || `Passkey authentication failed (HTTP ${verifyRes.status})`);
        }
        sessionToken = data.session.token;
        localStorage.setItem(DESK_SESSION_STORAGE_KEY, sessionToken);
        const pwdEl = document.getElementById('login-password');
        if (pwdEl) pwdEl.value = '';
        enterAuthenticatedDesk(data.session);
        await loadInitialDeskState();
        showToast(t(
            `已通过 Passkey 进入只读实时观测台：${data.session.display_name}`,
            `Signed into Read-Only Observation Desk via Passkey: ${data.session.display_name}`
        ));
    } catch (err) {
        if (err?.name === 'NotAllowedError') {
            renderDeskLoginError(new Error(t('Passkey 验证已取消或超时，请重试', 'Passkey prompt was cancelled or timed out')));
        } else {
            renderDeskLoginError(err);
        }
    } finally {
        if (btn) btn.disabled = false;
    }
}

/**
 * 打开当前观测账号的 Passkey 通行密钥管理弹窗并加载设备列表。
 */
async function openPasskeyModal() {
    const labelEl = document.getElementById('passkey-device-label');
    if (labelEl) labelEl.value = '';
    openModal('modal-passkeys');
    await refreshPasskeyList();
}

/**
 * 拉取并渲染当前观测账号已绑定的 Passkey 设备列表。
 */
async function refreshPasskeyList() {
    const wrap = document.getElementById('passkey-list-wrap');
    if (!wrap) return;
    wrap.innerHTML = `<div class="muted" style="font-size:var(--text-footnote);">${t('加载中...', 'Loading...')}</div>`;
    try {
        const r = await deskFetch('/api/desk/auth/passkey/list');
        const list = Array.isArray(r.passkeys) ? r.passkeys : [];
        if (!list.length) {
            wrap.innerHTML = `<div class="muted" style="font-size:var(--text-footnote);">${t('暂未绑定 Passkey 设备，点击上方按钮即可绑定当前设备。', 'No Passkeys bound yet.')}</div>`;
            return;
        }
        wrap.innerHTML = list.map(pk => {
            const created = pk.created_at_ms ? new Date(pk.created_at_ms).toLocaleString() : '--';
            const lastUsed = pk.last_used_ms ? new Date(pk.last_used_ms).toLocaleString() : t('尚未使用', 'Never used');
            const safeId = escapeHtml(pk.credential_id || '');
            return `<div class="passkey-row">
                <div class="passkey-meta">
                    <span class="passkey-label">${escapeHtml(pk.label || 'Passkey')}</span>
                    <span class="passkey-sub mono">${escapeHtml(pk.rp_id || '')} · ${t('绑定', 'Bound')}: ${escapeHtml(created)} · ${t('最近使用', 'Last used')}: ${escapeHtml(lastUsed)}</span>
                </div>
                <button type="button" class="btn btn-xs btn-danger" onclick="deletePasskey('${safeId}')">${t('解绑', 'Remove')}</button>
            </div>`;
        }).join('');
    } catch (e) {
        wrap.innerHTML = `<div class="muted" style="color:var(--signal-neg-text);font-size:var(--text-footnote);">${escapeHtml(e.message || 'Load failed')}</div>`;
    }
}

/**
 * 为当前已登录观测账号绑定当前设备的 Passkey（WebAuthn ES256）。
 */
async function registerNewPasskey() {
    if (!window.PublicKeyCredential || !navigator.credentials) {
        showToast(t('当前浏览器或非 HTTPS 环境不支持 Passkey', 'Passkey requires HTTPS and a WebAuthn-capable browser'), true);
        return;
    }
    const btn = document.getElementById('btn-passkey-register');
    const label = (document.getElementById('passkey-device-label')?.value || '').trim() || (navigator.platform || 'Passkey 设备');
    if (btn) btn.disabled = true;
    try {
        const opt = await deskFetch('/api/desk/auth/passkey/register/options', {
            method: 'POST',
            body: JSON.stringify({ rp_id: window.location.hostname })
        });
        const pk = opt.publicKey;
        const cred = await navigator.credentials.create({
            publicKey: {
                challenge: b64urlToBytes(pk.challenge),
                rp: pk.rp,
                user: {
                    id: b64urlToBytes(pk.user.id),
                    name: pk.user.name,
                    displayName: pk.user.displayName
                },
                pubKeyCredParams: pk.pubKeyCredParams,
                timeout: pk.timeout || 120000,
                attestation: pk.attestation || 'none',
                authenticatorSelection: pk.authenticatorSelection,
                excludeCredentials: (pk.excludeCredentials || []).map(c => ({
                    type: c.type || 'public-key',
                    id: b64urlToBytes(c.id)
                }))
            }
        });
        if (!cred || !cred.response || typeof cred.response.getPublicKey !== 'function') {
            throw new Error(t('当前浏览器未返回标准 SPKI 公钥，请升级浏览器后重试', 'Browser did not expose standard SPKI public key'));
        }
        const spki = cred.response.getPublicKey();
        const authData = cred.response.getAuthenticatorData();
        if (!spki || !authData) {
            throw new Error(t('未能提取 Passkey 公钥数据', 'Failed to extract Passkey public key'));
        }
        await deskFetch('/api/desk/auth/passkey/register/verify', {
            method: 'POST',
            body: JSON.stringify({
                challenge_id: opt.challenge_id,
                label,
                credential_id: bytesToB64url(cred.rawId),
                public_key_spki: bytesToB64url(spki),
                client_data_json: bytesToB64url(cred.response.clientDataJSON),
                authenticator_data: bytesToB64url(authData)
            })
        });
        const labelEl = document.getElementById('passkey-device-label');
        if (labelEl) labelEl.value = '';
        showToast(t('Passkey 绑定成功！下次登录可直接一键验证', 'Passkey bound successfully'));
        await refreshPasskeyList();
    } catch (e) {
        if (e?.name === 'NotAllowedError') {
            showToast(t('已取消 Passkey 绑定', 'Passkey registration cancelled'), true);
        } else {
            showToast(e.message || 'Passkey registration failed', true);
        }
    } finally {
        if (btn) btn.disabled = false;
    }
}

/**
 * 解绑当前观测账号的指定 Passkey 凭据。
 * @param {string} credentialId Base64URL 编码的凭据 ID
 */
async function deletePasskey(credentialId) {
    if (!credentialId || !confirm(t('确认解绑该 Passkey 设备吗？', 'Remove this Passkey device?'))) return;
    try {
        await deskFetch(`/api/desk/auth/passkey/${encodeURIComponent(credentialId)}`, { method: 'DELETE' });
        showToast(t('Passkey 已解绑', 'Passkey removed'));
        await refreshPasskeyList();
    } catch (e) {
        showToast(e.message, true);
    }
}

async function submitDeskLogin(ev) {
    ev.preventDefault();
    const username = (document.getElementById('login-username')?.value || '').trim();
    const password = document.getElementById('login-password')?.value || '';
    const btn = document.getElementById('btn-login-submit');
    const errBox = document.getElementById('login-error');
    if (errBox) errBox.classList.add('hidden');
    if (btn) btn.disabled = true;

    try {
        const res = await fetch(`${deskApiOrigin}/api/desk/auth/login`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ username, password })
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data.ok || !data.session?.token) {
            throw new Error(data.error || `Authentication failed (HTTP ${res.status})`);
        }
        sessionToken = data.session.token;
        localStorage.setItem(DESK_SESSION_STORAGE_KEY, sessionToken);
        document.getElementById('login-password').value = '';
        enterAuthenticatedDesk(data.session);
        await loadInitialDeskState();
        showToast(t(
            `已进入只读实时观测台：${data.session.display_name}`,
            `Signed into Read-Only Observation Desk: ${data.session.display_name}`
        ));
    } catch (err) {
        if (errBox) {
            const rawMsg = String(err?.message || err || '');
            const isNetErr = /failed to fetch|networkerror|load failed/i.test(rawMsg);
            const isMixedContent = window.location.protocol === 'https:' && /^http:\/\//i.test(deskApiOrigin);
            let friendlyMsg = rawMsg;
            if (isNetErr && isMixedContent) {
                friendlyMsg = t(
                    `浏览器安全策略拦截：当前前端为 HTTPS（如 Vercel），无法直连明文 HTTP 后端 (${deskApiOrigin})，请将后端地址配置为 https:// 域名`,
                    `Mixed Content blocked: HTTPS frontend cannot call plain HTTP backend (${deskApiOrigin}); please configure an https:// backend URL`
                );
            } else if (isNetErr) {
                friendlyMsg = t(
                    `无法连接只读观测网关 ${deskApiOrigin}（请确认 arb-desk-api 服务已启动且网络可达）`,
                    `Cannot reach Desk-API ${deskApiOrigin} (verify arb-desk-api is running and reachable)`
                );
            }
            errBox.textContent = friendlyMsg;
            errBox.classList.remove('hidden');
        }
    } finally {
        if (btn) btn.disabled = false;
    }
}

async function logoutDesk() {
    try {
        if (sessionToken) {
            await fetch(`${deskApiOrigin}/api/desk/auth/logout`, {
                method: 'POST',
                headers: { 'Authorization': `Bearer ${sessionToken}` }
            });
        }
    } catch (_) {}
    sessionToken = '';
    currentUser = null;
    latestState = null;
    localStorage.removeItem(DESK_SESSION_STORAGE_KEY);
    showLoginGate();
    showToast(t('已退出实时观测台', 'Signed out of Observation Desk'));
}

async function downloadDeskExecutionsCsv() {
    try {
        const res = await fetch(`${deskApiOrigin}/api/desk/export/executions.csv`, {
            headers: sessionToken ? { 'Authorization': `Bearer ${sessionToken}` } : {}
        });
        if (!res.ok) throw new Error(`CSV export failed (HTTP ${res.status})`);
        const blob = await res.blob();
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = 'arbitrage_executions.csv';
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);
        showToast(t('已导出最新成交对账单 CSV', 'Exported execution blotter CSV'));
    } catch (e) {
        showToast(e.message, true);
    }
}

/**
 * 在窄屏 (<900px) 下展开抽屉式完整侧边栏导航。
 */
function openMobileSidebar() {
    const sb = document.getElementById('app-sidebar');
    const scrim = document.getElementById('sidebar-scrim');
    if (sb) sb.classList.add('mobile-open');
    if (scrim) scrim.classList.add('open');
}

/**
 * 在窄屏 (<900px) 下收起抽屉式侧边栏导航。
 */
function closeMobileSidebar() {
    resetMenuSearch();
    const sb = document.getElementById('app-sidebar');
    const scrim = document.getElementById('sidebar-scrim');
    if (sb) sb.classList.remove('mobile-open');
    if (scrim) scrim.classList.remove('open');
}

/**
 * 响应式切换侧边栏显示状态：宽屏 (>=900px) 折叠/展开双栏侧边栏，窄屏 (<900px) 滑出/关闭抽屉。
 */
function toggleSidebarNav() {
    if (window.matchMedia('(min-width: 900px)').matches) {
        const shell = document.getElementById('app-shell');
        const toggleBtn = document.getElementById('btn-sidebar-toggle');
        if (shell) {
            const collapsed = shell.classList.toggle('sidebar-collapsed');
            if (toggleBtn) toggleBtn.setAttribute('aria-expanded', String(!collapsed));
        }
    } else {
        const sb = document.getElementById('app-sidebar');
        if (sb && sb.classList.contains('mobile-open')) {
            closeMobileSidebar();
        } else {
            openMobileSidebar();
        }
    }
}

const BUILTIN_ZH_NAMES = {
    'Majors High-Freq Spatial (IOC)': '主流币跨所极速搬砖策略',
    'Altcoin Lead-Lag Maker-Taker': '山寨币一挂一吃返佣策略',
    'UTA Delta-Neutral Funding Carry (TWAP)': '统一账户期现吃资金费率策略',
    'Binance Auto-Graph Triangular': '币安单所三角循环套利策略',
    'Anchor-Target Wick & Dislocation Sniper': '主从盘插针脱钩回归狙击策略',
    'Anchor-Target Dislocation & Wick Sniper': '主从盘插针脱钩回归狙击策略',
    'Anchor-Target Flash-Wick & Dislocation Sniper': '主从盘极端插针与价格脱钩狙击策略',
    'Conservative UTA Cash & Carry Yield': '稳健期现吃资金费率策略',
    'Majors BBO Ultra-Low-Latency Spatial': '主流币一档极速跨所吃单策略',
    'VIP Volume Farming & Zero-Fee Rebalancer': 'VIP 晋升刷量与零费率搬仓策略',
    'Binance Master (Classic)': '币安主账户 (普通分仓)',
    'OKX Institutional UTA': '欧易统一保证金账户 (UTA)',
    'Bybit Prop Sub-01 (UTA)': 'Bybit 做市子账户 (UTA)',
    'AstralX Prop Master (Cross)': 'AstralX 机构主账户 (全仓)',
    'Hotcoin Global Master': 'Hotcoin 全球主账户',
    'Hyperliquid L1 Perp DEX': 'Hyperliquid L1 链上永续主账户',
    'Quant Hyperliquid On-Chain Liquidation Cascade': '观测-链上强平瀑布与拥挤反转 (Hyperliquid)'
};

function localizeName(raw) {
    if (currentLang === 'zh' && BUILTIN_ZH_NAMES[raw]) {
        return BUILTIN_ZH_NAMES[raw];
    }
    return raw;
}

function localizeStrategyLabel(raw) {
    if (!raw) return '--';
    const key = String(raw).toLowerCase();
    if (isEn()) {
        if (key.includes('dislocation') || key.includes('wick')) return 'Wick Dislocation';
        if (key.includes('maker')) return 'Maker-Taker Rebate';
        if (key.includes('spatial')) return 'Cross-CEX Spatial';
        if (key.includes('funding')) return 'Funding Carry';
        if (key.includes('triangular')) return 'Triangular Cycle';
        return raw;
    }
    if (key.includes('dislocation') || key.includes('wick')) return '插针脱钩狙击';
    if (key.includes('spatial')) return '跨所现货搬砖';
    if (key.includes('funding')) return '期现吃资金费';
    if (key.includes('triangular')) return '单所三角循环';
    if (key.includes('maker')) return '一挂一吃返佣';
    return localizeName(raw);
}

function strategyTagClass(raw) {
    const key = String(raw || '').toLowerCase();
    if (key.includes('dislocation') || key.includes('wick')) return 'tag-negative';
    if (key.includes('funding')) return 'tag-positive';
    if (key.includes('triangular')) return 'tag-warning';
    return 'tag-cyan';
}

function localizeTradeSummary(raw) {
    if (!raw || isEn()) return raw || '';
    return String(raw)
        .replace(/Dislocation Wick Snipe/gi, '插针脱钩狙击')
        .replace(/Dislocation Spike Sell/gi, '暴拉脱钩高抛')
        .replace(/Cash & Carry/gi, '期现对冲吃息')
        .replace(/Spot Buy/gi, '现货买入')
        .replace(/Perp Short/gi, '永续做空')
        .replace(/\bBuy\b/gi, '买入')
        .replace(/\bSell\b/gi, '卖出')
        .replace(/\bon Binance\b/gi, '于币安')
        .replace(/\bon OKX\b/gi, '于欧易')
        .replace(/\bon Bybit\b/gi, '于Bybit')
        .replace(/\bon AstralX\b/gi, '于AstralX')
        .replace(/\bon Hotcoin\b/gi, '于Hotcoin')
        .replace(/\bon Hyperliquid\b/gi, '于Hyperliquid')
        .replace(/\bAPR\b/g, '年化')
        .replace(/\bCycle\b/gi, '三角闭环');
}

function localizeSeverity(sev) {
    const s = String(sev || '').toLowerCase();
    if (isEn()) {
        if (s === 'critical') return 'Critical';
        if (s === 'warning') return 'Warning';
        return 'Info';
    }
    if (s === 'critical') return '严重告警';
    if (s === 'warning') return '风险提醒';
    return '系统通知';
}

// Reversible static DOM translation dictionary for static labels, headers, buttons, options & callouts
const CALLOUT_EN_MAP = [
    ['商业级分布式管控与执行分离架构', '<strong>Commercial Distributed Control-Plane &amp; Autonomous Worker Architecture (v3.0):</strong> Standalone Frontend Web apps (Admin <code>:3000</code> &amp; Desk <code>:3001</code>) connect independently to <strong><code>Admin-API (:8080)</code></strong> and physically read-only <strong><code>Desk-API (:8081)</code></strong>, while pure headless <strong><code>arb-worker</code></strong> execution nodes auto-register heartbeats and measured exchange RTTs across regions. Built with 5 proactive safeguards: <strong>Monotonic Fencing Lease Epochs (Zero Split-Brain) + Exchange RTT Affinity Scheduling + Dynamic Risk Quota Slicing + Graceful Maintenance Drain + Automatic Dead-Node Failover</strong>, while keeping <code>0.1 &micro;s</code> lock-free multi-shard execution inside every worker!'],
    ['期现对冲稳健收息说明', '<strong>Delta-Neutral Cash &amp; Carry Guide:</strong> The engine buys Spot and shorts an equal notional of 1x Perpetual futures so price swings cancel out to zero, capturing 8h/4h funding payouts. If Liquidation Distance drops below <strong>15%</strong>, both legs automatically deleverage to prevent liquidation.'],
    ['欢迎使用套利系统管理后台', '<strong>Welcome to ArbitrageOS Admin Console!</strong> Complete just 3 steps to start automated multi-exchange arbitrage: ① Configure accounts &amp; fees in <strong>[Exchange Accounts]</strong> &rarr; ② Select active pairs, accounts &amp; depth in <strong>[Trading Pairs Rules]</strong> &rarr; ③ Enable or stage strategies in <strong>[Strategy Management]</strong>.'],
    ['银行级加密', '<strong>Security &amp; Gross-Up Note:</strong> You may bind multiple master or sub-accounts per exchange. API secrets are encrypted with <strong>AES-256-GCM</strong> at rest and never returned in plaintext. When BNB/OKB fee discount is unchecked, Spot Buy orders automatically gross up base quantity so net received coins match the short/sell leg.'],
    ['为什么要设置行情深度', '<strong>Why Configure Market Depth?</strong> Exchanges enforce strict WebSocket rate limits and VIP tiers (full L2 books consume high bandwidth, and Bybit caps each SUBSCRIBE frame to 10 topics). Select your default tier below — the governor automatically batches subscriptions, opens new WS shards above capacity, and <strong>unsubscribes idle pairs</strong>.'],
    ['不同交易所对同一个币', '<strong>Precision &amp; Wallet Health Note:</strong> Exchanges define different lot steps and Perp contract multipliers (e.g., 1 OKX BTC Perp contract = 0.01 BTC). Orders are automatically quantized to cross-venue LCM steps. If an exchange suspends deposits/withdrawals, mark it paused on the right to halt spatial arbitrage on that asset.'],
    ['核心配置页', '<strong>Core Routing Matrix:</strong> Govern <strong>which trading pairs are allowed, which exchange accounts trade each pair, and per-symbol market depth overrides</strong>. Use the toggle switch to enable/unsubscribe pairs on the fly, or click <strong>[Edit]</strong> to bind accounts and thresholds.'],
    ['为什么要用系统的跨所划转登记', '<strong>Why Use Protected Cross-Exchange Transfers?</strong> Spatial arbitrage eventually shifts USDT to Venue A and Coins to Venue B. Initiating transfers below: 1) Auto-selects the cheapest open blockchain on both venues (e.g., Arbitrum at $0.10 fee); 2) <strong>In-Flight NAV Protection:</strong> funds confirming on-chain remain counted in Protected Total NAV so withdrawals never false-trigger the Daily Drawdown Kill-Switch.'],
    ['什么是现货底仓保值对冲', '<strong>What Is Macro Spot Working-Inventory Hedging?</strong> Cross-exchange spatial arbitrage requires holding working BTC/ETH/SOL spot inventory ready to sell. Click <strong>[Sync 100% Base-Inventory Hedge]</strong> below to open matching 1x Perp shorts against your aggregate spot holdings — locking in USD principal value even if the crypto market drops 20%.'],
    ['为什么跑 500 个币对', '<strong>How ArbitrageOS Scales to 500+ Pairs &times; 100+ Strategies Inside Each Worker Node:</strong> Every <code>arb-worker</code> runs a decoupled <strong>Multi-Crate Rust Runtime</strong> with <strong>4 Isolated Planes + O(1) FNV-1a Inverted Symbol Index + Consistent-Hash Partitioned Shards + Latest-Tick Conflation Mailboxes + Per-Strategy <code>catch_unwind</code> Fault Sandboxes + Async Write-Behind WAL Batching</strong>.']
];

const STATIC_ATTR_EN = {
    '当前登录角色权限': 'Active RBAC Role',
    '点击配置独立后端 Control-API / Desk-API 地址': 'Click to configure separated Control-API / Desk-API endpoint',
    '按币种搜索 (如 BTC、ETH、SOL)...': 'Filter by pair (e.g. BTC, ETH, SOL)...',
    '搜索币对或交易所 (如 ETH、OKX)...': 'Search pair or exchange (e.g. ETH, OKX)...',
    '搜索币对，例如 BTC 或 ARB...': 'Search pair (e.g. BTC or ARB)...',
    '搜索币对 (如 BTC、ARB、XRP)...': 'Search pair (e.g. BTC, ARB, XRP)...',
    '模拟盘无需填写': 'Leave blank in Paper mode',
    '仅欧易 OKX 需填写': 'Required for OKX only'
};

const STATIC_TEXT_EN = {
    '配置版本:': 'Config Ver:',
    '行情省流:': 'WS Saved:',
    '运行时间:': 'Uptime:',
    '实时连接正常': 'WS Connected',
    '当前模式: 模拟盘': 'Mode: Paper Sim',
    '行情源: 自动混合': 'Feed: Hybrid Auto',
    '当前身份: 超级管理员 (全部权限)': 'Role: SuperAdmin (Full Control)',
    '当前身份: 风控总监 (管风控红线)': 'Role: RiskOfficer (Risk Ceilings)',
    '当前身份: 交易操作员 (管币对/策略)': 'Role: QuantOperator (Pairs & Strategies)',
    '当前身份: 只读观察员 (仅可查看)': 'Role: Viewer (Read-Only)',
    '深色外观': 'Dark Mode',
    '浅色外观': 'Light Mode',
    '暂停自动下单': 'Pause Auto-Exec',
    '恢复自动下单': 'Resume Auto-Exec',
    '紧急停机': 'Kill Switch',
    '模拟演练工具 ▾': 'Sim Drills ▾',
    '收起演练工具 ▴': 'Hide Drills ▴',
    '去后台配币对与策略 →': 'Configure Pairs & Strategies →',
    '全局紧急风控停机已开启，系统已停止一切自动下单。': 'Emergency Circuit Breaker Active — All automated order submission halted.',
    '解除停机恢复运行': 'Reset Breaker & Resume',
    '模拟盘场景演练工具': 'Paper Mode Scenario Drills',
    '（仅在模拟盘下生效：一键触发套利机会、单边失败应急平仓或假差价风控拦截）': '(Paper Mode only: inject live arbitrage spreads, single-leg rollback drills, or fake-spread traps)',
    '模拟跨所搬砖 (ETH)': 'Inject Spatial Spread (ETH)',
    '模拟高费率吃息 (SOL)': 'Inject High Funding (SOL)',
    '模拟三角循环 (ETH/BTC)': 'Inject Triangular Cycle (ETH/BTC)',
    '模拟小所插针狙击 (SOL)': 'Inject Wick Snipe (SOL)',
    '测试单边失败自动平仓': 'Drill Single-Leg Rollback',
    '测试假差价陷阱拦截': 'Drill Fake-Spread Trap',
    '总资产净值（含跨所提币在途）': 'Total Protected NAV (Incl. In-Flight)',
    '在途保护': 'NAV Protected',
    '累计落袋净利润（已扣全部费用）': 'Cumulative Net Realized PnL (After Fees)',
    '实收净利': 'Net Realized',
    '交易胜率与盈亏比': 'Win Rate & Profit Factor',
    '成交质量': 'Fill Quality',
    '信号 50 毫秒存活率': '50ms Alpha Survival Rate',
    '手速优势': 'Latency Edge',
    '双边成功成交 / 异常自动平仓': 'Dual-Leg Fills / Auto-Unwinds',
    '执行可靠性': 'Execution SLA',
    '今日最大回撤 / 停机安全水位': 'Daily Max Drawdown / Kill-Switch Buffer',
    '水位安全': 'Buffer Safe',
    '累计净利润增长曲线 (USD)': 'Cumulative Net Realized PnL Curve (USD)',
    '运行中的套利策略看板': 'Active Arbitrage Strategy Instances',
    '管理策略 →': 'Manage Strategies →',
    '策略名称与覆盖币对': 'Strategy Instance & Symbols',
    '运行阶段': 'Lifecycle Stage',
    '成交 / 试跑': 'Fills / Shadow',
    '累计净盈亏': 'Net Realized PnL',
    '最新捕捉到的净赚钱套利信号': 'Latest Executable Net-Positive Arbitrage Signals',
    '查看全部机会与分类筛选 →': 'View All Signals & Filters →',
    '发现时间': 'Time',
    '套利类型': 'Archetype',
    '买卖执行路径': 'Execution Route',
    '买卖执行路径说明': 'Execution Route Summary',
    '毛差价': 'Gross Edge',
    '盘口毛差价': 'Gross Spread',
    '双边手续费': 'Est. Fees',
    '净赚比例': 'Net Edge',
    '扣费净赚比例': 'Net Edge (After Fees)',
    '建议本金': 'Notional',
    '投入本金': 'Notional',
    '预计净赚': 'Est. Net Profit',
    '预计落袋净赚': 'Expected Net Profit',
    '全部机会': 'All Signals',
    '跨所现货搬砖': 'Cross-CEX Spatial',
    '期现吃资金费': 'Funding Carry',
    '单所三角循环': 'Triangular Cycle',
    '插针脱钩狙击': 'Wick Dislocation',
    '6. 插针脱钩狙击': '6. Wick Sniper',
    '策略详解：这 6 种策略到底是怎么赚钱的？': 'Strategy Guide: How Each of the 6 Arbitrage Strategies Works',
    '一致性哈希策略分片数': 'Consistent-Hash Strategy Shards',
    'O(1) 倒排索引冗余扫描裁剪率': 'O(1) Inverted Index Scan Pruning',
    '拒绝全量轮询': 'Zero Full-Scan',
    '仅唤醒发生盘口变动的币对所属分片与策略': 'Wakes strictly the owning shard & bound strategies per dirty tick',
    '洪峰背压自动合并旧行情数': 'Burst Backpressure Conflated Ticks',
    '零队列积压': 'Zero Queue Lag',
    'ArbitrageOS v2.0 四大解耦运行平面健康监控': 'ArbitrageOS v2.0 4-Plane Decoupled Runtime Topology',
    '去后台扩缩分片与 500 币对压测 →': 'Resize Shards & Run 500-Pair Stress Benchmark →',
    '各一致性哈希 Worker 分片实时吞吐与合并监控': 'Partitioned Shard Worker Throughput & Conflation Telemetry',
    '分片编号': 'Shard ID',
    '分配币对': 'Assigned Pairs',
    '当前待扫脏币对': 'Pending Dirty',
    '已处理批次': 'Batches',
    '自动合并旧Tick': 'Conflated Ticks',
    '单批耗时 (当前/峰值)': 'Batch Latency (Last/Max)',
    '单策略故障隔离沙箱 (catch_unwind) 与微秒耗时看门狗': 'Per-Strategy Fault Sandbox (catch_unwind) & Microsecond Watchdog',
    '策略引擎沙箱': 'Strategy Sandbox',
    '健康状态': 'Sandbox Status',
    '累计计算': 'Evals',
    '拦截崩溃': 'Panics Caught',
    '耗时 (当前 / 峰值)': 'Eval Time (Last / Max)',
    '一、在线弹性调整策略计算分片数（零停机热重分片）': '1. Online Hot-Resize Strategy Worker Shards (Zero-Downtime Repartition)',
    '策略 Worker 一致性哈希分片核数 (1 ~ 32)': 'Consistent-Hash Worker Shard Count (1 ~ 32)',
    '2 个分片（轻量双核云服务器）': '2 Shards (2-vCPU Light Cloud VM)',
    '4 个分片（标准 4~8 核推荐）': '4 Shards (Recommended 4-8 Core Standard)',
    '8 个分片（高频 150~300 币对）': '8 Shards (High-Freq 150-300 Pairs)',
    '12 个分片（重度 300~500 币对）': '12 Shards (Heavy 300-500 Pairs)',
    '16 个分片（机构级专用裸金属）': '16 Shards (Dedicated Bare-Metal Server)',
    '按基础币种哈希路由，保证同一币种与三角环路落入同一分片，无跨线程锁竞争。': 'FNV-1a base-asset hashing routes same-asset & triangular legs to one shard with zero cross-shard lock contention.',
    '异步落盘与前端零锁广播状态': 'Async Write-Behind WAL & RCU Zero-Lock UI Broadcast',
    '立即在线热重分片': 'Hot-Resize Shards Now',
    '二、高并发极限压测实验室（实测多币对 × 多策略洪峰吞吐）': '2. High-Concurrency Stress Lab (Benchmark Multi-Pair × Multi-Strategy Bursts)',
    '模拟同时监控币对数': 'Simulated Active Trading Pairs',
    '并发运行策略实例数': 'Concurrent Strategy Instances',
    '压测分片核数': 'Benchmark Worker Shards',
    '突发注入行情洪峰条数': 'Injected Burst Market Ticks',
    '一键运行 500 币对 × 60 策略洪峰压测': 'Run 500-Pair × 60-Strategy Burst Benchmark',
    '三、单策略故障隔离沙箱 (catch_unwind) 与微秒级 SLA 看门狗': '3. Per-Strategy Panic Sandbox (std::panic::catch_unwind) & Microsecond SLA Watchdog',
    '任一策略就算发生代码崩溃 (Panic) 或卡死，也会被瞬间单独隔离，绝不连累其他策略和主程序！': 'If any strategy panics or breaches its latency budget, it is instantly quarantined alone — zero crash impact on sibling strategies!',
    '策略沙箱 ID': 'Sandbox ID',
    '策略引擎名称': 'Strategy Engine',
    '运行状态': 'Health Status',
    '累计安全执行': 'Safe Evals',
    '捕获崩溃次数': 'Panics Caught',
    '超时告警': 'SLA Breaches',
    '单次耗时 (当前 / 峰值 / 预算)': 'Latency (Last / Max / SLA)',
    '最近异常信息': 'Last Caught Fault',
    '容灾演练与操作': 'Fault Drill & Recovery',
    '四、各一致性哈希 Worker 分片信箱负载与最新行情合并明细': '4. Partitioned Shard Conflation Mailboxes & Queue Backpressure',
    '分片 ID': 'Shard ID',
    '负责币对数': 'Owned Pairs',
    '当前待处理队列': 'Pending Dirty',
    '累计排空批次': 'Drained Batches',
    '累计评估行情': 'Evaluated Ticks',
    '自动合并丢弃过时旧行情': 'Coalesced Stale Ticks',
    '最近单批耗时': 'Last Batch µs',
    '历史峰值耗时': 'Peak Batch µs',
    '模拟触发一条差价信号': 'Inject Spatial Signal',
    '永续合约资金费率与年化收益排行': 'Perpetual Funding Rate & Annualized Yield Leaderboard',
    '年化 > 25% 自动高亮提示期现吃息机会': 'Auto-highlights Cash & Carry opportunities > 25% APR',
    '模拟高费率行情 (SOL)': 'Simulate High Funding (SOL)',
    '交易币对': 'Trading Pair',
    '交易所': 'Exchange',
    '单次资金费率': 'Funding Rate',
    '折合年化收益 (APR)': 'Implied Annual Yield (APR)',
    '合约标记价格': 'Mark Price',
    '数据源': 'Feed Source',
    '各交易所实时买卖盘口对比': 'Live Multi-Exchange Spot & Perp Orderbook Matrix',
    '全部市场': 'All Markets',
    '仅看现货': 'Spot Only',
    '仅看永续合约': 'Perp Only',
    '市场类型': 'Instrument',
    '买一价 (Bid)': 'Best Bid',
    '卖一价 (Ask)': 'Best Ask',
    '盘口内点差': 'Book Spread',
    '买盘前档挂单额': 'Top Bid Depth',
    '卖盘前档挂单额': 'Top Ask Depth',
    '当前活跃订阅行情流': 'Active Subscribed Streams',
    '按需订阅': 'On-Demand',
    '仅订阅已启用币对与策略所需的盘口': 'Subscribes strictly to enabled pairs & active strategies',
    '已自动退订闲置频道': 'Auto-Pruned Idle Topics',
    '零浪费': 'Zero Waste',
    '后台停用币对后立即自动释放连接': 'Immediately frees WS streams when a pair is disabled',
    '已为服务器节省流量带宽': 'Server Bandwidth Saved',
    '省流加速': 'Bandwidth Saved',
    'WebSocket 连接池分片负载明细': 'WebSocket Connection Shard Pool & Load Topology',
    '去后台调整盘口深度档位 →': 'Configure Depth Tiers →',
    '连接分片编号': 'Shard ID',
    '所属交易所': 'Exchange',
    '连接负载占比': 'Shard Load',
    '已承载频道 / 单连接上限': 'Streams / Shard Cap',
    '预估实时带宽': 'Est. Bandwidth',
    '当前承载频道示例': 'Sample Active Channels',
    '当前持仓中的期现对冲仓位': 'Open Delta-Neutral Cash & Carry Positions',
    '模拟新建一笔期现仓位': 'Open Demo Carry Position',
    '模拟结算一次资金费利息': 'Settle 8h Funding Cycle',
    '交易所 / 币对': 'Venue / Pair',
    '状态': 'Status',
    '持仓规模': 'Position Size',
    '杠杆 / 保证金率': 'Lev / Margin',
    '距强平安全距离': 'Dist. to Liq',
    'ADL 队列灯': 'ADL Queue',
    '回本天数': 'Breakeven',
    '当前年化': 'Current APR',
    '已收利息': 'Accrued Funding',
    '总净利': 'Net PnL',
    '操作': 'Actions',
    '历史成交与异常自动平仓对账单': 'Historical Execution & Auto-Rollback Blotter',
    '全部记录': 'All Trades',
    '双边成功成交': 'Dual-Leg Filled',
    '单边失败已自动平仓': 'Auto-Unwound',
    '导出 Excel / CSV 对账单': 'Export CSV Blotter',
    '成交时间': 'Timestamp',
    '策略类型': 'Archetype',
    '执行结果': 'Status',
    '交易路径详情': 'Execution Summary',
    '成交本金': 'Notional',
    '实际落袋净盈亏': 'Realized Net PnL',
    '执行耗时': 'Latency',
    '零散碎币余额归集（满 $5 可一键换回 USDT）': 'Residual Coin Dust Sweeper (>= $5 Sweepable to USDT)',
    '一键把碎币换成 USDT': 'Sweep Dust to USDT',
    '币种': 'Asset',
    '碎币数量': 'Dust Qty',
    '折合美元': 'Est. USD',
    '归集状态': 'Sweep Status',
    '自动识别的单所三角套利闭环': 'Auto-Discovered Single-Venue Triangular Cycles',
    '闭环编号': 'Cycle ID',
    '计价本金': 'Quote Asset',
    '第 1 步换币': 'Leg 1',
    '第 2 步过渡': 'Leg 2 (Cross)',
    '第 3 步回本金': 'Leg 3 (Exit)',
    '收益与成本构成账单（每一分钱怎么赚、怎么扣的一目了然）': 'PnL Waterfall Attribution (Gross Alpha vs. Execution Costs)',
    '多维净利润贡献榜': 'Multi-Dimensional Net PnL Attribution',
    '全部维度': 'All Dimensions',
    '按策略': 'By Strategy',
    '按币对': 'By Pair',
    '按交易所': 'By Exchange',
    '统计维度': 'Dimension',
    '名称': 'Name',
    '累计净盈亏 (USD)': 'Net Realized PnL (USD)',
    '信号 50 毫秒 / 150 毫秒后差价存活率实测': '50ms / 150ms Post-Signal Spread Decay Benchmarks',
    '套利路径': 'Route Key',
    '发现时净利': 'Initial Edge',
    '50ms 后残余': 'After 50ms',
    '150ms 后残余': 'After 150ms',
    '实测评估': 'Verdict',
    '极端行情三大自动保护盾（全天候防假差价陷阱、稳定币脱锚与单所故障）': 'Active Black-Swan Defense Shields (24/7 Fake-Spread, Depeg & Venue Fault Guards)',
    '风控自动拦截拒单记录': 'Automated Pre-Trade Risk Rejections',
    '测试触发一次假差价拦截': 'Test Fake-Spread Rejection',
    '拦截时间': 'Timestamp',
    '涉及路径': 'Route Key',
    '拦截原因说明': 'Rejection Reason',
    '系统安全通知与告警历史': 'Security & Risk Alert Feed',
    '全部标为已读': 'Acknowledge All',
    '时间': 'Time',
    '级别': 'Severity',
    '事件标题': 'Alert Title',
    '详细说明': 'Details',
    '第 1 步 · 配置交易所账号': 'Step 1 · Exchange Accounts',
    '添加 Binance / OKX / Bybit 账户': 'Bind Binance / OKX / Bybit Vault',
    '设置您使用的是模拟盘还是实盘 API Key、普通账户还是统一保证金账户 (UTA)，以及您的手续费折扣。': 'Configure Paper/Testnet/Mainnet mode, Classic vs. Unified Trading Account (UTA), and VIP fee tiers.',
    '去配置交易所账户 →': 'Configure Accounts →',
    '第 2 步 · 选择套利币对与深度': 'Step 2 · Pairs & Market Depth',
    '决定只跑哪些币、用哪些交易所': 'Choose Active Pairs, Venues & Depth',
    '比如设置 BTC 只用一档极速行情、ARB 山寨币只在币安和 Bybit 之间跑并用 20 档深度防滑点。没开启的币自动不订阅。': 'e.g., Run BTC on BBO fast feed and ARB across Binance/Bybit on L2 Top-20 depth. Idle pairs auto-unsubscribe.',
    '去设置套利币对 →': 'Configure Pair Rules →',
    '第 3 步 · 选择并启动套利策略': 'Step 3 · Launch Arbitrage Strategies',
    '开启搬砖 / 吃资金费率 / 三角套利': 'Stage Spatial / Funding / Triangular Bots',
    '支持一键套用成熟模板。建议新策略先选「模拟试跑（只算收益不真下单）」，观察赚钱后再切「正式运行」。': 'Instantiate institutional presets in 1 click. Start in Shadow Paper mode before promoting to Production Live.',
    '去管理套利策略 →': 'Manage Strategies →',
    '常用套利方案模板（点击即可一键添加到您的策略列表中）': 'Institutional Strategy Preset Marketplace (1-Click Instantiate)',
    '全部交易所': 'All Exchanges',
    '仅看 Binance (币安)': 'Binance Only',
    '仅看 OKX (欧易)': 'OKX Only',
    '仅看 Bybit': 'Bybit Only',
    '+ 新增交易所账户': '+ Add Exchange Account',
    '账户标识': 'Account ID',
    '账户名称 / 交易所': 'Label / Exchange',
    '当前环境': 'Environment',
    '账户模式': 'Margin Mode',
    '手续费优惠说明': 'Fee Tier & Token Discount',
    '现货手续费 (挂单/吃单)': 'Spot Fee (Maker/Taker)',
    '合约吃单费': 'Perp Taker Fee',
    '网络与时间同步': 'Health & Clock Sync',
    '第一步：选择全局默认盘口行情深度（点击卡片选择）': 'Step 1: Select Global Default Orderbook Depth Tier (Click Card to Select)',
    '1. 一档买一卖一极速行情 (BBO)': '1. Top-of-Book Best Bid/Offer (BBO)',
    '延迟最低 · 最省流量': 'Lowest Latency · Ultra-Light',
    '只接收最优买一价和卖一价。无需任何交易所高阶 L2 权限，适合 BTC、ETH 等盘口极厚的主流币小额快速套利。': 'Streams best bid & ask only. Requires zero VIP L2 permissions; ideal for ultra-fast BTC & ETH execution.',
    '2. 5 档买卖盘口深度 (L2-5档)': '2. 5-Level Orderbook Depth (L2 Top-5)',
    '日常默认推荐': 'Recommended Default',
    '所有交易所均免费开放。系统会综合前 5 档挂单数量计算真实成交均价，防止买一量不够导致滑点亏钱。': 'Free across all venues. Sweeps 5 book levels to compute true VWAP fill prices and prevent top-level slippage.',
    '3. 20 档买卖盘口深度 (L2-20档)': '3. 20-Level Orderbook Depth (L2 Top-20)',
    '山寨币 / 中大额推荐': 'Best for Altcoins & Larger Size',
    '适合挂单较薄的山寨币（如 ARB、XRP、DOGE）或单笔金额较大的订单，精准测算吃单深度。': 'Ideal for thinner altcoin books (ARB, XRP, DOGE) or larger ticket sizes requiring deep VWAP sweep protection.',
    '4. 50 档本地增量订单簿 (L2-50档)': '4. 50-Level Incremental Orderbook (L2-50)',
    '大资金专线模式': 'Institutional Colocation Mode',
    '在本地内存实时拼接 50 档深度并校验丢包序号（丢包自动重连校准），带宽消耗较高，适合云服务器专线环境。': 'Maintains local 50-level delta orderbooks with sequence gap validation & auto-resync; suited for dedicated cloud servers.',
    '行情推送速度': 'WebSocket Push Frequency',
    '实时极速推送 (有变动立即推送)': 'Real-Time Tick-by-Tick (Immediate)',
    '每 100 毫秒推送一次 (标准推荐)': 'Every 100ms (Balanced Default)',
    '每 1 秒推送一次 (低配服务器省流模式)': 'Every 1000ms (Low-Bandwidth Mode)',
    '100毫秒兼顾低延迟与 CPU 占用，适合绝大多数套利场景。': '100ms balances sub-frame responsiveness with low CPU overhead across multi-pair feeds.',
    '单条连接最多订阅频道数': 'Max Channels per WS Shard',
    '超过此数量时，系统会自动新建第 2、第 3 条连接分摊压力，防止被交易所断开。': 'Automatically spawns additional WS connection shards above this cap to avoid exchange disconnects.',
    '每次发送订阅指令包含几个币对': 'Topics per SUBSCRIBE Batch Frame',
    '建议保持 10（Bybit 官方规定单次订阅请求不能超过 10 个）。': 'Keep at 10 (enforces Bybit V5 max 10 args per subscription control frame).',
    '保存行情订阅设置': 'Save Subscription Settings',
    '当前系统实际正在订阅的交易所频道清单（未启用的币对已自动退订）': 'Active Native Exchange Subscription Channels (Disabled Pairs Auto-Unsubscribed)',
    '币对': 'Trading Pair',
    '现货/合约': 'Instrument',
    '采用的深度档位': 'Active Depth Tier',
    '实际发送给交易所的频道名': 'Native Exchange WS Channel',
    '从交易所官网同步最新精度规则': 'Sync Live Exchange Precision Specs',
    '最小价格变动': 'Price Tick',
    '最小数量单位': 'Lot Step',
    '每张合约面值': 'Contract Multiplier',
    '最低下单金额': 'Min Notional',
    '资金费结算间隔': 'Funding Interval',
    '充币/提币状态': 'Wallet Status',
    '全部状态': 'All Statuses',
    '仅看已启用': 'Enabled Only',
    '仅看已停用': 'Disabled Only',
    '+ 新增套利币对': '+ Add Pair Rule',
    '启用开关': 'Active Toggle',
    '分类': 'Category',
    '允许套利的现货账户': 'Allowed Spot Accounts',
    '允许套利的合约账户': 'Allowed Perp Accounts',
    '采用行情深度': 'Depth Tier',
    '最低净利要求': 'Min Net Edge',
    '单笔金额上限': 'Max Order USD',
    '禁止交易方向': 'Blocked Directions',
    '当前已配置的策略列表': 'Configured Strategy Instances',
    '新策略建议先「模拟试跑」，确认赚钱后再切「正式运行」': 'Start new strategies in Shadow Paper mode before promoting to Production Live',
    'ⓘ 策略详解说明': 'ⓘ Strategy Guide',
    '+ 从模板添加策略': '+ Add from Preset',
    '策略名称': 'Strategy Instance',
    '当前运行阶段': 'Lifecycle Stage',
    '监控套利币对': 'Assigned Pairs',
    '单笔下单额': 'Order Size',
    '信号存活率': '50ms Survival',
    '策略模拟回测（测算在您的网络延迟和手续费下能否赚钱）': 'Latency-Aware Event Backtester (Simulate RTT Decay & Fee Schedule)',
    '测试交易币对': 'Target Trading Pair',
    '选择策略交易方式': 'Strategy Execution Mode',
    '跨所双边同时吃单 (速度快，付双边吃单手续费)': 'Cross-CEX Taker-Taker (Fastest IOC, Dual Taker Fees)',
    '一所先挂单、成交后另一所对冲 (省手续费/享返佣)': 'Cross-CEX Maker-Taker (Passive Maker Rebate + IOC Hedge)',
    '服务器到交易所网络延迟 (毫秒)': 'Server-to-Exchange RTT Latency (ms)',
    '东京/香港/新加坡云服务器一般为 5~25 毫秒。': 'Tokyo / HK / Singapore cloud instances typically measure 5~25 ms.',
    '最低净利润门槛 (bps，万分之几)': 'Min Net Profit Threshold (bps)',
    '4 bps = 万分之 4 (0.04%) 净利润。': '4 bps = 0.04% net edge after all fees.',
    '单边交易手续费 (bps)': 'Single-Leg Fee Rate (bps)',
    '7.5 bps = 0.075%（如币安使用 BNB 抵扣后的现货吃单费率）。': '7.5 bps = 0.075% (e.g., Binance Spot Taker with BNB discount).',
    '模拟回放行情次数': 'Replay Tick Sample Count',
    '开始运行回测': 'Run Simulation Backtest',
    '点击上方【开始运行回测】查看成交笔数、因网络延迟错失的订单数、胜率与预计净收益。': 'Click [Run Simulation Backtest] above to inspect executed trades, latency-missed signals, win rate, and net PnL.',
    '发起跨交易所资金调拨': 'Initiate Protected Cross-Exchange Capital Transfer',
    '从哪个交易所转出': 'Source Exchange',
    '转入到哪个交易所': 'Destination Exchange',
    '划转币种': 'Transfer Asset',
    '划转数量': 'Amount',
    '系统将自动匹配双端开放且手续费最低的转账网络。': 'Automatically routes via the lowest-fee open blockchain across both exchanges.',
    '提交跨所资金划转': 'Submit Protected Transfer',
    '跨所划转在途记录与账户余额核对': 'In-Flight Cross-Chain Transfers & Ledger Reconciliation',
    '核对本地账本与交易所余额是否一致': 'Reconcile Exchange Balances',
    '单号': 'Tx ID',
    '币种与区块链网络': 'Asset & Chain',
    '划转方向': 'Direction',
    '转出数量': 'Gross Amount',
    '链上提币费': 'Chain Fee',
    '实际到账数量': 'Net Arrival',
    '当前状态': 'Status',
    '各币种现货库存与合约保值空单覆盖表': 'Aggregate Spot Working Inventory & 1x Perp Short Hedge Coverage',
    '一键开启 100% 底仓保值对冲': 'Sync 100% Base-Inventory Hedge',
    '关闭底仓对冲': 'Close Macro Hedge',
    '全部交易所现货总库存': 'Total Spot Inventory',
    '已开立保值合约空单': 'Macro Perp Short Qty',
    '未对冲风险敞口 ($)': 'Unhedged Beta ($)',
    '保值覆盖率': 'Hedge Coverage',
    '一、日常交易风控限额（交易员可在最高红线范围内调整）': '1. Operational Risk Limits (Adjustable by QuantOperator within Master Ceilings)',
    '单笔订单最大金额 (USD)': 'Max Single-Order Notional (USD)',
    '超过此金额的套利单会被自动拦截。': 'Orders exceeding this notional are blocked pre-trade.',
    '合约总持仓金额上限 (USD)': 'Max Total Exposure Notional (USD)',
    '所有期现对冲仓位加起来不能超过此金额。': 'Aggregate hedged derivatives exposure cap.',
    '每日最大亏损自动停机线 (USD)': 'Daily Max Drawdown Kill-Switch (USD)',
    '当日累计回撤达到该金额时，系统立即自动熔断停机保护本金。': 'Automatically trips global circuit breaker if intraday drawdown hits this threshold.',
    '行情过期超时限制 (毫秒)': 'Max Orderbook Staleness (ms)',
    '若某交易所超过 8 秒没推新价格，禁止在该所下单。': 'Blocks execution on any venue whose WebSocket book is older than this threshold.',
    '连续下单失败自动停机次数': 'Max Consecutive Leg Failures',
    '连续出现单边拒单达到此次数立即停机排查。': 'Trips circuit breaker after N consecutive rejected legs.',
    '同一路径重复下单间隔 (毫秒)': 'Per-Route Cooldown (ms)',
    '防止在同一毫秒对同一盘口重复发单。': 'Prevents duplicate firing on the same orderbook snapshot.',
    '保存日常风控设置': 'Save Operational Risk Limits',
    '二、风控总监最高安全红线与黑天鹅保护（仅「风控总监 / 超级管理员」可修改）': '2. RiskOfficer Master Ceilings & Black-Swan Guards (RiskOfficer / SuperAdmin Only)',
    '临时隔离/恢复 Bybit 交易所': 'Toggle Bybit Fault Isolation',
    '单笔金额绝对上限红线 ($)': 'Hard Order Notional Ceiling ($)',
    '交易操作员在上方填写的单笔金额绝不能超过此红线。': 'QuantOperators receive HTTP 403 if operational limits exceed this hard ceiling.',
    '总持仓绝对上限红线 ($)': 'Hard Total Exposure Ceiling ($)',
    '单日亏损绝对红线 ($)': 'Hard Daily Drawdown Ceiling ($)',
    '异常假差价拦截上限 (bps)': 'Fake-Spread Trap Ceiling (bps)',
    '150 bps = 1.5%。跨所现货差价超过 1.5% 通常是某所暂停充提导致的假差价，自动拒单防被套。': '150 bps = 1.50%. Rejects suspicious cross-venue spreads caused by suspended wallets.',
    '稳定币脱锚停机线 (bps)': 'Stablecoin Depeg Breaker (bps)',
    'USDC/FDUSD 偏离 1 美元超过 0.35% 时立即停止交易。': 'Halts trading immediately if USDC/USDT or FDUSD/USDT deviates > 0.35% from $1.00.',
    '极端插针波动保护阈值 (bps/秒)': 'Flash-Volatility Toxicity Guard (bps/s)',
    '行情每秒剧烈跳动超限时自动暂停挂单。': 'Pauses entry during extreme flash-crash tick velocity.',
    '保存最高安全红线': 'Save Master Risk Ceilings',
    '飞书 / Telegram / Slack 机器人告警通知配置': 'Feishu / Telegram / Slack Webhook Alert Channels',
    '发送一条测试通知': 'Send Test Webhook',
    '飞书 (Feishu / Lark) 群机器人 Webhook 地址': 'Feishu / Lark Bot Webhook URL',
    'Slack 频道 Webhook 地址': 'Slack Incoming Webhook URL',
    'Telegram 机器人 Token': 'Telegram Bot Token',
    'Telegram 接收消息 Chat ID': 'Telegram Target Chat ID',
    '发生单边失败自动回滚时通知我': 'Notify on single-leg failure & emergency rollback',
    '触发风控熔断停机时紧急通知我': 'Notify on global risk circuit breaker trip',
    '跨所余额严重失衡需要划转时提醒我': 'Notify when cross-exchange inventory skew requires rebalancing',
    '保存通知设置': 'Save Alert Settings',
    '四级岗位权限对照说明表': '4-Tier Enterprise RBAC Permission Matrix',
    '角色名称': 'RBAC Role',
    '适用人员': 'Target Persona',
    '查看实时行情与报表': 'View Desk & Analytics',
    '配置套利币对与策略参数': 'Configure Pairs & Strategies',
    '修改最高风控红线': 'Modify Master Risk Ceilings',
    '添加/修改交易所 API 私钥': 'Manage AES-256 API Keys',
    '系统负责人 / 老板': 'Desk Principal / System Owner',
    '独立风控专员': 'Independent Risk Manager',
    '日常盯盘交易员': 'Execution Quant / Trader',
    '财务对账 / 股东查看': 'Finance / External Auditor',
    '✓ 允许': '✓ Allowed',
    '✓ 允许 (受红线约束)': '✓ Allowed (Ceiling-Bounded)',
    '✕ 禁止': '✕ Denied',
    '✕ 禁止突破红线': '✕ Denied (HTTP 403)',
    '✕ 禁止任何修改': '✕ Read-Only',
    '系统内置后台账号列表': 'Provisioned Operator Accounts',
    '登录账号': 'Username',
    '姓名 / 岗位': 'Display Name',
    '所属角色': 'Assigned Role',
    '账号状态': 'Status',
    '配置修改历史备份（改错参数可随时点「恢复此版本」一键还原）': 'SQLite Configuration Version Snapshots (1-Click Point-in-Time Rollback)',
    '恢复出厂默认配置': 'Reset Factory Defaults',
    '版本号': 'Version',
    '保存时间': 'Timestamp',
    '修改人': 'Actor',
    '修改内容说明': 'Change Summary',
    '后台操作审计日志（记录每一次后台操作行为）': 'Immutable Admin Audit Trail',
    '操作人': 'Actor',
    '配置版本': 'Config Ver',
    '所属菜单': 'Category',
    '操作动作': 'Action',
    '详细变更记录': 'Audit Summary',
    '编辑套利币对规则': 'Edit Trading Pair Routing Rule',
    '✕ 关闭': '✕ Close',
    '取消': 'Cancel',
    '保存币对规则': 'Save Pair Rule',
    '配置交易所账户': 'Configure Exchange Account',
    '保存账户设置': 'Save Account',
    '编辑套利策略参数': 'Edit Strategy Instance Parameters',
    'ⓘ 查看该策略说明': 'ⓘ View Strategy Guide',
    '保存策略配置': 'Save Strategy',
    '策略详解：这 5 种策略到底是怎么赚钱的？': 'Strategy Guide: How Each of the 5 Arbitrage Strategies Works',
    '1. 跨所现货搬砖': '1. Cross-CEX Taker',
    '2. 跨所挂单搬砖': '2. Maker-Taker Rebate',
    '3. 期现套利吃利息': '3. Funding Carry',
    '4. 单所三角套利': '4. Triangular Cycle',
    '5. 平衡仓位与刷VIP': '5. Rebalance & VIP',
    '看明白了，关闭': 'Got It, Close',
    // v3.0 Distributed Worker Fleet & Strategy Scheduler static strings
    '在线 arb-worker 交易节点': 'Online arb-worker Execution Nodes',
    '自动心跳上报': 'Auto Heartbeat',
    '防脑裂租约锁与自动漂移': 'Split-Brain Fencing Lease & Auto-Failover',
    '自动故障转移已开启': 'Auto-Failover Enabled',
    '自动故障转移已关闭': 'Auto-Failover Disabled',
    '单调递增 Lease Epoch 杜绝断网双节点重复发单': 'Monotonic Lease Epoch mathematically prevents duplicate orders during partitions',
    '跨节点全局敞口配额使用': 'Cluster-Wide Sliced Exposure Quota Usage',
    '额度动态切分': 'Dynamic Quota Slicing',
    '各机房 arb-worker 执行节点实时心跳、交易所网络延迟与承载策略': 'Multi-Region arb-worker Nodes: Heartbeats, Exchange RTTs & Leased Strategies',
    '去管理后台分配策略到节点 →': 'Schedule Strategies onto Workers →',
    '执行节点 ID / 机房': 'Worker Node ID / Region',
    '状态': 'Status',
    '防脑裂租约代次': 'Fencing Epoch',
    '各交易所实测 RTT 延迟': 'Measured Exchange RTTs',
    'CPU / 分片核': 'CPU / Shards',
    '分摊敞口配额': 'Sliced Exposure Cap',
    '当前承载策略实例': 'Leased Strategy Instances',
    '成交 / 净盈亏': 'Fills / Net PnL',
    '最近节点故障自动漂移与策略热迁移记录': 'Recent Dead-Node Auto-Failover & Live Strategy Migration Trail',
    '发生时间': 'Timestamp',
    '原执行节点 → 新接管节点': 'Source Worker → Target Worker',
    '新租约代次': 'New Fencing Epoch',
    '迁移触发原因': 'Trigger Reason',
    '一、已注册在线 arb-worker 交易执行节点集群': '1. Registered Autonomous arb-worker Execution Fleet',
    '开启节点宕机自动故障漂移 (Auto-Failover · 10s 租约锁)': 'Enable Dead-Node Auto-Failover (10s Fencing Lease TTL)',
    '节点 ID / 所在机房': 'Worker ID / Region & Zone',
    '监听地址': 'Endpoint',
    '节点状态': 'Node Status',
    '租约代次': 'Lease Epoch',
    '交易所实测 RTT 延迟': 'Measured Exchange RTT Probes',
    'CPU / 内存 / 分片': 'CPU / RAM / Shards',
    '动态切分敞口上限': 'Sliced Exposure Quota',
    '已分配策略数': 'Leased Strategies',
    '节点运维与容灾演练': 'Maintenance Drain & Failover Drill',
    '二、策略 → 执行节点可视化分配与热迁移调度表': '2. Strategy → Worker Placement & Live Migration Matrix',
    '可指定任意策略固定跑在某台机器上，或交由系统按「离目标交易所延迟最低 / 负载最轻」自动分配': 'Pin any strategy to a specific host or auto-schedule via Lowest Exchange RTT Affinity / Least-Loaded balancing',
    '主亲和交易所': 'Primary Venue Affinity',
    '当前运行节点': 'Active Leased Worker',
    '防脑裂租约 Epoch': 'Fencing Lease Epoch',
    '选择分配调度策略': 'Placement Policy',
    '指定目标执行节点': 'Target Execution Worker',
    '三、节点宕机自动漂移与在线热迁移审计流水': '3. Immutable Auto-Failover & Live Lease Migration Audit Log',
    '策略实例': 'Strategy Instance',
    '迁出节点 → 接管节点': 'Evicted / Drained → New Owner',
    '新 Fencing Epoch': 'New Fencing Epoch',
    '触发原因': 'Migration Trigger'
};

function applyStaticDomTranslation() {
    document.documentElement.lang = isEn() ? 'en' : 'zh-CN';
    document.title = isEn()
        ? 'ArbitrageOS v4.0 — Read-Only Real-Time Quantitative Observation & Audit Desk'
        : 'ArbitrageOS v4.0 — 独立只读实时量化行情与收益观测台';

    // 1. Translate callout banners cleanly while preserving HTML formatting
    document.querySelectorAll('.help-callout').forEach(el => {
        if (el._origZhHtml === undefined) {
            el._origZhHtml = el.innerHTML;
        }
        if (!isEn()) {
            if (el.innerHTML !== el._origZhHtml) el.innerHTML = el._origZhHtml;
            return;
        }
        for (const [zhKey, enHtml] of CALLOUT_EN_MAP) {
            if (el._origZhHtml.includes(zhKey)) {
                if (el.innerHTML !== enHtml) el.innerHTML = enHtml;
                break;
            }
        }
    });

    // 2. Translate placeholder & title attributes
    document.querySelectorAll('[placeholder],[title]').forEach(el => {
        if (el.hasAttribute('placeholder')) {
            if (el._origPh === undefined) el._origPh = el.getAttribute('placeholder');
            const target = isEn() ? (STATIC_ATTR_EN[el._origPh] || el._origPh) : el._origPh;
            if (el.getAttribute('placeholder') !== target) el.setAttribute('placeholder', target);
        }
        if (el.hasAttribute('title')) {
            if (el._origTitle === undefined) el._origTitle = el.getAttribute('title');
            const target = isEn() ? (STATIC_ATTR_EN[el._origTitle] || el._origTitle) : el._origTitle;
            if (el.getAttribute('title') !== target) el.setAttribute('title', target);
        }
    });

    // 3. Walk static text nodes without disturbing dynamic element IDs or event listeners
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, null);
    let node;
    while ((node = walker.nextNode())) {
        const pTag = node.parentElement?.tagName;
        if (pTag === 'SCRIPT' || pTag === 'STYLE') continue;
        if (node.parentElement?.closest('.help-callout')) continue;

        if (node._origZhText === undefined) {
            const normInit = node.nodeValue.trim().replace(/\s+/g, ' ');
            if (STATIC_TEXT_EN[normInit]) {
                node._origZhText = node.nodeValue;
                node._normZhKey = normInit;
            } else {
                node._origZhText = null;
            }
        }

        if (node._origZhText) {
            if (isEn()) {
                const lead = (node._origZhText.match(/^\s*/) || [''])[0];
                const trail = (node._origZhText.match(/\s*$/) || [''])[0];
                const translated = lead + STATIC_TEXT_EN[node._normZhKey] + trail;
                if (node.nodeValue !== translated) node.nodeValue = translated;
            } else if (node.nodeValue !== node._origZhText) {
                node.nodeValue = node._origZhText;
            }
        }
    }
}

/**
 * 应用外观主题：默认严格跟随操作系统 prefers-color-scheme，仅在 URL 显式传入 ?theme=light|dark 预览参数时覆盖。
 */
function applyAppearance() {
    const previewTheme = _searchParams.get('theme');
    if (previewTheme === 'dark' || previewTheme === 'light') {
        document.documentElement.dataset.theme = previewTheme;
    } else {
        delete document.documentElement.dataset.theme;
    }
}

function toggleAdminTheme() {
    applyAppearance();
}

// v4.0 Enterprise Auth & Separated Services Static Translation Patch
Object.assign(STATIC_TEXT_EN, {
    '累计净利润 (USD)': 'Net profit (USD)',
    '策略概况': 'Strategies',
    '实盘运行看板 →': 'Live strategy monitor →',
    'Hyperliquid 金库 (HLP)': 'Hyperliquid vault (HLP)',
    '系统状态': 'System status',
    '行情与收益 · 只读观测': 'Read-only markets and returns',
    '全部模块': 'All',
    '实时仓位': 'Positions',
    '委托订单': 'Orders',
    '成交记录': 'Fills',
    '全部订单状态': 'All order statuses',
    '仅当前挂单': 'Open orders',
    '已撤单 / 拒单': 'Canceled / rejected',
    '交易所实时合约仓位': 'Open contracts',
    '未实现浮动净盈亏': 'Unrealized PnL',
    '当前挂单 / 历史委托': 'Open / total orders',
    '实盘策略': 'Live strategies',
    '成交 / 回滚 / 持仓': 'Fills / rollbacks / positions',
    '累计净盈亏（扣费后）': 'Net realized PnL',
    '实盘交易所可用资金': 'Live exchange balance',
    '对冲持仓': 'Hedged positions',
    '成交与回滚': 'Fills and rollbacks',
    '成交流水': 'Executions',
    '碎币余额': 'Dust balances',
    '三角套利路径': 'Triangular routes',
    '告警历史': 'Alerts',
    '合并重复': 'Group repeats',
    '风控拒单': 'Risk rejections',
    '风控状态': 'Risk status',
    '告警历史 / 风控拒单 / 风控状态': 'Alerts / Risk rejections / Risk status',
    '分片队列': 'Shard queues',
    '策略沙箱': 'Sandboxes',
    '运行平面': 'Runtime planes',
    '执行节点': 'Workers',
    '迁移记录': 'Migrations',
    '全部策略明细': 'All strategy records',
    '全部策略明细 →': 'All strategy records →',
    '刷新': 'Refresh',
    '策略': 'Strategy',
    '重置筛选': 'Reset filters',
    '上一页': 'Previous',
    '下一页': 'Next',
    '持仓币对 / 交易所': 'Pair / Exchange',
    '交易所账本 →': 'Exchange ledger →',
    '策略监控': 'Strategy monitor',
    '独立系统管理与调度后台': 'Standalone Admin & Fleet Console',
    '独立只读实时观测终端': 'Standalone Read-Only Observation Desk',
    '登录企业管理后台': 'Sign In to Admin Console',
    '登录实时观测台': 'Sign In to Observation Desk',
    '管理员 / 交易员登录账号': 'Operator Username',
    '观测员 / 审计员登录账号': 'Observer Username',
    '登录密码': 'Password',
    '修改密码': 'Change Password',
    '退出登录': 'Sign Out',
    '+ 新增系统账号': '+ New Operator Account',
    '刷新会话': 'Refresh Sessions',
    '系统账号管理（SQLite 持久化 · PBKDF2-HMAC-SHA256 盐值加密）': 'Operator Directory (SQLite Persisted · PBKDF2-HMAC-SHA256)',
    '当前在线登录会话监控（支持一键强制踢下线）': 'Active Login Sessions (Real-Time Revocation)',
    '允许访问的服务端': 'Permitted Services',
    '最近登录时间': 'Last Login',
    '会话 ID': 'Session ID',
    '登录门户': 'Portal',
    '登录时间': 'Signed In At',
    '过期时间': 'Expires At',
    '只读观测隔离实例': 'Isolated Read-Only Instance',
    'ⓘ 6大策略原理说明': 'ⓘ 6-Strategy Encyclopedia',
    'ⓘ 查看 6 大策略原理': 'ⓘ 6-Strategy Guide',
    'ⓘ 策略原理': 'ⓘ Strategy Guide',
    '零散碎币余额与单所三角闭环明细': 'Residual Dust Balances & Single-Venue Triangular Cycles',
    '规则量化到期实盘验真 & 列式 Parquet 特征采集进度': 'Quant Markout Verification & Columnar Parquet Collector',
    '导出 Excel / CSV 对账单': 'Export Excel / CSV Blotter',
    '导出 CSV 对账单': 'Export CSV Blotter',
    '修改 Desk-API 地址…': 'Configure Desk-API…',
    '完成': 'Done',
    '取消': 'Cancel',
    '总览': 'Overview',
    '机会': 'Signals',
    '行情': 'Markets',
    '持仓': 'Positions',
    '目录': 'More',
    '集群运行实况与模拟盘演练台（无需切出管理后台即可执行演练与日常运维）': 'Live Cluster Health & Paper-Mode Operations Drill Bar'
});

/**
 * 关闭顶栏展开的账号与网关选项下拉菜单。
 */
function closeTopbarMenus() {
    document.querySelectorAll('.topbar-menu[open]').forEach(el => el.removeAttribute('open'));
}

// 高度足够时平铺各组入口，小窗口和手机按组展开。
const EXPANDED_DESK_NAV = '(min-width: 900px) and (min-height: 47rem)';

/** 同步分组可见性和读屏状态。 */
function setDeskGroupOpen(group, open) {
    group.classList.toggle('open', open);
    group.querySelector('.nav-group-btn').setAttribute('aria-expanded', String(open));
}

/** 进入页面时展开所属组，桌面保留其他组的选择，跨越布局断点时重新排布。 */
function showDeskNavigation(resetLayout = false) {
    const expanded = window.matchMedia(EXPANDED_DESK_NAV).matches;
    const activeGroup = menuPages.get(currentView).groupId;
    for (const group of document.querySelectorAll('#nav-desk-menu .nav-group')) {
        const active = group.id === activeGroup;
        group.classList.toggle('has-active', active);
        if (active || !expanded || resetLayout) setDeskGroupOpen(group, active || expanded);
    }
}

/** 桌面独立收起分组，小窗口展开时只保留当前组。 */
function toggleSidebarGroup(groupId) {
    const target = document.getElementById(groupId);
    const open = !target.classList.contains('open');
    if (open && !window.matchMedia(EXPANDED_DESK_NAV).matches) {
        for (const group of document.querySelectorAll('#nav-desk-menu .nav-group.open')) {
            setDeskGroupOpen(group, false);
        }
    }
    setDeskGroupOpen(target, open);
}

/**
 * 实时机会信号页两级一键分段 Tab 配置（顶层 5 个大类单行胶囊，选中具体大类时按需展开 2~5 个细分算法胶囊）。
 */
const OPP_FILTER_GROUPS = {
    all: { zh: '全部信号', en: 'All Signals', algos: [] },
    cat_spread: {
        zh: '跨所价差',
        en: 'Cross-Venue Spread',
        algos: [
            { key: 'cat_spread', zh: '全部跨所价差', en: 'All Spread' },
            { key: 'perp_spatial', zh: '双永续价差', en: 'Dual-Perp' },
            { key: 'maker_taker', zh: '主从挂单', en: 'Maker-Taker' },
            { key: 'basis_mr', zh: '基差回归', en: 'Z-Score MR' },
            { key: 'spatial_spot', zh: '跨所现货', en: 'Spot Taker' }
        ]
    },
    cat_funding: {
        zh: '资金费率',
        en: 'Funding Carry',
        algos: [
            { key: 'cat_funding', zh: '全部费率类', en: 'All Funding' },
            { key: 'cross_funding', zh: '双永续费率差', en: 'Cross-Perp Funding' },
            { key: 'spot_funding', zh: '同所期现吃息', en: 'Spot-Perp Carry' }
        ]
    },
    cat_cycle: {
        zh: '单所与插针',
        en: 'Cycle & Sniper',
        algos: [
            { key: 'cat_cycle', zh: '全部环路与插针', en: 'All Cycle & Sniper' },
            { key: 'stable_bridge', zh: '稳定币桥梁', en: 'Stablecoin FX' },
            { key: 'triangular', zh: '单所三角', en: 'Triangular' },
            { key: 'dislocation', zh: '插针狙击', en: 'Wick Sniper' }
        ]
    },
    cat_quant: {
        zh: '量化与 AI',
        en: 'Quant & AI',
        algos: [
            { key: 'cat_quant', zh: '全部量化与 AI', en: 'All Quant & AI' },
            { key: 'quant_xs', zh: '截面多空', en: 'XS Momentum' },
            { key: 'quant_obi', zh: '盘口反转', en: 'OBI Reversal' },
            { key: 'quant_breakout', zh: '突破 CTA', en: 'Vol Breakout' },
            { key: 'quant_ml', zh: '机器学习 GBDT', en: 'Auto-ML GBDT' },
            { key: 'quant_hl_cascade', zh: '链上强平瀑布', en: 'On-Chain Cascade' }
        ]
    }
};

/**
 * 反查指定机会筛选键归属的顶层大类键名。
 * @param {string} filterKey 机会筛选键
 * @returns {string}
 */
function resolveOppCategoryKey(filterKey) {
    if (!filterKey || filterKey === 'all') return 'all';
    if (OPP_FILTER_GROUPS[filterKey]) return filterKey;
    for (const [catKey, cfg] of Object.entries(OPP_FILTER_GROUPS)) {
        if (cfg.algos.some(a => a.key === filterKey)) {
            return catKey;
        }
    }
    return 'all';
}

/**
 * 判断单条机会信号是否命中当前选中的大类或细分算法筛选键。
 * @param {string} algoKey 信号归属算法键
 * @param {string} strategyLower 策略类型小写名
 * @returns {boolean}
 */
function matchesOppFilter(algoKey, strategyLower) {
    if (oppFilterType === 'all') return true;
    const catCfg = OPP_FILTER_GROUPS[oppFilterType];
    if (catCfg && catCfg.algos.length > 0) {
        return catCfg.algos.some(a => a.key === algoKey);
    }
    return algoKey === oppFilterType || strategyLower.includes(oppFilterType);
}

/**
 * 渲染实时机会信号页的 5 大类分段 Tab 与按需展开的细分算法分段 Tab。
 */
function renderOppFilterTabs() {
    const activeCat = resolveOppCategoryKey(oppFilterType);
    const catBar = document.getElementById('seg-opp-cat');
    if (catBar) {
        catBar.innerHTML = Object.entries(OPP_FILTER_GROUPS).map(([catKey, cfg]) => {
            const active = catKey === activeCat;
            const label = escapeHtml(isEn() ? cfg.en : cfg.zh);
            return `<button type="button" class="inline-seg-btn${active ? ' active' : ''}" aria-pressed="${active}" onclick="setOppFilter('${catKey}')">${label}</button>`;
        }).join('');
    }
    const subBar = document.getElementById('seg-opp-filter');
    if (!subBar) return;
    const catCfg = OPP_FILTER_GROUPS[activeCat];
    if (!catCfg || catCfg.algos.length === 0) {
        subBar.classList.add('hidden');
        subBar.innerHTML = '';
        return;
    }
    subBar.classList.remove('hidden');
    subBar.innerHTML = catCfg.algos.map(item => {
        const active = item.key === oppFilterType;
        const label = escapeHtml(isEn() ? item.en : item.zh);
        return `<button type="button" class="inline-seg-btn${active ? ' active' : ''}" aria-pressed="${active}" onclick="setOppFilter('${item.key}')">${label}</button>`;
    }).join('');
}

/**
 * 更新页内单行分段控制器（Segmented Control）的选中高亮状态。
 * @param {string} containerId 分段容器 DOM ID
 * @param {string} val 选中项 data-val 值
 */
function setInlineSegActive(containerId, val) {
    document.querySelectorAll(`#${containerId} .inline-seg-btn`).forEach(b => {
        const isCurrent = b.getAttribute('data-val') === val;
        b.classList.toggle('active', isCurrent);
        b.setAttribute('aria-pressed', String(isCurrent));
    });
}

/**
 * 按大类或细分算法一键筛选实时机会信号表。
 * @param {string} val 大类键、算法键或 'all'
 */
function setOppFilter(val) {
    oppFilterType = val;
    renderOppFilterTabs();
    if (latestState) renderOpportunities(latestState.recent_opportunities || [], latestState.stats?.opportunities_detected || 0);
}

/**
 * 从算法对比榜一键跳转至对应算法的实时机会信号单页并自动展开对应分类 Tab。
 * @param {string} algoKey 算法标识
 */
function jumpToAlgoOpportunities(algoKey) {
    setOppFilter(algoKey);
    switchView('desk-opportunities');
}

/**
 * 按现货或永续市场类型一键切换实时买卖盘口表分段 Tab。
 * @param {string} val 市场类型标识
 */
function setBookFilter(val) {
    bookFilterType = val;
    setInlineSegActive('seg-book-filter', val);
    if (latestState) renderBooksAndFunding(latestState.books || [], latestState.funding || []);
}

/**
 * 按执行结果状态一键切换历史成交流水表分段 Tab。
 * @param {string} val 成交状态标识
 */
function setExecFilter(val) {
    execFilterType = val;
    setInlineSegActive('seg-exec-filter', val);
    if (latestState) renderOmsAndTriangles(latestState.dust || [], latestState.discovered_triangles || [], latestState.recent_executions || []);
}

/**
 * 按统计维度一键切换收益归因表分段 Tab。
 * @param {string} val 归因维度标识
 */
function setAttrDim(val) {
    attrDimFilter = val;
    setInlineSegActive('seg-attr-dim', val);
    if (latestState) renderWaterfallAndDecay(latestState.waterfall || {}, latestState.alpha_decay || {});
}


/** 统一更新分组、页面名称和搜索说明，保留当前展开状态和数字角标。 */
function localizeNavigation() {
    const language = isEn() ? 'en' : 'zh';
    for (const [id, group] of Object.entries(DESK_MENU_GROUPS)) {
        const element = document.getElementById(id);
        const [label, hint] = group[language];
        setText(element.querySelector('.nav-group-btn .nav-title'), label);
        element.querySelector('.nav-group-btn').title = hint;
        for (const button of element.querySelectorAll('.nav-sub-btn')) {
            const page = group.pages[button.dataset.view];
            setText(button.querySelector('.nav-title'), page[language][0]);
        }
    }
    const field = document.getElementById('nav-query');
    field.placeholder = t('搜索页面或标签', 'Find a page or tab');
    field.setAttribute('aria-label', t('搜索页面和标签', 'Search pages and tabs'));
    renderMenuMatches();
}

/** 优先展示名称和标签命中的入口，再按原名称、分组与页面用途补充结果。 */
function findMenuMatches(query) {
    const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length) return [];
    const direct = [];
    const related = [];
    const matches = labels => {
        const text = labels.join(' ').toLowerCase();
        return words.every(word => text.includes(word));
    };
    for (const [view, page] of menuPages) {
        const titles = [page.zh[0], page.en[0]];
        const group = DESK_MENU_GROUPS[page.groupId];
        const item = { view, tab: '', ...getMenuPage(view) };
        const tabs = Object.entries(page.tabs || {});
        const sectionMatch = tabs.some(([, labels]) => matches(labels));
        const titleMatch = matches(titles);
        if (titleMatch && !sectionMatch) {
            direct.push(item);
            continue;
        }
        let tabFound = false;
        for (const [tab, labels] of tabs) {
            // 页名也含检索词时，只列出自身命中的标签，确保回车能直达对应明细。
            const subject = titleMatch ? labels : [...titles, ...labels];
            if (!matches(subject)) continue;
            const title = t(labels[0], labels[1]);
            direct.push({ view, tab, title, description: item.category + ' / ' + item.title });
            tabFound = true;
        }
        if (tabFound) continue;
        if (matches([...titles, page.terms, page.zh[1], page.en[1], group.zh[0], group.en[0]])) related.push(item);
    }
    return direct.concat(related);
}

/** 在侧栏原位显示匹配项。检索文本只在本地用于筛选页面。 */
function renderMenuMatches() {
    const query = document.getElementById('nav-query').value.trim();
    const results = document.getElementById('nav-matches');
    document.getElementById('nav-desk-menu').hidden = Boolean(query);
    results.hidden = !query;
    if (!query) {
        setHtml(results, '');
        setText('nav-query-status', '');
        return;
    }
    const items = findMenuMatches(query);
    setText('nav-query-status', t(`找到 ${items.length} 个入口`, `${items.length} matches`));
    const html = items.map(item => `
        <button type="button" class="nav-result" data-target="${item.view}" data-tab="${item.tab}" onclick="openMenuMatch(this)">
            <strong>${escapeHtml(item.title)}</strong>
            <span>${escapeHtml(item.description)}</span>
        </button>`).join('');
    const empty = t('没找到对应页面，试试更短的关键词。', 'No matches. Try a shorter keyword.');
    setHtml(results, html || `<p class="nav-empty">${empty}</p>`);
}

/** 清空搜索并恢复完整菜单。 */
function resetMenuSearch() {
    const field = document.getElementById('nav-query');
    if (!field.value) return;
    field.value = '';
    renderMenuMatches();
}

/** 方向键切换结果，回车跳转，退出键先清空输入再关闭抽屉。 */
function handleMenuSearchKey(event) {
    if (event.isComposing) return;
    const field = document.getElementById('nav-query');
    const buttons = Array.from(document.querySelectorAll('#nav-matches button'));
    const index = buttons.indexOf(event.target);
    if (event.key === 'Escape' && field.value) {
        event.stopPropagation();
        event.preventDefault();
        resetMenuSearch();
        field.focus();
    } else if (event.key === 'Enter' && event.target === field) {
        event.preventDefault();
        buttons[0]?.click();
    } else if (event.key === 'ArrowDown' && buttons.length) {
        event.preventDefault();
        buttons[Math.min(index + 1, buttons.length - 1)].focus();
    } else if (event.key === 'ArrowUp' && index >= 0) {
        event.preventDefault();
        (buttons[index - 1] || field).focus();
    }
}

/** 跳转到目标页面和数据标签，沿用原有订阅和权限判断。 */
function openMenuMatch(button) {
    const { target, tab } = button.dataset;
    switchView(target);
    if (tab && target === 'desk-strategy-records') {
        changeStrategyRecordTab(tab);
    } else if (tab && target === 'desk-exchange-ledger') {
        setDeskLedgerSection(tab);
    } else if (tab) {
        selectDataTab(document.getElementById(`${target}-tab-${tab}`));
    }
    document.getElementById('adm-page-title').focus({ preventScroll: true });
}

/** 更新页头的所属分组、标题和当前观测范围。 */
function updateDeskHeader(viewId) {
    const page = getMenuPage(viewId);
    setText('adm-breadcrumb-path', page.category);
    setText('adm-page-title', page.title);
    setText('adm-page-desc', page.description);
    document.getElementById('adm-page-title').title = page.description;
}

/**
 * 切换观测台子视图并定位到对应导航入口。
 * @param {string} viewId 目标子视图标识
 */
function switchView(viewId) {
    if (strategyPage) leaveStrategyPage();
    if (currentView === 'desk-strategy-records') closeStrategyRecords();
    currentView = viewId;

    document.querySelectorAll('.view-pane').forEach(p => p.classList.remove('active'));
    const target = document.getElementById(`view-${viewId}`);
    if (target) target.classList.add('active');

    showDeskNavigation();
    document.querySelectorAll('#nav-desk-menu .nav-sub-btn[data-view]').forEach(b => {
        const isCurrent = b.getAttribute('data-view') === viewId;
        b.classList.toggle('active', isCurrent);
        if (isCurrent) {
            b.setAttribute('aria-current', 'page');
        } else {
            b.removeAttribute('aria-current');
        }
    });

    document.querySelectorAll('.mobile-tab[data-mobile-view]').forEach(b => {
        const isCurrent = b.getAttribute('data-mobile-view') === viewId;
        b.classList.toggle('active', isCurrent);
        if (isCurrent) {
            b.setAttribute('aria-current', 'page');
        } else {
            b.removeAttribute('aria-current');
        }
    });

    closeTopbarMenus();
    closeMobileSidebar();
    window.scrollTo(0, 0);
    updateDeskHeader(viewId);
    sendWsViewSubscription(viewId);
    if (currentView === 'desk-strategy-records') openStrategyRecords();
    ensureLatestStateParsed();
    if (latestState) {
        renderActiveView(latestState);
    }
}

function updateWsBadgeText() {
    const badge = document.getElementById('badge-ws');
    if (!badge) return;
    if (wsConnected) {
        badge.className = 'tag tag-positive';
        badge.innerHTML = `<span class="dot"></span>${t('已连接', 'Connected')}`;
    } else if (wsPausedByVisibility) {
        badge.className = 'tag';
        badge.innerHTML = `<span class="dot"></span>${t('后台省流休眠', 'Paused (Hidden)')}`;
    } else {
        badge.className = 'tag tag-warning';
        badge.innerHTML = `<span class="dot warn"></span>${t('正在重连...', 'Reconnecting...')}`;
    }
}

function toggleLanguage() {
    currentLang = currentLang === 'zh' ? 'en' : 'zh';
    localStorage.setItem('arb_lang', currentLang);
    applyLanguage();
    ensureLatestStateParsed();
    if (latestState) renderDashboard(latestState);
}

function applyLanguage() {
    const dict = I18N[currentLang] || I18N.zh;
    document.querySelectorAll('[data-i18n]').forEach(el => {
        const k = el.getAttribute('data-i18n');
        if (dict[k]) el.textContent = dict[k];
    });
    applyStaticDomTranslation();
    localizeNavigation();
    applyAppearance();
    updateDeskHeader(currentView);
    if (recordsPage) renderStrategyRecords();
    if (strategyPage) renderStrategyPage();
    renderOppFilterTabs();
    updateDeskUserPill();
    updateWsBadgeText();
    const guideModal = document.getElementById('modal-strategy-guide');
    if (guideModal && guideModal.classList.contains('open')) {
        updateGuideModalHeaderTitle();
        renderModalStrategyGuide(activeGuideArch);
    }
}

/**
 * 复用 Intl.DateTimeFormat 与按精度缓存的 Intl.NumberFormat 实例，避免高频 WS 推送每帧重复构造格式化器导致主线程卡顿。
 */
const _timeFormatter = new Intl.DateTimeFormat(undefined, {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit'
});
const _numFormatterCache = new Map();

function fmtTime(ms) {
    if (!ms) return '--';
    return _timeFormatter.format(ms);
}

function fmtNum(v, dp = 2) {
    const n = Number(v || 0);
    let formatter = _numFormatterCache.get(dp);
    if (!formatter) {
        formatter = new Intl.NumberFormat(undefined, {
            minimumFractionDigits: dp,
            maximumFractionDigits: dp
        });
        _numFormatterCache.set(dp, formatter);
    }
    return formatter.format(n);
}

function bpsToPctText(bps) {
    const b = Number(bps || 0);
    return `${b} bps (${(b / 100).toFixed(3)}%)`;
}

// Lightweight DOM diff helpers — skip mutations & layout reflows when content is identical
function setText(idOrEl, val) {
    const el = typeof idOrEl === 'string' ? document.getElementById(idOrEl) : idOrEl;
    if (!el) return false;
    const next = String(val ?? '');
    if (el.textContent !== next) {
        el.textContent = next;
        return true;
    }
    return false;
}

function setClass(idOrEl, cls) {
    const el = typeof idOrEl === 'string' ? document.getElementById(idOrEl) : idOrEl;
    if (el && el.className !== cls) {
        el.className = cls;
        return true;
    }
    return false;
}

function setHtml(idOrEl, html) {
    const el = typeof idOrEl === 'string' ? document.getElementById(idOrEl) : idOrEl;
    if (!el) return false;
    if (el._prevHtml !== html) {
        el._prevHtml = html;
        el.innerHTML = html;
        return true;
    }
    return false;
}

/**
 * 打开指定 Sheet 模态框，遵循 Apple HIG 单层模态规范自动关闭其他已打开的弹窗。
 * @param {string} id 模态框容器 DOM ID
 */
function openModal(id) {
    document.querySelectorAll('.modal-backdrop.open').forEach(other => {
        if (other.id !== id) other.classList.remove('open');
    });
    const el = document.getElementById(id);
    if (el) el.classList.add('open');
}

/**
 * 关闭指定 Sheet 模态框。
 * @param {string} id 模态框容器 DOM ID
 */
function closeModal(id) {
    const el = document.getElementById(id);
    if (el) el.classList.remove('open');
}

function renderAdlLights(count) {
    let html = '<span class="adl-dots">';
    for (let i = 1; i <= 5; i++) {
        let cls = 'adl-dot';
        if (i <= count) {
            cls += count >= 4 ? ' lit-crit' : (count === 3 ? ' lit-warn' : ' lit-ok');
        }
        html += `<span class="${cls}"></span>`;
    }
    return html + '</span>';
}

function renderGlobalChrome(s) {
    if (!s || !s.stats) return;
    const st = s.stats;
    const rk = s.risk || {};

    setText('side-cfg-ver', `v${st.config_version}`);
    if (s.subscriptions) {
        setText('side-ws-saved', `${s.subscriptions.bandwidth_saved_pct}% (${s.subscriptions.active_topics_count}${t('流', ' streams')})`);
        setText('badge-topics', s.subscriptions.active_topics_count);
    }
    setText('side-uptime', `${st.uptime_secs}s`);

    setText('badge-exec-mode', st.execution_mode === 'live'
        ? t('实盘交易', 'Live trading')
        : t('模拟盘', 'Paper trading'));
    setText('badge-feed-mode', st.feed_mode === 'live'
        ? t('行情: 纯实盘WS', 'Feed: Live WS')
        : t('行情: 实盘优先自动混合', 'Feed: Hybrid Live WS'));

    if (st.opportunities_detected != null) {
        setText('badge-opps', st.opportunities_detected);
    }
    setText('badge-positions', st.open_positions_count);
    if (Array.isArray(s.recent_executions)) {
        setText('badge-execs', s.recent_executions.length);
    }
    if (Array.isArray(s.live_strategies)) {
        setText('desk-badge-live', s.live_strategies.length);
    } else if (Array.isArray(s.instances)) {
        setText('desk-badge-live', s.instances.filter(i => i.stage === 'production_live' || i.stage === 'canary_live').length);
    }
    // 账本角标固定显示当前挂单数，避免把历史成交量误读为未完成订单。
    if (s.exchange_ledger) {
        const orders = s.exchange_ledger.open_orders_count;
        const label = orders > 0 ? t(`${orders} 挂单`, `${orders} open`) : '';
        setText('desk-badge-ex-ledger', label);
    }
    if (s.cluster) {
        setText('badge-shards', s.cluster.worker_shards_count);
    }
    if (s.fleet) {
        setText('badge-workers', s.fleet.online_workers_count);
    }

    const pending = st.unacknowledged_alerts_count;
    const badge = document.getElementById('badge-alerts');
    setText(badge, pending > 0 ? pending : '');
    const alertTitle = pending > 0 ? t(`${pending} 条未确认告警`, `${pending} unacknowledged alerts`) : '';
    if (badge.title !== alertTitle) badge.title = alertTitle;

    if (Array.isArray(s.venue_health)) {
        setHtml('gateway-pills', s.venue_health.map(v => {
            const isolated = (rk.isolated_venues || []).includes(v.exchange);
            const cls = isolated ? 'tag-negative' : (v.status === 'LIVE_WS' ? 'tag-positive' : 'tag-warning');
            const label = isolated
                ? t('已临时隔离', 'Isolated')
                : (v.status === 'LIVE_WS' ? t('实盘行情正常', 'Live WS') : t('模拟行情运行', 'Sim Feed'));
            return `<span class="tag ${cls}">${v.exchange.toUpperCase()}: ${label}</span>`;
        }).join(''));
    }

    const cb = document.getElementById('cb-banner');
    if (cb) {
        if (rk.circuit_breaker_active) {
            cb.classList.add('visible');
            setText('cb-reason', `${t('紧急风控停机中（只读观测提示）：', 'Circuit Breaker Active (Read-Only Notice): ')}${rk.circuit_breaker_reason || t('管理员已触发停机', 'Tripped by Administrator')}`);
        } else {
            cb.classList.remove('visible');
        }
    }
}

/**
 * 渲染观测端总览页只读 HLP 官方做市金库收益、TVL 与 96h 锁仓倒计时卡片。
 * @param {object} hv HLP 金库快照
 */
function renderDeskHlpVaultSummary(hv) {
    if (!hv || !document.getElementById('desk-hlp-vault-panel')) return;
    const aprNum = Number(hv.apr_pct || 0);
    const eqNum = Number(hv.deposited_equity_usdc || 0);
    const remSecs = Math.max(0, Math.floor(Number(hv.remaining_lockup_secs || 0)));
    const isLive = String(hv.execution_mode_label || '').includes('LIVE');

    setText('desk-hlp-apr', `${aprNum >= 0 ? '+' : ''}${fmtNum(aprNum, 2)}%`);
    setClass('desk-hlp-apr', `kpi-value ${aprNum >= 0 ? 'pos' : 'neg'}`);
    const addr = String(hv.vault_address || '');
    setText('desk-hlp-addr', addr.length > 14 ? `${addr.slice(0, 8)}...${addr.slice(-6)}` : addr);
    setText('desk-hlp-tvl', `$${fmtNum(hv.tvl_usd || 0, 0)}`);
    setText('desk-hlp-equity', `$${fmtNum(eqNum, 2)} USDC`);
    setText('desk-hlp-mode', isLive ? t('L1 实盘只读', 'L1 Live Read-Only') : t('模拟盘只读', 'Paper Read-Only'));

    if (eqNum <= 0) {
        setText('desk-hlp-badge', t('无持仓', 'No Position'));
        setClass('desk-hlp-badge', 'tag');
        setText('desk-hlp-lockup', t('未存入', '0 USDC'));
    } else if (remSecs > 0) {
        const hrs = Math.floor(remSecs / 3600);
        const mins = Math.max(1, Math.floor((remSecs % 3600) / 60));
        setText('desk-hlp-badge', t('4天锁仓期内', '96h Locked'));
        setClass('desk-hlp-badge', 'tag tag-warning');
        setText('desk-hlp-lockup', isEn() ? `${hrs}h ${mins}m` : `剩余 ${hrs}h ${mins}m`);
    } else {
        setText('desk-hlp-badge', t('已满96h · 可赎回', 'Unlocked'));
        setClass('desk-hlp-badge', 'tag tag-positive');
        setText('desk-hlp-lockup', t('已解锁', 'Unlocked'));
    }
}

function renderOverviewKpis(s) {
    const st = s.stats;
    const rk = s.risk;
    const tr = s.treasury;
    const hlpEq = Number(tr.hlp_vault?.deposited_equity_usdc || 0);

    setText('kpi-nav', `$${fmtNum(tr.total_protected_nav_usd, 2)}`);
    setText('kpi-inflight', hlpEq > 0
        ? t(
            `账户余额: $${fmtNum(tr.wallet_equity_usd, 0)} · HLP金库: $${fmtNum(hlpEq, 0)} · 在途: $${fmtNum(tr.in_flight_usd, 0)}`,
            `Wallets: $${fmtNum(tr.wallet_equity_usd, 0)} · HLP Vault: $${fmtNum(hlpEq, 0)} · In-Flight: $${fmtNum(tr.in_flight_usd, 0)}`
        )
        : t(
            `账户余额: $${fmtNum(tr.wallet_equity_usd, 0)} · 提币在途: $${fmtNum(tr.in_flight_usd, 0)}`,
            `Wallet Equity: $${fmtNum(tr.wallet_equity_usd, 0)} · In-Flight: $${fmtNum(tr.in_flight_usd, 0)}`
        ));
    if (tr.hlp_vault) {
        renderDeskHlpVaultSummary(tr.hlp_vault);
    }

    const pnlVal = Number(st.cumulative_pnl_usd);
    setText('kpi-pnl', `${pnlVal >= 0 ? '+' : ''}$${fmtNum(pnlVal, 4)}`);
    setClass('kpi-pnl', `kpi-value ${pnlVal >= 0 ? 'pos' : 'neg'}`);
    setText('kpi-fees', t(
        `累计交易手续费: $${fmtNum(st.cumulative_fees_usd, 4)}`,
        `Cumulative Exchange Fees: $${fmtNum(st.cumulative_fees_usd, 4)}`
    ));

    setText('kpi-winrate', t(`胜率 ${st.win_rate_pct}%`, `Win ${st.win_rate_pct}%`));
    setText('kpi-pf', t(
        `盈亏比: ${st.profit_factor} · 理论利润捕获率: ${st.edge_capture_ratio_pct}%`,
        `Profit Factor: ${st.profit_factor} · Edge Capture: ${st.edge_capture_ratio_pct}%`
    ));

    setText('kpi-fills', `${st.trades_filled} / ${st.trades_rolled_back}`);
    setText('kpi-lat', t(
        `平均双边执行耗时: ${st.avg_latency_us} 微秒`,
        `Avg Dual-Leg Execution: ${st.avg_latency_us} µs`
    ));

    const ddVal = Number(st.max_drawdown_usd || 0);
    const ddCap = Math.max(1, Number(rk.master_ceiling.ceiling_max_daily_drawdown_usd || 500));
    const ddPct = Math.min(100, Math.max(2, (ddVal / ddCap) * 100));
    setText('kpi-dd', `$${fmtNum(ddVal, 2)}`);
    setText('kpi-dd-cap', t(
        `每日最高亏损停机红线: $${fmtNum(ddCap, 0)}`,
        `Daily Drawdown Kill-Switch Cap: $${fmtNum(ddCap, 0)}`
    ));
    const barDd = document.getElementById('bar-drawdown');
    if (barDd) {
        const w = `${ddPct.toFixed(1)}%`;
        if (barDd.style.width !== w) barDd.style.width = w;
        setClass(barDd, `progress-fill ${ddPct < 50 ? 'green' : (ddPct < 80 ? 'amber' : 'red')}`);
    }
    setText('tag-dd-safe', ddPct < 50
        ? t('水位安全', 'Buffer Safe')
        : (ddPct < 80 ? t('接近警戒', 'Warning') : t('濒临停机', 'Near Limit')));
    setClass('tag-dd-safe', `tag ${ddPct < 50 ? 'tag-positive' : (ddPct < 80 ? 'tag-warning' : 'tag-negative')}`);
}

/**
 * 渲染独立「信号衰减」单任务页的 50ms 存活率指标与 50ms/150ms 残余差价明细表。
 * @param {object} decay 信号衰减统计快照
 */
function renderAlphaDecayView(decay) {
    const survPct = Math.max(0, Math.min(100, Number(decay.survival_rate_50ms_pct || 0)));
    setText('kpi-decay', `${decay.survival_rate_50ms_pct || '0.0'}%`);
    setText('kpi-decay-sub', t(
        `50毫秒后平均滑落: ${decay.avg_decay_50ms_bps || '0.00'} bps`,
        `Avg 50ms Spread Decay: ${decay.avg_decay_50ms_bps || '0.00'} bps`
    ));
    const barSurv = document.getElementById('bar-survival');
    if (barSurv) {
        const w = `${survPct}%`;
        if (barSurv.style.width !== w) barSurv.style.width = w;
        setClass(barSurv, `progress-fill ${survPct >= 75 ? 'green' : (survPct >= 45 ? 'amber' : 'red')}`);
    }
    setHtml('decay-tbody', (decay.recent_samples || []).map(sm => `<tr>
        <td class="mono"><strong>${escapeHtml(sm.route_key)}</strong></td>
        <td class="num pos">+${sm.initial_net_edge_bps} bps</td>
        <td class="num">${sm.edge_after_50ms_bps} bps</td>
        <td class="num muted">${sm.edge_after_150ms_bps} bps</td>
        <td><span class="tag ${sm.survived_50ms ? 'tag-positive' : 'tag-negative'}">${sm.survived_50ms ? t('来得及吃单', 'Executable @ 50ms') : t('差价已消失', 'Decayed')}</span></td>
    </tr>`).join('') || `<tr><td colspan="5" class="muted">${t('触发信号后系统会自动实测 50 毫秒与 150 毫秒后的残余利润...', 'Benchmarks residual spread 50ms & 150ms after each detected signal...')}</td></tr>`);
}

function renderActiveView(s) {
    if (!s || !s.stats) return;
    const st = s.stats;
    if (strategyPage) renderStrategyPage();
    switch (currentView) {
        case 'desk-overview':
            renderOverviewKpis(s);
            renderPnlSvg(s.pnl_curve || []);
            renderDeskInstances(s.instances || []);
            break;
        case 'desk-live-monitor':
            renderDeskLiveMonitor(s);
            break;
        case 'desk-opportunities':
            renderOpportunities(s.recent_opportunities || [], st.opportunities_detected || 0);
            break;
        case 'desk-leaderboard':
            renderAlgorithmLeaderboard(s.algorithm_stats || [], s.recent_opportunities || []);
            break;
        case 'desk-quant':
            renderDeskQuantFeatureStore(s.quant_feature_store || {});
            break;
        case 'desk-market':
            renderOrderbooksOnly(s.books || []);
            break;
        case 'desk-funding':
            renderFundingOnly(s.funding || []);
            break;
        case 'desk-ws':
            if (s.subscriptions) renderWsShards(s.subscriptions);
            break;
        case 'desk-exchange-ledger':
            renderDeskExchangeLedger(s);
            break;
        case 'desk-derivatives':
            renderPositions(s.positions || []);
            break;
        case 'desk-oms':
            renderOmsAndTriangles(s.dust || [], s.discovered_triangles || [], s.recent_executions || []);
            break;
        case 'desk-waterfall':
            if (s.waterfall) renderWaterfallAndDecay(s.waterfall, s.alpha_decay || {});
            break;
        case 'desk-decay':
            renderAlphaDecayView(s.alpha_decay || {});
            break;
        case 'desk-shields':
            if (s.risk) renderShieldsAndAlerts(s.risk, s.alerts || []);
            break;
        case 'desk-fleet':
            if (s.fleet) renderDeskFleetView(s.fleet);
            break;
        case 'desk-cluster':
            if (s.cluster) renderDeskClusterView(s.cluster);
            break;
        default:
            break;
    }
}

function renderDashboard(s) {
    if (!s || !s.stats) return;
    latestState = s;
    renderGlobalChrome(s);
    renderActiveView(s);
}

function renderPnlSvg(curve) {
    if (!curve || curve.length === 0) return;
    setText('chart-meta', t(`${curve.length} 个采样点`, `${curve.length} Samples`));
    const vals = curve.map(p => Number(p.cumulative_pnl_usd));
    const minV = Math.min(0, ...vals);
    const maxV = Math.max(0.05, ...vals);
    setText('chart-range-meta', t(
        `区间: $${fmtNum(minV, 2)} ~ +$${fmtNum(maxV, 2)}`,
        `Range: $${fmtNum(minV, 2)} ~ +$${fmtNum(maxV, 2)}`
    ));
    const span = (maxV - minV) || 1;
    const W = 640, H = 165;
    const pts = vals.map((v, idx) => {
        const x = curve.length === 1 ? W : (idx / (curve.length - 1)) * W;
        const y = H - ((v - minV) / span) * (H - 22) - 10;
        return `${x.toFixed(1)},${y.toFixed(1)}`;
    });
    const dLine = `M ${pts.join(' L ')}`;
    const lineEl = document.getElementById('pnl-line');
    if (lineEl && lineEl._prevD !== dLine) {
        lineEl._prevD = dLine;
        lineEl.setAttribute('d', dLine);
        const areaEl = document.getElementById('pnl-area');
        if (areaEl) areaEl.setAttribute('d', `M 0,${H} L ${pts.join(' L ')} L ${W},${H} Z`);
    }
}

/**
 * 计算策略运行阶段的排序优先级，确保正式实盘与小额试跑策略在收益总览页始终置顶展示。
 * @param {string} stage 阶段标识
 * @returns {number}
 */
function deskStageSortRank(stage) {
    if (stage === 'production_live') return 0;
    if (stage === 'canary_live') return 1;
    if (stage === 'shadow_paper') return 2;
    return 3;
}

/**
 * 格式化单套实盘策略绑定交易所的实时 RTT 延迟胶囊标签。
 * @param {Array} rtts `[exchange, rtt_ms]` 二元组列表
 * @returns {string}
 */
function formatDeskMonitorRttPills(rtts) {
    if (!Array.isArray(rtts) || rtts.length === 0) {
        return `<span class="tag mono">${t('延迟待上报', 'RTT Pending')}</span>`;
    }
    return rtts.map(pair => {
        const ex = Array.isArray(pair) ? pair[0] : pair.exchange;
        const ms = Number(Array.isArray(pair) ? pair[1] : pair.rtt_ms);
        const cls = ms <= 5 ? 'tag-positive' : (ms <= 25 ? 'tag-cyan' : 'tag-warning');
        return `<span class="tag ${cls} mono">${escapeHtml(String(ex).toUpperCase())} ${ms}ms</span>`;
    }).join('');
}

/**
 * 计算单套实盘策略最近盘口差价距离开单净利门槛的进度百分比与只读状态说明。
 * @param {object} lv 单策略运行实况视图
 * @returns {{pct: number, ready: boolean, topLabel: string, hintText: string}}
 */
function describeDeskLiveProximity(lv) {
    const minBps = Math.max(0.1, Number(lv.min_net_spread_bps || 8));
    const bestBps = lv.best_candidate_edge_bps != null ? Number(lv.best_candidate_edge_bps) : null;
    const lastBps = lv.last_candidate_edge_bps != null ? Number(lv.last_candidate_edge_bps) : null;
    const refBps = bestBps ?? lastBps ?? 0;
    const pct = Math.max(0, Math.min(100, (Math.max(0, refBps) / minBps) * 100));
    const ready = bestBps != null && bestBps >= minBps;

    const topLabel = bestBps != null
        ? t(
            `峰值 ${bestBps >= 0 ? '+' : ''}${fmtNum(bestBps, 2)} bps · ${lv.best_candidate_symbol || '--'} / 门槛 +${fmtNum(minBps, 2)} bps`,
            `Peak ${bestBps >= 0 ? '+' : ''}${fmtNum(bestBps, 2)} bps (${lv.best_candidate_symbol || '--'}) / Trigger +${fmtNum(minBps, 2)} bps`
        )
        : t(
            `暂无同路由候选差价 / 开单门槛 +${fmtNum(minBps, 2)} bps`,
            `Scanning Orderbooks / Trigger +${fmtNum(minBps, 2)} bps`
        );

    let hintText;
    if (Number(lv.filled_trades_count || 0) > 0) {
        hintText = t(
            `已达标触发 ${lv.qualified_triggers_count} 次，实盘成交 ${lv.filled_trades_count} 笔（最近成交: ${fmtTime(lv.last_execution_at_ms)}）。`,
            `Triggered ${lv.qualified_triggers_count} times with ${lv.filled_trades_count} live fills (last fill ${fmtTime(lv.last_execution_at_ms)}).`
        );
    } else if (lastBps != null) {
        const gap = Math.max(0, minBps - lastBps);
        hintText = gap > 0
            ? t(
                `毫秒级盯盘中：已捕获 ${lv.candidates_scanned_count} 次双所正差价（最近 ${fmtTime(lv.last_candidate_at_ms)} ${lv.last_candidate_symbol || ''} +${fmtNum(lastBps, 2)} bps，距开单线还差 ${fmtNum(gap, 2)} bps）。`,
                `Scanning live books: ${lv.candidates_scanned_count} positive spreads observed (latest ${lv.last_candidate_symbol || ''} +${fmtNum(lastBps, 2)} bps, ${fmtNum(gap, 2)} bps below trigger).`
            )
            : t(
                `最近候选 ${lv.last_candidate_symbol || ''} (+${fmtNum(lastBps, 2)} bps) 已跨过开单线，正在校验深度与保证金准备执行。`,
                `Latest signal ${lv.last_candidate_symbol || ''} (+${fmtNum(lastBps, 2)} bps) cleared trigger threshold; checking depth & margin.`
            );
    } else {
        hintText = t(
            `节点在线并持续比对 ${lv.symbols_count} 个监控币对实时盘口；出现跨所正净利脉冲时将自动刷新差价进度。`,
            `Worker online and scanning ${lv.symbols_count} pairs; spread proximity updates automatically on positive cross-venue edges.`
        );
    }
    return { pct, ready, topLabel, hintText };
}

/**
 * 判断快照中的策略是否启用且未触发独立亏损停机。
 * @param {object} lv 策略运行快照
 * @returns {boolean} 当前是否处于运行状态
 */
function isStrategyRunning(lv) {
    return lv.enabled !== false && !lv.loss_guard_tripped;
}

/**
 * 列表展示策略状态、门槛和执行节点，详情页补充延迟与资金配额。
 * @param {object} lv 实盘策略快照
 * @param {boolean} inDetail 详情页直接显示诊断内容
 * @returns {string} 策略运行卡片 HTML
 */
function renderDeskSingleLiveCard(lv, inDetail = false) {
    const safeId = escapeHtml(lv.instance_id);
    const pnl = Number(lv.realized_pnl_usd || 0);
    const prox = describeDeskLiveProximity(lv);
    const stopped = !isStrategyRunning(lv);
    const status = stopped ? t('已停机', 'Stopped') : t('运行中', 'Running');
    const stage = lv.stage === 'production_live' ? t('正式实盘', 'Production') : stageLabel(lv.stage);
    const pending = stopped ? t('已释放租约', 'Lease released') : t('待分配节点', 'Pending worker');
    const worker = lv.assigned_node_id || pending;
    const region = lv.assigned_region ? ` · ${lv.assigned_region}` : '';
    const warning = !stopped && !lv.node_online
        ? `<span class="tag tag-warning">${lv.assigned_node_id ? t('节点离线', 'Offline') : t('待分配节点', 'Pending worker')}</span>`
        : '';
    const info = inDetail ? `<div class="live-diagnostics">
        <div class="live-node-strip">
            <span class="mono">${safeId}</span>
            <span class="mono">${escapeHtml(worker + region)}</span>
            ${formatDeskMonitorRttPills(lv.venue_rtts_ms)}
        </div>
        <div class="live-metrics-grid">
            <span>${t('单笔 / 配额', 'Order / Cap')} <b>$${fmtNum(lv.order_notional_usd, 0)} / $${fmtNum(lv.allocated_capital_usd, 0)}</b></span>
            <span>${t('扫描 / 达标', 'Scanned / Hit')} <b>${lv.candidates_scanned_count} / ${lv.qualified_triggers_count}</b></span>
            <span>${t('监控币对', 'Pairs')} <b>${lv.symbols_count}</b></span>
        </div>
        ${stopped ? '' : `<p class="live-proximity-hint">${escapeHtml(prox.hintText)}</p>`}
    </div>` : '';
    return `<article class="live-strat-card" data-strategy="${safeId}">
        <div class="live-strat-head">
            <div>
                <h3 class="live-strat-title">${inDetail ? t('运行概况', 'Summary') : escapeHtml(localizeName(lv.name))}</h3>
                <div class="live-stage">
                    <span class="${stopped ? 'neg' : 'pos'}">${status}</span>
                    <span>${escapeHtml(stage)}</span>${warning}
                </div>
            </div>
            <div class="live-return">
                <strong class="${pnl >= 0 ? 'pos' : 'neg'}">
                    <small>${t('净盈亏', 'PnL')}</small> ${pnl >= 0 ? '+' : '-'}$${fmtNum(Math.abs(pnl), 4)}
                </strong>
                <span>${t('成交 / 回滚', 'Fills / rollbacks')} ${lv.filled_trades_count} / ${lv.rolled_back_trades_count}</span>
            </div>
        </div>
        <div class="live-proximity-box">
            <div class="live-proximity-top">${escapeHtml(prox.topLabel)}</div>
            <div class="live-prog-track"><div class="live-prog-fill ${prox.ready ? 'ready' : ''}" style="width:${prox.pct.toFixed(1)}%"></div></div>
        </div>
        ${inDetail ? info : `<div class="live-footer">
            <span class="live-worker muted">${escapeHtml(worker)}</span>
            <div class="live-actions">
                <button type="button" class="btn btn-xs btn-tinted strategy-link" data-id="${safeId}" onclick="openStrategyPage(this.dataset.id)">
                    ${t('策略详情', 'Details')}
                </button>
            </div>
        </div>`}
    </article>`;
}

/**
 * 格式化成交回报的双腿成交明细摘要（只读观测台复用）。
 * @param {Array<object>} legs 成交腿数组
 * @returns {string}
 */
function formatDeskExecLegsHtml(legs) {
    if (!Array.isArray(legs) || legs.length === 0) return '<span class="muted">--</span>';
    return legs.map(l => {
        const sideCls = l.side === 'buy' ? 'pos' : 'cyan-text';
        return `<span class="mono" style="margin-right:10px;"><strong class="${sideCls}">${escapeHtml(String(l.side).toUpperCase())}</strong> ${escapeHtml(String(l.exchange).toUpperCase())} ${escapeHtml(l.symbol)} @ $${fmtNum(l.avg_fill_price, 4)} × ${l.filled_qty}</span>`;
    }).join('<br/>');
}

// 详情沿用来源页的数据订阅。历史记录只保存导航信息，不写入持仓或交易数据。
let strategyPage = null;

/**
 * 在工作区展示策略详情，记录当前列表位置，便于浏览器后退时恢复。
 * @param {string} instanceId 目标策略实例
 * @param {boolean} fromHistory 由浏览器前进进入时复用现有记录
 */
function openStrategyPage(instanceId, fromHistory = false) {
    if (!fromHistory) {
        history.pushState({ strategyId: instanceId, source: currentView }, '');
    }
    strategyPage = { instanceId, scrollY: window.scrollY, tab: 'candidates' };
    document.getElementById('view-' + currentView).classList.add('hidden');
    document.getElementById('admin-breadcrumb-bar').classList.add('hidden');
    document.getElementById('strategy-detail').classList.remove('hidden');
    window.scrollTo(0, 0);
    renderStrategyPage();
    document.getElementById('strategy-title').focus({ preventScroll: true });
}

/** 切换菜单或退出登录时清理详情内容，移除当前历史记录中的策略标识。 */
function leaveStrategyPage() {
    strategyPage = null;
    if (history.state?.strategyId) history.replaceState(null, '');
    document.getElementById('strategy-detail').classList.add('hidden');
    document.getElementById('admin-breadcrumb-bar').classList.remove('hidden');
    document.getElementById('view-' + currentView).classList.remove('hidden');
    setText('strategy-title', '');
    setHtml('strategy-summary', '');
    setHtml('strategy-tabs', '');
    setHtml('strategy-content', '');
}

/**
 * 后退时将焦点放回同一策略的详情入口，前进时按当前会话重新读取详情。
 * @param {PopStateEvent} event 浏览器历史导航事件
 */
function navigateStrategyHistory(event) {
    if (document.getElementById('app-shell').classList.contains('hidden')) return;
    const target = event.state;
    if (target?.strategyId) {
        if (currentView !== target.source) switchView(target.source);
        openStrategyPage(target.strategyId, true);
    } else if (strategyPage) {
        const { instanceId, scrollY } = strategyPage;
        leaveStrategyPage();
        const source = document.getElementById('view-' + currentView);
        const links = source.querySelectorAll('.strategy-link');
        const origin = Array.from(links).find(link => link.dataset.id === instanceId);
        origin?.focus({ preventScroll: true });
        window.scrollTo(0, scrollY);
    }
}

/** 根据来源页设置返回按钮，切换语言时保留导航路径。 */
function updateStrategyBackLabel() {
    const source = getMenuPage(currentView);
    setText('strategy-back', t('← 返回' + source.title, '← Back to ' + source.title));
}

/**
 * 切换详情分组并将焦点移回选中的按钮。
 * @param {string} tab 候选差价或成交流水的分组标识
 */
function setDeskStrategyTab(tab) {
    strategyPage.tab = tab;
    renderStrategyPage();
    document.querySelector('#strategy-tabs [aria-pressed="true"]').focus({ preventScroll: true });
}

/** 按当前订阅刷新单策略实况，策略离开实盘范围时清空旧数据。 */
function renderStrategyPage() {
    updateStrategyBackLabel();
    setText('strategy-readonly', t('只读', 'Read only'));
    const strategy = latestState?.live_strategies?.find(item => item.instance_id === strategyPage.instanceId);
    if (!strategy) {
        setText('strategy-title', t('策略详情', 'Strategy details'));
        setHtml('strategy-summary', `<p class="muted" role="status">${t('暂无该策略的实盘数据', 'No live data for this strategy')}</p>`);
        setHtml('strategy-tabs', '');
        setHtml('strategy-content', '');
        return;
    }
    setText('strategy-title', localizeName(strategy.name));
    setHtml('strategy-summary', renderDeskSingleLiveCard(strategy, true));
    const candidates = strategyPage.tab === 'candidates';
    setTabButtons(document.getElementById('strategy-tabs'), `
        <button type="button" aria-pressed="${candidates}" onclick="setDeskStrategyTab('candidates')">
            ${t('候选差价', 'Spreads')}
        </button>
        <button type="button" aria-pressed="${!candidates}" onclick="setDeskStrategyTab('trades')">
            ${t('成交流水', 'Fills')}
        </button>`);
    const content = candidates ? buildDeskCandidateTable(strategy) : buildDeskExecutionTable(strategy);
    if (setHtml('strategy-content', content)) {
        for (const table of document.querySelectorAll('#strategy-content table')) labelRecordCells(table);
    }
}

/**
 * 生成当前实盘策略最近捕获的候选价差表。
 * @param {object} lv 策略实况
 * @returns {string} 价差与触发状态表格
 */
function buildDeskCandidateTable(lv) {
    const minBps = Number(lv.min_net_spread_bps || 0);
    const candRows = (lv.recent_candidates || []).map(c => {
        const sym = c.legs?.[0]?.symbol || '--';
        const edge = Number(c.net_edge_bps || 0);
        const hit = edge >= minBps;
        const route = (c.legs || []).map(l => `${String(l.side).toUpperCase()} ${String(l.exchange).toUpperCase()} @ $${fmtNum(l.expected_price, 4)}`).join(' → ');
        return `<tr>
            <td class="mono muted">${fmtTime(c.detected_at_ms)}</td>
            <td class="mono"><strong>${escapeHtml(sym)}</strong></td>
            <td class="mono route">${escapeHtml(route)}</td>
            <td class="num mono ${hit ? 'pos' : 'cyan-text'}"><strong>+${fmtNum(edge, 2)} bps</strong></td>
            <td><span class="tag ${hit ? 'tag-positive' : 'tag'}">${hit ? t('达标', 'QUALIFIED') : t('低于门槛', 'SUB-THRESHOLD')}</span></td>
        </tr>`;
    }).join('') || `<tr><td colspan="5" class="muted">${t('暂无近期同路由候选差价记录', 'No recent candidate spreads')}</td></tr>`;

    return `<div class="panel">
        <div class="panel-body flush table-scroll">
            <table>
                <thead><tr>
                    <th>${t('时间', 'Time')}</th><th>${t('币对', 'Pair')}</th><th>${t('双腿报价', 'Legs')}</th>
                    <th class="num">${t('扣费净差价', 'Net Edge')}</th><th>${t('状态', 'Gate')}</th>
                </tr></thead>
                <tbody>${candRows}</tbody>
            </table>
        </div>
    </div>`;
}

/**
 * 生成当前实盘策略的专属成交流水表。
 * @param {object} lv 策略实况
 * @returns {string} 成交与净盈亏表格
 */
function buildDeskExecutionTable(lv) {
    const execRows = (lv.recent_executions || []).map(ex => {
        const pnl = Number(ex.realized_pnl_usd || 0);
        return `<tr>
            <td class="mono muted">${fmtTime(ex.timestamp_ms)}</td>
            <td>${formatDeskExecLegsHtml(ex.leg_results)}</td>
            <td class="num mono">${fmtNum(Number(ex.total_latency_us || 0) / 1000, 1)} ms</td>
            <td class="num mono">$${fmtNum(ex.total_fees_usd, 4)}</td>
            <td class="num mono ${pnl >= 0 ? 'pos' : 'neg'}"><strong>${pnl >= 0 ? '+' : ''}$${fmtNum(pnl, 4)}</strong></td>
        </tr>`;
    }).join('') || `<tr><td colspan="5" class="muted">${t('暂无成交记录', 'No executions yet')}</td></tr>`;

    return `<div class="panel">
        <div class="panel-body flush table-scroll">
            <table>
                <thead><tr>
                    <th>${t('时间', 'Time')}</th><th>${t('双腿成交均价与数量', 'Leg Fills')}</th>
                    <th class="num">${t('耗时', 'Latency')}</th><th class="num">${t('手续费', 'Fees')}</th>
                    <th class="num">${t('净盈亏', 'Net PnL')}</th>
                </tr></thead>
                <tbody>${execRows}</tbody>
            </table>
        </div>
    </div>`;
}

/**
 * 渲染观测台实盘对冲持仓明细表（合并策略级 HedgedPosition 与账户同步的实时永续仓位）。
 * @param {Array<object>} positions 对冲持仓列表
 * @param {Array<object>} relevantWallets 实盘关联交易所钱包快照
 * @returns {number} 活跃持仓总数
 */
function renderDeskLivePositionsTable(positions, relevantWallets, exchangeLedger) {
    const openPos = (positions || []).filter(p => p.status === 'open');
    const posRows = openPos.map(p => {
        const net = Number(p.net_pnl_usd || 0);
        return `<tr>
            <td>${recordMarket(p)}</td>
            <td class="mono">$${fmtNum(p.entry_spot_price, 4)} → $${fmtNum(p.current_spot_price, 4)}</td>
            <td class="mono">$${fmtNum(p.entry_perp_price, 4)} → $${fmtNum(p.current_perp_price, 4)}</td>
            <td class="num mono">$${fmtNum(p.notional_usd, 2)}</td>
            <td class="num mono pos">+$${fmtNum(p.accrued_funding_usd, 4)}</td>
            <td class="num mono ${net >= 0 ? 'pos' : 'neg'}">${net >= 0 ? '+' : ''}$${fmtNum(net, 4)}</td>
            <td><span class="tag tag-positive">${t('持仓中', 'OPEN')}</span></td>
        </tr>`;
    });
    const syncedPositions = exchangeLedger?.positions || [];
    if (syncedPositions.length > 0) {
        for (const sp of syncedPositions) {
            const upnl = Number(sp.unrealized_pnl_usd || 0);
            const fund = Number(sp.cumulative_funding_usd || 0);
            const isLong = String(sp.direction).toUpperCase() === 'LONG';
            const legTxt = `${sp.quantity} ($${fmtNum(sp.entry_price, 4)} → $${fmtNum(sp.mark_price, 4)})`;
            posRows.push(`<tr>
                <td><strong>${escapeHtml(sp.symbol)}</strong> · ${escapeHtml(String(sp.exchange).toUpperCase())} (${sp.leverage}x)</td>
                <td class="mono">${isLong ? legTxt : '--'}</td>
                <td class="mono">${!isLong ? legTxt : '--'}</td>
                <td class="num mono">$${fmtNum(sp.notional_usd, 2)}</td>
                <td class="num mono ${fund >= 0 ? 'pos' : 'neg'}">${fund >= 0 ? '+' : ''}$${fmtNum(fund, 4)}</td>
                <td class="num mono ${upnl >= 0 ? 'pos' : 'neg'}"><strong>${upnl >= 0 ? '+' : ''}$${fmtNum(upnl, 4)}</strong></td>
                <td><span class="tag tag-positive">${t('交易所实盘仓位', 'EXCHANGE LIVE')}</span></td>
            </tr>`);
        }
    } else {
        for (const w of relevantWallets) {
            for (const [sym, qtyRaw] of Object.entries(w.perp_positions || {})) {
                const qty = Number(qtyRaw || 0);
                if (Math.abs(qty) <= 1e-7) continue;
                posRows.push(`<tr>
                    <td><strong>${escapeHtml(sym)}</strong> · ${escapeHtml(String(w.exchange).toUpperCase())}</td>
                    <td class="mono">${qty > 0 ? `LONG ${qty}` : '--'}</td>
                    <td class="mono">${qty < 0 ? `SHORT ${Math.abs(qty)}` : '--'}</td>
                    <td class="num mono">--</td><td class="num mono">--</td><td class="num mono">--</td>
                    <td><span class="tag tag-cyan">${t('账户实时同步', 'SYNCED')}</span></td>
                </tr>`);
            }
        }
    }
    setText('desk-live-pos-meta', String(posRows.length));
    const empty = t('当前没有在途仓位', 'No open positions');
    setLabeledRows('desk-live-positions-tbody', posRows.join('') || `<tr><td colspan="7" class="muted">${empty}</td></tr>`);
    return posRows.length;
}

/**
 * 按策略和操作恢复实时刷新前的键盘焦点，避免重排时跳到相邻策略。
 * @param {string} id 策略列表容器标识
 * @param {string} html 最新的策略列表内容
 */
function updateStrategyList(id, html) {
    const list = document.getElementById(id);
    const focused = document.activeElement;
    const owner = focused.closest('article[data-strategy]')?.dataset.strategy;
    const command = focused.getAttribute('onclick');
    if (!setHtml(list, html) || !owner) return;
    const target = Array.from(list.querySelectorAll('button')).find(button =>
        button.dataset.id === owner && button.getAttribute('onclick') === command
    );
    target?.focus({ preventScroll: true });
}

/**
 * 渲染观测台只读「实盘运行看板」页面。
 * @param {object} s 全局只读快照
 */
function renderDeskLiveMonitor(s) {
    const liveList = s.live_strategies || [];
    const wallets = s.wallets || [];
    const execModeLive = s.stats?.execution_mode === 'live';

    setText('desk-lm-mode-tag', execModeLive ? t('集群实盘已激活', 'Cluster LIVE') : t('模拟保护中', 'Paper Guard'));
    setClass('desk-lm-mode-tag', `tag ${execModeLive ? 'tag-positive' : 'tag-warning'}`);
    const running = liveList.filter(isStrategyRunning).length;
    setText('desk-lm-count', t(`${running} / ${liveList.length} 运行中`, `${running} / ${liveList.length} active`));

    const nodeSet = [...new Set(liveList.map(l => l.assigned_node_id).filter(Boolean))];
    setText('desk-lm-node-sub', t(`${nodeSet.length} 个执行节点`, `${nodeSet.length} workers`));

    const boundExSet = new Set();
    liveList.forEach(l => (l.bound_exchanges || []).forEach(ex => boundExSet.add(ex)));
    const relevantWallets = boundExSet.size > 0
        ? wallets.filter(w => boundExSet.has(w.exchange))
        : wallets;
    const totalEq = relevantWallets.reduce((acc, w) => acc + Number(w.estimated_equity_usd || 0), 0);
    setText('desk-lm-equity', `$${fmtNum(totalEq, 2)}`);
    setText('desk-lm-wallets-sub', relevantWallets.length
        ? relevantWallets.map(w => `${String(w.exchange).toUpperCase()} $${fmtNum(w.estimated_equity_usd, 2)}`).join(' · ')
        : t('等待同步实盘余额...', 'Waiting for live balance sync...'));

    const posCount = renderDeskLivePositionsTable(s.positions || [], relevantWallets, s.exchange_ledger);
    const totalFilled = liveList.reduce((a, l) => a + Number(l.filled_trades_count || 0), 0);
    const totalRb = liveList.reduce((a, l) => a + Number(l.rolled_back_trades_count || 0), 0);
    const totalScanned = liveList.reduce((a, l) => a + Number(l.candidates_scanned_count || 0), 0);
    const totalPnl = liveList.reduce((a, l) => a + Number(l.realized_pnl_usd || 0), 0);
    const totalFees = liveList.reduce((a, l) => a + Number(l.cumulative_fees_usd || 0), 0);

    setText('desk-lm-trades', `${totalFilled} / ${totalRb} / ${posCount}`);
    setText('desk-lm-cand-sub', t(`扫描 ${totalScanned} 次`, `${totalScanned} candidate spreads scanned`));
    setText('desk-lm-pnl', `${totalPnl >= 0 ? '+' : ''}$${fmtNum(totalPnl, 4)}`);
    setClass('desk-lm-pnl', `kpi-value ${totalPnl >= 0 ? 'pos' : 'neg'}`);
    setText('desk-lm-fees-sub', t(`手续费 $${fmtNum(totalFees, 4)}`, `Cumulative Exchange Fees: $${fmtNum(totalFees, 4)}`));

    updateStrategyList('desk-live-cards-grid', liveList.length
        ? liveList.map(lv => renderDeskSingleLiveCard(lv, false)).join('')
        : `<div class="panel" style="grid-column:1 / -1;"><div class="panel-body muted">${t('当前暂无处于实盘阶段的策略实例。', 'No ProductionLive or CanaryLive strategies active.')}</div></div>`
    );

    renderDeskLiveMergedExecutionsTable(liveList, s.exchange_ledger);
}

/**
 * 渲染观测台实盘页下方的合并成交记录表（优先展示策略双腿成交，无策略成交时自动回退展示交易所同步的真实成交记录）。
 * @param {Array<object>} liveList 实盘策略列表
 * @param {object} [exchangeLedger] 跨交易所已脱敏账本快照
 */
function renderDeskLiveMergedExecutionsTable(liveList, exchangeLedger) {
    const mergedExecs = [];
    for (const lv of liveList) {
        for (const ex of (lv.recent_executions || [])) {
            mergedExecs.push({ kind: 'bot', ts: Number(ex.timestamp_ms || 0), stratName: lv.name, stratId: lv.instance_id, exec: ex });
        }
    }
    if (mergedExecs.length === 0 && Array.isArray(exchangeLedger?.trades)) {
        for (const tr of exchangeLedger.trades.slice(0, 20)) {
            mergedExecs.push({ kind: 'venue_trade', ts: Number(tr.timestamp_ms || 0), trade: tr });
        }
    }
    mergedExecs.sort((a, b) => b.ts - a.ts);
    const visibleRows = mergedExecs.slice(0, 25);
    setText('desk-live-exec-meta', t(`最近 ${visibleRows.length}`, `Last ${visibleRows.length}`));
    setLabeledRows('desk-live-execs-tbody', visibleRows.map(row => {
        if (row.kind === 'venue_trade') {
            const tr = row.trade;
            const pnl = Number(tr.realized_pnl_usd || 0);
            const sideCls = tr.side === 'buy' ? 'pos' : 'cyan-text';
            return `<tr>
                <td class="mono muted">${fmtTime(tr.timestamp_ms)}</td>
                <td><strong>${escapeHtml(String(tr.exchange).toUpperCase())} ${t('交易所成交同步', 'Exchange Fill')}</strong><div class="mono muted" style="font-size:0.75rem;">#${escapeHtml(tr.trade_id)}</div></td>
                <td class="mono"><strong class="${sideCls}">${escapeHtml(String(tr.side).toUpperCase())}</strong> ${escapeHtml(tr.symbol)} (${escapeHtml(tr.role)}) @ $${fmtNum(tr.price, 4)} × ${tr.qty}</td>
                <td class="num mono">--</td>
                <td class="num mono">${fmtNum(tr.fee, 5)} ${escapeHtml(tr.fee_asset)}</td>
                <td class="num mono ${pnl >= 0 ? 'pos' : 'neg'}"><strong>${pnl >= 0 ? '+' : ''}$${fmtNum(pnl, 4)}</strong></td>
                <td><span class="tag tag-positive">FILLED</span></td>
            </tr>`;
        }
        const ex = row.exec;
        const pnl = Number(ex.realized_pnl_usd || 0);
        return `<tr>
            <td class="mono muted">${fmtTime(ex.timestamp_ms)}</td>
            <td><strong>${escapeHtml(localizeName(row.stratName))}</strong><div class="mono muted" style="font-size:0.75rem;">${escapeHtml(row.stratId)}</div></td>
            <td>${formatDeskExecLegsHtml(ex.leg_results)}</td>
            <td class="num mono">${fmtNum(Number(ex.total_latency_us || 0) / 1000, 1)} ms</td>
            <td class="num mono">$${fmtNum(ex.total_fees_usd, 4)}</td>
            <td class="num mono ${pnl >= 0 ? 'pos' : 'neg'}"><strong>${pnl >= 0 ? '+' : ''}$${fmtNum(pnl, 4)}</strong></td>
            <td><span class="tag ${ex.status === 'filled' ? 'tag-positive' : 'tag-warning'}">${escapeHtml(String(ex.status).toUpperCase())}</span></td>
        </tr>`;
    }).join('') || `<tr><td colspan="7" class="muted">${t('暂无实盘成交回报 — 可在上方策略卡片实时观察盘口最高差价距触发线的进度。', 'No live executions yet — watch real-time spread proximity to trigger bar in the cards above.')}</td></tr>`);
}

// 策略汇总只在打开或手动刷新时读取完整快照，翻页期间保持顺序稳定。
const strategyRecordSource = {
    tabs: menuPages.get('desk-strategy-records').tabs,
    request: () => deskFetch('/api/desk/strategy-records', { cache: 'no-store' }),
    orderStatus: classifyDeskLedgerOrderStatus
};

let deskLedgerSection = 'positions';

/**
 * 切换观测台「交易所账本」页内的只读分段聚焦模块（全部 / 实时仓位 / 委托订单 / 成交记录）。
 * @param {string} sec 模块标识
 */
function setDeskLedgerSection(sec) {
    deskLedgerSection = sec;
    document.querySelectorAll('#desk-exl-seg button[data-sec]').forEach(btn => {
        const selected = btn.dataset.sec === sec;
        btn.classList.toggle('active', selected);
        btn.setAttribute('aria-pressed', String(selected));
    });
    onDeskLedgerFilterChange();
}

/**
 * 响应观测台交易所账本筛选变化并重绘只读仓位、委托订单与成交明细表。
 */
function onDeskLedgerFilterChange() {
    if (latestState) {
        renderDeskExchangeLedger(latestState);
    }
}

/**
 * 将委托订单状态映射为只读观测台语义胶囊样式与可读文案。
 * @param {string} rawStatus 原始状态
 * @returns {{cls: string, label: string, bucket: string}}
 */
function classifyDeskLedgerOrderStatus(rawStatus) {
    const st = String(rawStatus || '').toUpperCase();
    if (st === 'OPEN' || st === 'NEW' || st === 'PARTIALLY_FILLED') {
        return {
            cls: 'tag-cyan',
            label: st === 'PARTIALLY_FILLED' ? t('部分成交挂单中', 'PARTIAL OPEN') : t('挂单中', 'OPEN'),
            bucket: 'open'
        };
    }
    if (st === 'FILLED') {
        return { cls: 'tag-positive', label: t('已全部成交', 'FILLED'), bucket: 'filled' };
    }
    if (st === 'REJECTED') {
        return { cls: 'tag-negative', label: t('交易所拒单', 'REJECTED'), bucket: 'canceled' };
    }
    return { cls: '', label: t('已撤单 / 过期', 'CANCELED'), bucket: 'canceled' };
}

/**
 * 渲染观测台只读「交易所账本」专页。
 * @param {object} s 全局只读快照
 */
function renderDeskExchangeLedger(s) {
    const lg = s.exchange_ledger || {};
    const venueFilter = document.getElementById('desk-exl-venue')?.value || 'all';
    const ordStFilter = document.getElementById('desk-exl-order-status')?.value || 'all';
    const kw = (document.getElementById('desk-exl-search')?.value || '').trim().toUpperCase();

    const upnl = Number(lg.total_unrealized_pnl_usd || 0);
    const rpnl = Number(lg.total_realized_pnl_usd || 0);
    setText('desk-exl-pos-cnt', t(`${lg.open_positions_count || 0} 个`, `${lg.open_positions_count || 0} Open`));
    setText('desk-exl-pos-notional', t(`总名义持仓敞口: $${fmtNum(lg.total_position_notional_usd || 0, 2)}`, `Total Notional: $${fmtNum(lg.total_position_notional_usd || 0, 2)}`));
    setText('desk-exl-upnl', `${upnl >= 0 ? '+' : ''}$${fmtNum(upnl, 4)}`);
    setClass('desk-exl-upnl', `kpi-value ${upnl >= 0 ? 'pos' : 'neg'}`);
    setText('desk-exl-sync-time', lg.last_synced_at_ms
        ? t(`最近自动同步: ${fmtTime(lg.last_synced_at_ms)} (每 20s 刷新)`, `Last Synced: ${fmtTime(lg.last_synced_at_ms)}`)
        : t('等待首次同步实盘账本...', 'Waiting for initial ledger sync...'));
    setText('desk-exl-orders-cnt', `${lg.open_orders_count || 0} / ${lg.total_orders_count || 0}`);
    setText('desk-exl-trades-cnt', t(`${lg.total_trades_count || 0} 笔 (${rpnl >= 0 ? '+' : ''}$${fmtNum(rpnl, 2)})`, `${lg.total_trades_count || 0} (${rpnl >= 0 ? '+' : ''}$${fmtNum(rpnl, 2)})`));
    setText('desk-exl-fees-sub', t(`累计成交手续费: $${fmtNum(lg.total_fees_usd || 0, 4)}`, `Cumulative Fees: $${fmtNum(lg.total_fees_usd || 0, 4)}`));

    const statuses = lg.account_statuses || [];
    setHtml('desk-exl-status-pills', statuses.map(st => {
        const cls = st.sync_ok ? 'tag-positive' : 'tag-warning';
        const txt = st.sync_ok
            ? `${String(st.exchange).toUpperCase()} · ${t(`仓位 ${st.open_positions_count} / 委托 ${st.synced_orders_count} / 成交 ${st.synced_trades_count}`, `Pos ${st.open_positions_count} / Ord ${st.synced_orders_count} / Fill ${st.synced_trades_count}`)}`
            : `${String(st.exchange).toUpperCase()} · ${t('同步受限', 'Sync Restricted')}`;
        return `<span class="tag ${cls} mono">${escapeHtml(txt)}</span>`;
    }).join('') || `<span class="muted" style="font-size:0.8125rem;">${t('自动只读镜像各实盘交易所的委托订单、成交明细与实时持仓。', 'Read-only mirror of live exchange orders, trade fills, and futures positions.')}</span>`);

    const pEl = document.getElementById('desk-exl-panel-positions');
    const oEl = document.getElementById('desk-exl-panel-orders');
    const tEl = document.getElementById('desk-exl-panel-trades');
    if (pEl) pEl.style.display = (deskLedgerSection === 'all' || deskLedgerSection === 'positions') ? '' : 'none';
    if (oEl) oEl.style.display = (deskLedgerSection === 'all' || deskLedgerSection === 'orders') ? '' : 'none';
    if (tEl) tEl.style.display = (deskLedgerSection === 'all' || deskLedgerSection === 'trades') ? '' : 'none';

    const matchFilter = (ex, sym, id1, id2) => {
        if (venueFilter !== 'all' && String(ex).toLowerCase() !== venueFilter) return false;
        if (!kw) return true;
        return String(sym || '').toUpperCase().includes(kw)
            || String(id1 || '').toUpperCase().includes(kw)
            || String(id2 || '').toUpperCase().includes(kw);
    };

    const filtPos = (lg.positions || []).filter(p => matchFilter(p.exchange, p.symbol, p.direction, ''));
    const filtOrd = (lg.orders || []).filter(o => {
        if (!matchFilter(o.exchange, o.symbol, o.order_id, o.client_order_id)) return false;
        return ordStFilter === 'all' || classifyDeskLedgerOrderStatus(o.status).bucket === ordStFilter;
    });
    const filtTrd = (lg.trades || []).filter(tr => matchFilter(tr.exchange, tr.symbol, tr.trade_id, tr.order_id));

    renderDeskExchangePositionsRows(filtPos);
    renderDeskExchangeOrdersRows(filtOrd);
    renderDeskExchangeTradesRows(filtTrd);
}

function renderDeskExchangePositionsRows(positions) {
    setText('desk-exl-pos-meta', t(`${positions.length} 个在途仓位`, `${positions.length} Open Position(s)`));
    setHtml('desk-exl-positions-tbody', positions.map(p => {
        const isLong = String(p.direction).toUpperCase() === 'LONG';
        const upnl = Number(p.unrealized_pnl_usd || 0);
        const fund = Number(p.cumulative_funding_usd || 0);
        const liqTxt = p.liquidation_price != null ? `$${fmtNum(p.liquidation_price, 4)}` : '--';
        return `<tr>
            <td><strong>${escapeHtml(String(p.exchange).toUpperCase())}</strong></td>
            <td><strong class="mono">${escapeHtml(p.symbol)}</strong><div class="muted" style="font-size:0.75rem;">${escapeHtml(String(p.margin_mode).toUpperCase())} · ${t('保证金', 'Margin')} $${fmtNum(p.margin_used_usd, 2)}</div></td>
            <td><span class="tag ${isLong ? 'tag-positive' : 'tag-warning'} mono">${isLong ? 'LONG' : 'SHORT'} · ${fmtNum(p.leverage, 1)}x</span></td>
            <td class="num mono"><strong>${p.quantity}</strong><div class="muted" style="font-size:0.75rem;">$${fmtNum(p.notional_usd, 2)}</div></td>
            <td class="num mono">$${fmtNum(p.entry_price, 4)} → $${fmtNum(p.mark_price, 4)}</td>
            <td class="num mono">${liqTxt}</td>
            <td class="num mono ${fund >= 0 ? 'pos' : 'neg'}">${fund >= 0 ? '+' : ''}$${fmtNum(fund, 4)}</td>
            <td class="num mono ${upnl >= 0 ? 'pos' : 'neg'}"><strong>${upnl >= 0 ? '+' : ''}$${fmtNum(upnl, 4)}</strong></td>
        </tr>`;
    }).join('') || `<tr><td colspan="8" class="muted">${t('各实盘交易所当前均无在途合约持仓。', 'No open futures positions across connected live exchanges.')}</td></tr>`);
}

function renderDeskExchangeOrdersRows(orders) {
    setText('desk-exl-orders-meta', t(`${orders.length} 笔委托单`, `${orders.length} Order(s)`));
    setHtml('desk-exl-orders-tbody', orders.map(o => {
        const stInfo = classifyDeskLedgerOrderStatus(o.status);
        const isBuy = o.side === 'buy';
        const cid = String(o.client_order_id || '');
        const isBot = cid.toLowerCase().startsWith('arb') || cid.toLowerCase().startsWith('hl-');
        const srcTag = isBot
            ? `<span class="tag tag-cyan">${t('系统策略单', 'Bot')}</span>`
            : `<span class="muted">${t('交易所委托', 'Venue')}</span>`;
        const avgTxt = Number(o.avg_fill_price || 0) > 0 ? `$${fmtNum(o.avg_fill_price, 4)}` : '--';
        return `<tr>
            <td class="mono muted">${fmtTime(o.updated_at_ms || o.created_at_ms)}</td>
            <td><strong>${escapeHtml(String(o.exchange).toUpperCase())}</strong> · <span class="tag">${o.instrument === 'spot' ? t('现货', 'Spot') : t('永续', 'Perp')}</span></td>
            <td class="mono"><strong>${escapeHtml(o.symbol)}</strong></td>
            <td><span class="mono ${isBuy ? 'pos' : 'cyan-text'}"><strong>${isBuy ? 'BUY' : 'SELL'}</strong></span> · <span class="mono muted">${escapeHtml(o.order_type)}${o.reduce_only ? ' (RO)' : ''}</span></td>
            <td class="num mono">$${fmtNum(o.price, 4)} / ${avgTxt}</td>
            <td class="num mono">${o.executed_qty} / ${o.orig_qty}</td>
            <td class="num mono">$${fmtNum(o.notional_usd, 2)}</td>
            <td class="mono">#${escapeHtml(o.order_id)} ${srcTag}</td>
            <td><span class="tag ${stInfo.cls}">${stInfo.label}</span></td>
        </tr>`;
    }).join('') || `<tr><td colspan="9" class="muted">${t('当前筛选条件下暂无交易所委托订单。', 'No exchange orders found matching current filter.')}</td></tr>`);
}

function renderDeskExchangeTradesRows(trades) {
    setText('desk-exl-trades-meta', t(`${trades.length} 笔成交明细`, `${trades.length} Fill(s)`));
    setHtml('desk-exl-trades-tbody', trades.map(tr => {
        const isBuy = tr.side === 'buy';
        const pnl = Number(tr.realized_pnl_usd || 0);
        const roleCls = tr.role === 'MAKER' ? 'tag-positive' : 'tag';
        return `<tr>
            <td class="mono muted">${fmtTime(tr.timestamp_ms)}</td>
            <td><strong>${escapeHtml(String(tr.exchange).toUpperCase())}</strong> · <span class="tag">${tr.instrument === 'spot' ? t('现货', 'Spot') : t('永续', 'Perp')}</span></td>
            <td class="mono"><strong>${escapeHtml(tr.symbol)}</strong></td>
            <td><span class="mono ${isBuy ? 'pos' : 'cyan-text'}"><strong>${isBuy ? 'BUY' : 'SELL'}</strong></span> <span class="tag ${roleCls} mono">${escapeHtml(tr.role)}</span></td>
            <td class="num mono">$${fmtNum(tr.price, 4)} × ${tr.qty}</td>
            <td class="num mono">$${fmtNum(tr.quote_qty_usd, 2)}</td>
            <td class="num mono">${fmtNum(tr.fee, 5)} ${escapeHtml(tr.fee_asset)}</td>
            <td class="num mono ${pnl > 0 ? 'pos' : (pnl < 0 ? 'neg' : 'muted')}">${pnl !== 0 ? `${pnl > 0 ? '+' : ''}$${fmtNum(pnl, 4)}` : '--'}</td>
            <td class="mono muted">#${escapeHtml(tr.trade_id)}<div style="font-size:0.7rem;">Ord #${escapeHtml(tr.order_id || '--')}</div></td>
        </tr>`;
    }).join('') || `<tr><td colspan="9" class="muted">${t('当前筛选条件下暂无交易所成交记录。', 'No exchange trade fills found matching current filter.')}</td></tr>`);
}

/**
 * 按运行阶段渲染收益总览的策略列表，窄屏逐项展示成交与盈亏标签。
 * @param {Array<object>} instances 策略快照列表
 */
function renderDeskInstances(instances) {
    const sorted = [...instances].sort((a, b) =>
        deskStageSortRank(a.stage) - deskStageSortRank(b.stage) || String(a.instance_id).localeCompare(String(b.instance_id))
    );
    setHtml('desk-instances-tbody', sorted.map(i => {
        const isLive = i.stage === 'production_live' || i.stage === 'canary_live';
        let stCls = i.stage === 'shadow_paper' ? 'tag-cyan' : 'tag-warning';
        if (i.stage === 'production_live') stCls = 'tag-positive';
        const pnl = Number(i.realized_pnl_usd);
        const safeName = escapeHtml(localizeName(i.name));
        const symbols = i.symbols || [];
        const visible = symbols.slice(0, 6).map(escapeHtml).join(', ');
        const more = symbols.length > 6 ? ` +${symbols.length - 6}` : '';
        const liveBtn = isLive
            ? `<button type="button" class="tip-pill-btn strategy-link" data-id="${escapeHtml(i.instance_id)}"
                onclick="openStrategyPage(this.dataset.id)">${t('查看实况 →', 'Live Detail →')}</button>`
            : '';
        return `<tr>
            <td>
                <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                    <strong>${safeName}</strong>
                    <button class="tip-pill-btn" data-arch="${escapeHtml(i.archetype)}" data-name="${safeName}"
                        onclick="openStrategyGuideModal(this.dataset.arch, this.dataset.name)">${t('ⓘ 原理', 'ⓘ Guide')}</button>
                    ${liveBtn}
                </div>
                <div class="muted">${escapeHtml(depthLabel(i.depth_tier))} · ${visible}${more}</div>
            </td>
            <td><span class="tag ${stCls}">${escapeHtml(stageLabel(i.stage))}</span></td>
            <td class="num" data-label="${t('成交 / 试跑', 'Fills / paper')}">${i.trades_count} / ${i.shadow_signals_count}</td>
            <td class="num ${pnl >= 0 ? 'pos' : 'neg'}" data-label="${t('累计净盈亏', 'Net PnL')}">
                <strong>${pnl >= 0 ? '+' : ''}$${fmtNum(pnl, 4)}</strong></td>
        </tr>`;
    }).join(''));
}

const ALGO_META_DICT = {
    cross_funding: { zh: '跨所双永续费率差', en: 'Cross-Perp Funding', tag: 'tag-positive' },
    perp_spatial: { zh: '跨所双永续价差', en: 'Dual-Perp Spatial', tag: 'tag-cyan' },
    maker_taker: { zh: '主从被动挂单对冲', en: 'Lead-Lag Maker-Taker', tag: 'tag-cyan' },
    basis_mr: { zh: '永续基差均值回归', en: 'Perp Z-Score Mean-Rev', tag: 'tag-cyan' },
    spatial_spot: { zh: '跨所现货双边吃单', en: 'Cross-CEX Spot Taker', tag: '' },
    spot_funding: { zh: '同所期现吃资金费', en: 'Spot-Perp Funding', tag: 'tag-positive' },
    stable_bridge: { zh: '稳定币桥梁汇率', en: 'Stablecoin Bridge FX', tag: 'tag-positive' },
    triangular: { zh: '单所三角汇率闭环', en: 'Triangular Cycle', tag: '' },
    dislocation: { zh: '主从盘插针狙击', en: 'Dislocation Sniper', tag: 'tag-warning' },
    quant_xs: { zh: '量化-多空截面强弱对冲', en: 'Quant Cross-Sectional L/S', tag: 'tag-positive' },
    quant_obi: { zh: '量化-微观盘口失衡反转', en: 'Quant Micro OBI Reversal', tag: 'tag-cyan' },
    quant_breakout: { zh: '量化-波动率突破共振 CTA', en: 'Quant Volatility Breakout', tag: 'tag-warning' },
    quant_ml: { zh: '量化-机器学习自进化 GBDT', en: 'Quant Self-Evolving GBDT', tag: 'tag-positive' },
    quant_hl_cascade: { zh: '量化-链上强平瀑布反转', en: 'Quant On-Chain OI Cascade', tag: 'tag-warning' }
};

function classifyOpportunityAlgoKey(opp) {
    const rk = String(opp?.route_key || '');
    const st = String(opp?.strategy || '').toLowerCase();
    if (rk.startsWith('quant_xs:')) return 'quant_xs';
    if (rk.startsWith('quant_obi:')) return 'quant_obi';
    if (rk.startsWith('quant_breakout:')) return 'quant_breakout';
    if (rk.startsWith('quant_ml:')) return 'quant_ml';
    if (rk.startsWith('quant_hl_cascade:')) return 'quant_hl_cascade';
    if (rk.startsWith('maker_taker:')) return 'maker_taker';
    if (rk.startsWith('perp_spatial:')) return 'perp_spatial';
    if (rk.startsWith('basis_mr:')) return 'basis_mr';
    if (rk.startsWith('cross_funding:')) return 'cross_funding';
    if (rk.startsWith('stable_bridge:')) return 'stable_bridge';
    if (rk.startsWith('dislocation:') || st.includes('dislocation')) return 'dislocation';
    if (rk.startsWith('tri:') || st.includes('triangular')) return 'triangular';
    if (rk.startsWith('funding:') || st.includes('funding')) return 'spot_funding';
    return 'spatial_spot';
}

function algoBadgeHtml(opp) {
    const k = classifyOpportunityAlgoKey(opp);
    const meta = ALGO_META_DICT[k] || ALGO_META_DICT.spatial_spot;
    const label = isEn() ? meta.en : meta.zh;
    return `<span class="tag ${meta.tag}">${escapeHtml(label)}</span>`;
}

function synthesizeFallbackAlgoStats(opps) {
    const counts = new Map();
    for (const o of (opps || [])) {
        const k = classifyOpportunityAlgoKey(o);
        const cur = counts.get(k) || { count: 0, sumBps: 0, maxBps: 0, sumUsd: 0, topSym: null, lastTs: null };
        const bps = Number(o.net_edge_bps || 0);
        const usd = Number(o.expected_profit_usd || 0);
        cur.count += 1;
        cur.sumBps += bps;
        if (cur.count === 1 || bps > cur.maxBps) cur.maxBps = bps;
        cur.sumUsd += usd;
        if (!cur.topSym && o.legs?.[0]?.symbol) cur.topSym = o.legs[0].symbol;
        if (!cur.lastTs || Number(o.detected_at_ms || 0) > cur.lastTs) cur.lastTs = Number(o.detected_at_ms || 0);
        counts.set(k, cur);
    }
    const total = Array.from(counts.values()).reduce((a, b) => a + b.count, 0);
    return Object.entries(ALGO_META_DICT).map(([key, meta]) => {
        const c = counts.get(key);
        return {
            algorithm_key: key,
            label_zh: meta.zh,
            label_en: meta.en,
            opportunities_count: c ? c.count : 0,
            share_pct: (total > 0 && c) ? ((c.count * 100) / total).toFixed(1) : '0.0',
            avg_net_edge_bps: (c && c.count > 0) ? (c.sumBps / c.count).toFixed(2) : '0.00',
            max_net_edge_bps: c ? c.maxBps.toFixed(2) : '0.00',
            cumulative_expected_profit_usd: c ? c.sumUsd.toFixed(4) : '0.0000',
            top_symbol: c?.topSym || null,
            last_detected_at_ms: c?.lastTs || null
        };
    }).sort((a, b) => Number(b.opportunities_count) - Number(a.opportunities_count));
}

function renderAlgorithmLeaderboard(algoStats, opps) {
    const tb = document.getElementById('algo-leaderboard-tbody');
    if (!tb) return;
    const rows = (Array.isArray(algoStats) && algoStats.length > 0)
        ? algoStats
        : synthesizeFallbackAlgoStats(opps);
    const activeAlgos = rows.filter(r => Number(r.opportunities_count || 0) > 0).length;
    const totalHits = rows.reduce((acc, r) => acc + Number(r.opportunities_count || 0), 0);
    setText('algo-leaderboard-meta', t(
        `已纳入 14 大算法（9 套套利 + 4 套规则量化 + 1 套自进化 GBDT）对比 · 当前 ${activeAlgos} 类算法已捕获共 ${totalHits} 次机会`,
        `14 Algorithms (9 Arbitrage + 4 Rule Quant + 1 Auto-GBDT) · ${activeAlgos} active captured ${totalHits} signals`
    ));

    setHtml(tb, rows.map((r, idx) => {
        const cnt = Number(r.opportunities_count || 0);
        const share = Math.min(100, Math.max(0, Number(r.share_pct || 0)));
        const meta = ALGO_META_DICT[r.algorithm_key] || { zh: r.label_zh, en: r.label_en, tag: '' };
        const title = isEn() ? (r.label_en || meta.en) : (r.label_zh || meta.zh);
        const rankBadge = cnt > 0 && idx === 0
            ? `<span class="tag tag-positive">#1 ${t('最多机会', 'Top Volume')}</span>`
            : `<span class="mono muted">#${idx + 1}</span>`;
        return `<tr>
            <td>${rankBadge}</td>
            <td><span class="tag ${meta.tag}"><strong>${escapeHtml(title)}</strong></span></td>
            <td style="min-width:170px;">
                <div style="display:flex;justify-content:space-between;margin-bottom:4px;font-variant-numeric:tabular-nums;">
                    <strong>${cnt} ${t('次', 'hits')}</strong>
                    <span class="muted">${fmtNum(share, 1)}%</span>
                </div>
                <div class="progress-track"><div class="progress-fill ${cnt > 0 ? 'green' : ''}" style="width:${share}%;"></div></div>
            </td>
            <td class="num ${cnt > 0 ? 'pos' : 'muted'}">${cnt > 0 ? `+${fmtNum(r.avg_net_edge_bps, 2)} bps` : '—'}</td>
            <td class="num ${cnt > 0 ? 'pos' : 'muted'}">${cnt > 0 ? `+${fmtNum(r.max_net_edge_bps, 2)} bps` : '—'}</td>
            <td class="num ${cnt > 0 ? 'pos' : 'muted'}"><strong>${cnt > 0 ? `+$${fmtNum(r.cumulative_expected_profit_usd, 2)}` : '$0.00'}</strong></td>
            <td class="mono">${r.top_symbol ? escapeHtml(r.top_symbol) : '<span class="muted">—</span>'}</td>
            <td class="mono muted">${r.last_detected_at_ms ? fmtTime(r.last_detected_at_ms) : '—'}</td>
            <td><button type="button" class="btn btn-xs" onclick="jumpToAlgoOpportunities('${escapeHtml(r.algorithm_key)}')">${t('查看信号', 'Signals')}</button></td>
        </tr>`;
    }).join(''));
}

function renderDeskQuantFeatureStore(fsSnap) {
    const tb = document.getElementById('desk-quant-paper-tbody');
    if (!tb) return;
    const fs = fsSnap || {};
    const rowsTotal = Number(fs.matured_rows_flushed_total || 0);
    const diskMb = Number(fs.total_disk_bytes || 0) / (1024 * 1024);
    const pending = Number(fs.pending_alignment_rows || 0);
    const ml = fs.ml_auto_train || {};
    const mlGen = Number(ml.active_generation || 0);
    const minReq = Number(ml.min_train_rows_required || 1200);
    const mlTxt = mlGen > 0
        ? t(`GBDT v${mlGen} 已上线 (样本外胜率 ${fmtNum(ml.last_oos_win_rate_pct, 1)}%)`, `GBDT v${mlGen} Active (OOS Win ${fmtNum(ml.last_oos_win_rate_pct, 1)}%)`)
        : t(`GBDT 自动训练攒样本 ${rowsTotal.toLocaleString()}/${minReq.toLocaleString()}`, `GBDT Auto-Train ${rowsTotal.toLocaleString()}/${minReq.toLocaleString()}`);
    setText('desk-quant-fs-meta', t(
        `${mlTxt} · 已落盘: ${rowsTotal.toLocaleString()} 行 (${fmtNum(diskMb, 2)} MB Parquet) · 待对齐: ${pending.toLocaleString()}`,
        `${mlTxt} · Flushed: ${rowsTotal.toLocaleString()} (${fmtNum(diskMb, 2)} MB Parquet) · Pending: ${pending.toLocaleString()}`
    ));
    const paperRows = Array.isArray(fs.quant_paper_stats) ? fs.quant_paper_stats : [];
    setHtml('desk-quant-paper-tbody', paperRows.length ? paperRows.map(p => {
        const closed = Number(p.closed_trades || 0);
        const pnl = Number(p.cumulative_realized_pnl_usd || 0);
        const avgBps = Number(p.avg_realized_net_bps || 0);
        const cls = closed === 0 ? 'muted' : (pnl >= 0 ? 'pos' : 'neg');
        const title = isEn() ? (p.label_en || p.algorithm_key) : (p.label_zh || p.algorithm_key);
        return `<tr>
            <td><strong>${escapeHtml(title)}</strong></td>
            <td class="num mono">${Math.max(1, Math.round(Number(p.horizon_secs || 900) / 60))}m</td>
            <td class="num">${Number(p.signals_emitted || 0)}</td>
            <td class="num cyan-text">${Number(p.open_tickets || 0)}</td>
            <td class="num"><strong>${closed}</strong></td>
            <td class="num ${closed > 0 ? 'pos' : 'muted'}">${closed > 0 ? `${fmtNum(p.win_rate_pct, 1)}%` : '—'}</td>
            <td class="num ${cls}">${closed > 0 ? `${avgBps >= 0 ? '+' : ''}${fmtNum(avgBps, 2)} bps` : '—'}</td>
            <td class="num ${cls}"><strong>${closed > 0 ? `${pnl >= 0 ? '+' : ''}$${fmtNum(pnl, 4)}` : '$0.0000'}</strong></td>
        </tr>`;
    }).join('') : `<tr><td colspan="8" class="muted">${t('正在等待执行节点上报量化策略到期验真统计...', 'Waiting for quant markout verification stats...')}</td></tr>`);
}

function renderOpportunities(opps, total) {
    setText('opps-meta', t(`累计捕捉 ${total} 次净赚钱机会`, `${total} Profitable Signals Captured`));
    const tb = document.getElementById('opps-tbody');
    if (!tb) return;
    const catBar = document.getElementById('seg-opp-cat');
    if (catBar && !catBar.childElementCount) {
        renderOppFilterTabs();
    }
    const q = (document.getElementById('filter-opp-sym')?.value || '').trim().toUpperCase();
    const filtered = opps.filter(o => {
        const algoKey = classifyOpportunityAlgoKey(o);
        const sKey = String(o.strategy || '').toLowerCase();
        const typeOk = matchesOppFilter(algoKey, sKey);
        const symOk = !q || String(o.summary || '').toUpperCase().includes(q) || String(o.route_key || '').toUpperCase().includes(q);
        return typeOk && symOk;
    });

    if (!filtered.length) {
        setHtml(tb, `<tr><td colspan="8" class="muted">${t('当前筛选条件下暂无套利信号，可切换上方分类 Tab 或清空币种搜索词。', 'No arbitrage signals match the current filter. Try switching category tabs or clearing the search filter.')}</td></tr>`);
        return;
    }
    setHtml(tb, filtered.slice(0, 45).map(o => `<tr>
        <td class="mono muted">${fmtTime(o.detected_at_ms)}</td>
        <td>${algoBadgeHtml(o)}</td>
        <td class="mono">${localizeTradeSummary(o.summary)}</td>
        <td class="num">${bpsToPctText(o.gross_edge_bps)}</td>
        <td class="num muted">${o.estimated_fees_bps} bps</td>
        <td class="num pos"><strong>+${bpsToPctText(o.net_edge_bps)}</strong></td>
        <td class="num">$${fmtNum(o.notional_usd, 2)}</td>
        <td class="num pos"><strong>+$${fmtNum(o.expected_profit_usd, 4)}</strong></td>
    </tr>`).join(''));
}

function renderWsShards(sub) {
    setText('ws-kpi-active', t(`${sub.active_topics_count} 个频道`, `${sub.active_topics_count} Topics`));
    setText('ws-kpi-pruned', t(`${sub.pruned_idle_topics_count} 个频道`, `${sub.pruned_idle_topics_count} Topics`));
    setText('ws-kpi-saved', `${sub.bandwidth_saved_pct}%`);
    const barSav = document.getElementById('bar-ws-saved');
    if (barSav) {
        const w = `${Math.min(100, Number(sub.bandwidth_saved_pct || 0))}%`;
        if (barSav.style.width !== w) barSav.style.width = w;
    }
    setText('ws-gov-meta', t(
        `共运行 ${sub.shards.length} 个 WebSocket 连接分片 · 自动限制单连接流数防断线`,
        `Running ${sub.shards.length} active WS shards · Auto-caps streams per socket`
    ));

    setHtml('ws-shards-tbody', sub.shards.map(sh => {
        const pct = Math.min(100, Math.round((sh.stream_count / Math.max(1, sh.max_capacity)) * 100));
        return `<tr>
            <td class="mono cyan-text"><strong>${sh.shard_id}</strong></td>
            <td><span class="tag">${sh.exchange.toUpperCase()}</span></td>
            <td style="min-width:130px;">
                <div class="progress-track"><div class="progress-fill ${pct > 80 ? 'amber' : 'green'}" style="width:${pct}%;"></div></div>
            </td>
            <td class="num">${sh.stream_count} / ${sh.max_capacity} (${pct}%)</td>
            <td class="num">${sh.estimated_kbps} kbps</td>
            <td class="mono muted">${sh.topics.slice(0, 3).join(', ')}${sh.topics.length > 3 ? ' ...' : ''}</td>
        </tr>`;
    }).join(''));
}

/**
 * 单独渲染永续资金费率表（按需订阅 `desk-funding` 页面时不再冗余处理 `books` 数组）。
 * @param {Array<object>} funding 资金费率数组
 */
function renderFundingOnly(funding) {
    const sortedFunding = [...(funding || [])].sort((a, b) => Number(b.funding_rate) - Number(a.funding_rate));
    setHtml('funding-tbody', sortedFunding.map(f => {
        const bps = (Number(f.funding_rate) * 10000).toFixed(2);
        const apr = (Number(f.funding_rate) * 3 * 365 * 100).toFixed(1);
        const isHl = String(f.exchange || '').toLowerCase() === 'hyperliquid';
        const exBadge = isHl
            ? `<span class="tag tag-cyan">HYPERLIQUID · ${t('1h结算', '1h Settle')}</span>`
            : `<span class="tag">${f.exchange.toUpperCase()}</span>`;
        return `<tr>
            <td class="mono"><strong>${f.symbol}</strong></td>
            <td>${exBadge}</td>
            <td class="num ${bps >= 0 ? 'pos' : 'neg'}">${bps >= 0 ? '+' : ''}${bps} bps</td>
            <td class="num ${apr >= 25 ? 'pos' : ''}"><strong>${apr}%</strong> ${apr >= 25 ? `<span class="tag tag-positive">${t('高息推荐', 'High Yield')}</span>` : ''}</td>
            <td class="num">$${fmtNum(f.mark_price, 2)}</td>
            <td><span class="tag ${f.source === 'live_ws' ? 'tag-positive' : ''}">${f.source === 'live_ws' ? t('实盘WS', 'Live WS') : t('模拟行情', 'Sim Feed')}</span></td>
        </tr>`;
    }).join(''));
}

/**
 * 单独渲染实时买卖盘口表（按需订阅 `desk-market` 页面时不再冗余处理 `funding` 数组）。
 * @param {Array<object>} books 盘口快照数组
 */
function renderOrderbooksOnly(books) {
    const q = (document.getElementById('filter-book-sym')?.value || '').trim().toUpperCase();
    const filteredBooks = (books || []).filter(b => {
        const instOk = bookFilterType === 'all' || b.instrument === bookFilterType;
        const symOk = !q || b.symbol.toUpperCase().includes(q) || b.exchange.toUpperCase().includes(q);
        return instOk && symOk;
    });

    setHtml('books-tbody', filteredBooks.slice(0, 64).map(b => {
        const bid = b.bids[0]?.price || 0;
        const ask = b.asks[0]?.price || 0;
        const spreadBps = bid > 0 ? (((ask - bid) / bid) * 10000).toFixed(2) : '0.00';
        const bidDepth = b.bids.reduce((acc, l) => acc + Number(l.price) * Number(l.quantity), 0);
        const askDepth = b.asks.reduce((acc, l) => acc + Number(l.price) * Number(l.quantity), 0);
        return `<tr>
            <td class="mono"><strong>${b.symbol}</strong></td>
            <td><span class="tag ${b.instrument === 'spot' ? 'tag-cyan' : ''}">${b.instrument === 'spot' ? t('现货', 'Spot') : t('永续合约', 'Perp')}</span></td>
            <td><strong>${b.exchange.toUpperCase()}</strong></td>
            <td class="num pos">${bid}</td>
            <td class="num neg">${ask}</td>
            <td class="num">${spreadBps} bps</td>
            <td class="num muted">$${fmtNum(bidDepth, 0)}</td>
            <td class="num muted">$${fmtNum(askDepth, 0)}</td>
            <td><span class="tag ${b.source === 'live_ws' ? 'tag-positive' : ''}">${b.source === 'live_ws' ? t('实盘WS', 'Live WS') : t('模拟行情', 'Sim Feed')}</span></td>
        </tr>`;
    }).join('') || `<tr><td colspan="9" class="muted">${t('没有匹配的盘口数据', 'No matching orderbooks found')}</td></tr>`);
}

function renderBooksAndFunding(books, funding) {
    renderOrderbooksOnly(books || []);
    if (Array.isArray(funding) && funding.length > 0) {
        renderFundingOnly(funding);
    }
}

function renderPositions(positions) {
    if (!positions.length) {
        setHtml('positions-tbody', `<tr><td colspan="10" class="muted">${t('当前暂无持仓中的期现对冲收息仓位。', 'No open delta-neutral cash & carry positions at this moment.')}</td></tr>`);
        return;
    }
    setHtml('positions-tbody', positions.map(p => {
        const dist = Number(p.distance_to_liq_pct);
        const distCls = dist < 18 ? 'neg' : (dist < 25 ? 'warn-text' : 'pos');
        const barCls = dist < 18 ? 'red' : (dist < 25 ? 'amber' : 'green');
        const pnl = Number(p.net_pnl_usd);
        return `<tr>
            <td class="mono"><strong>${p.exchange.toUpperCase()} · ${p.symbol}</strong><div class="muted">${t(`每 ${p.funding_interval_hours} 小时结算收息`, `Settles every ${p.funding_interval_hours}h`)}</div></td>
            <td><span class="tag ${p.status === 'open' ? 'tag-positive' : ''}">${p.status === 'open' ? t('持仓收息中', 'Accruing Yield') : t('已平仓', 'Closed')}</span></td>
            <td class="num">${p.base_qty} ($${fmtNum(p.notional_usd, 0)})</td>
            <td class="num">${p.leverage}x / ${p.margin_ratio_pct}%</td>
            <td style="min-width:125px;">
                <div class="mono ${distCls}"><strong>${p.distance_to_liq_pct}%</strong></div>
                <div class="progress-track"><div class="progress-fill ${barCls}" style="width:${Math.min(100, dist * 2)}%;"></div></div>
            </td>
            <td>${renderAdlLights(p.adl_lights || 2)}</td>
            <td class="num">${p.breakeven_days} ${t('天', 'd')}</td>
            <td class="num pos"><strong>${p.current_apr_pct}%</strong></td>
            <td class="num pos">+$${fmtNum(p.accrued_funding_usd, 4)}</td>
            <td class="num ${pnl >= 0 ? 'pos' : 'neg'}"><strong>${pnl >= 0 ? '+' : ''}$${fmtNum(pnl, 4)}</strong></td>
            
        </tr>`;
    }).join(''));
}

function renderOmsAndTriangles(dust, triangles, execs) {
    setHtml('dust-tbody', dust.length ? dust.map(d => `<tr>
        <td><strong>${d.exchange.toUpperCase()}</strong></td>
        <td class="mono">${d.asset}</td>
        <td class="num">${d.dust_qty}</td>
        <td class="num">$${d.estimated_usd}</td>
        <td><span class="tag ${d.sweepable ? 'tag-positive' : ''}">${d.sweepable ? t('满$5可换回USDT', 'Ready to Sweep (>= $5)') : t('未满$5累计中', 'Accumulating (< $5)')}</span></td>
    </tr>`).join('') : `<tr><td colspan="5" class="muted">${t('账户干净，当前没有零散碎币残余', 'Clean ledger — zero fractional coin dust pending')}</td></tr>`);

    setHtml('triangles-tbody', triangles.map(tr => `<tr>
        <td class="mono cyan-text"><strong>${tr.name}</strong></td>
        <td><span class="tag">${tr.quote_asset}</span></td>
        <td class="mono">${tr.leg1_symbol}</td>
        <td class="mono">${tr.leg2_symbol}</td>
        <td class="mono">${tr.leg3_symbol}</td>
    </tr>`).join(''));

    const filteredExecs = execs.filter(e => execFilterType === 'all' || e.status === execFilterType);
    setHtml('execs-tbody', filteredExecs.length ? filteredExecs.slice(0, 30).map(e => {
        const pnl = Number(e.realized_pnl_usd);
        const stCls = e.status === 'filled' ? 'tag-positive' : 'tag-warning';
        const stText = e.status === 'filled' ? t('双边成功', 'Dual-Leg Filled') : t('单边失败已自动平仓', 'Auto-Unwound');
        return `<tr>
            <td class="mono muted">${fmtTime(e.timestamp_ms)}</td>
            <td><span class="tag ${strategyTagClass(e.strategy)}">${localizeStrategyLabel(e.strategy)}</span></td>
            <td><span class="tag ${stCls}">${stText}</span></td>
            <td class="mono">${localizeTradeSummary(e.summary)}</td>
            <td class="num">$${fmtNum(e.notional_usd, 2)}</td>
            <td class="num muted">$${fmtNum(e.total_fees_usd, 4)}</td>
            <td class="num ${pnl >= 0 ? 'pos' : 'neg'}"><strong>${pnl >= 0 ? '+' : ''}$${fmtNum(pnl, 4)}</strong></td>
            <td class="num muted">${e.total_latency_us} ${t('微秒', 'µs')}</td>
        </tr>`;
    }).join('') : `<tr><td colspan="8" class="muted">${t('当前筛选状态下暂无成交记录', 'No execution records match the selected status')}</td></tr>`);
}

function renderWaterfallAndDecay(wf, decay) {
    const netVal = Number(wf.net_realized_pnl_usd || 0);
    setText('wf-net-banner', `${t('最终落袋净利润: ', 'Net Realized Profit: ')}${netVal >= 0 ? '+' : ''}$${fmtNum(netVal, 4)}`);
    setClass('wf-net-banner', `tag ${netVal >= 0 ? 'tag-positive' : 'tag-negative'}`);

    const incomes = [
        { label: t('➕ 跨所搬砖与三角毛差价收入', '➕ Gross Spatial & Triangular Spread'), val: Number(wf.gross_spread_usd || 0) },
        { label: t('➕ 永续合约资金费利息收入', '➕ Perpetual Funding Rate Yield'), val: Number(wf.funding_income_usd || 0) },
        { label: t('➕ 挂单做市负费率返佣收入', '➕ Passive Maker Fee Rebates'), val: Number(wf.maker_rebates_usd || 0) },
        { label: t('➕ 期现基差回归贡献', '➕ Spot-Perp Basis Convergence'), val: Number(wf.basis_convergence_usd || 0) }
    ];
    const costs = [
        { label: t('➖ 交易所吃单手续费支出', '➖ Exchange Taker Fees'), val: Math.abs(Number(wf.taker_fees_usd || 0)) },
        { label: t('➖ 盘口深度滑点损耗', '➖ Orderbook VWAP Slippage'), val: Math.abs(Number(wf.slippage_cost_usd || 0)) },
        { label: t('➖ 单边失败应急平仓磨损', '➖ Single-Leg Rollback Friction'), val: Math.abs(Number(wf.rollback_friction_usd || 0)) }
    ];
    const maxScale = Math.max(0.01, ...incomes.map(i => Math.abs(i.val)), ...costs.map(c => c.val));

    setHtml('wf-income-col', incomes.map(it => {
        const pct = Math.min(100, Math.round((Math.abs(it.val) / maxScale) * 100));
        return `<div class="wf-bar-row">
            <div class="wf-bar-top">
                <span class="kpi-label">${it.label}</span>
                <strong class="mono pos">+${fmtNum(it.val, 4)} USD</strong>
            </div>
            <div class="progress-track"><div class="progress-fill green" style="width:${pct}%;"></div></div>
        </div>`;
    }).join(''));

    setHtml('wf-cost-col', costs.map(it => {
        const pct = Math.min(100, Math.round((it.val / maxScale) * 100));
        return `<div class="wf-bar-row">
            <div class="wf-bar-top">
                <span class="kpi-label">${it.label}</span>
                <strong class="mono neg">-${fmtNum(it.val, 4)} USD</strong>
            </div>
            <div class="progress-track"><div class="progress-fill red" style="width:${pct}%;"></div></div>
        </div>`;
    }).join('') + `<div class="wf-bar-row" style="border-color:var(--apple-blue);">
        <div class="wf-bar-top">
            <span class="kpi-label"><strong>${t('〓 扣除全部成本后最终落袋净赚', '〓 Final Net Realized Profit (After All Costs)')}</strong></span>
            <strong class="mono ${netVal >= 0 ? 'pos' : 'neg'}" style="font-size:16px;">${netVal >= 0 ? '+' : ''}$${fmtNum(netVal, 4)}</strong>
        </div>
    </div>`);

    const rows = [];
    Object.entries(wf.by_strategy || {}).forEach(([k, v]) => rows.push(['按套利策略', t('按套利策略', 'By Strategy'), localizeStrategyLabel(k), v]));
    Object.entries(wf.by_symbol || {}).forEach(([k, v]) => rows.push(['按交易币对', t('按交易币对', 'By Pair'), k, v]));
    Object.entries(wf.by_exchange || {}).forEach(([k, v]) => rows.push(['按交易所', t('按交易所', 'By Exchange'), k.toUpperCase(), v]));
    const filteredRows = rows.filter(r => attrDimFilter === 'all' || r[0] === attrDimFilter);

    setHtml('attribution-tbody', filteredRows.length ? filteredRows.map(([, dimLabel, name, v]) => {
        const n = Number(v);
        return `<tr><td><span class="tag">${dimLabel}</span></td><td class="mono"><strong>${name}</strong></td><td class="num ${n >= 0 ? 'pos' : 'neg'}"><strong>${n >= 0 ? '+' : ''}$${fmtNum(n, 4)}</strong></td></tr>`;
    }).join('') : `<tr><td colspan="3" class="muted">${t('等待成交后自动生成多维收益贡献榜...', 'Waiting for executed trades to populate attribution table...')}</td></tr>`);
}

const RISK_FEED_LIMIT = 15;

/** 按快照展示阈值和实时风控状态，未同步的读数保留中性提示。 */
function renderRiskStatus(risk) {
    const limits = risk.master_ceiling || {};
    const pending = t('待同步', 'Pending');
    const spread = limits.max_rational_spread_bps;
    const depeg = limits.max_stablecoin_depeg_bps;
    const healthy = risk.stablecoin_peg_healthy;
    const isolated = risk.isolated_venues;
    const cards = [
        {
            title: t('跨所价差上限', 'Cross-venue spread limit'),
            status: spread == null ? pending : bpsToPctText(spread),
            description: t('跨所价差超出上限时拦截开仓。', 'Entry is blocked when the cross-venue spread exceeds this limit.')
        },
        {
            title: t('稳定币锚定', 'Stablecoin pegs'),
            status: pending,
            description: `USDC/USDT ${risk.usdc_usdt_peg ?? '—'} · FDUSD/USDT ${risk.fdusd_usdt_peg ?? '—'}`
        },
        {
            title: t('交易所隔离', 'Exchange isolation'),
            status: pending,
            description: t('已隔离的交易所暂停参与交易。', 'Isolated exchanges are excluded from trading.')
        }
    ];
    const [, pegs, venues] = cards;
    if (depeg != null) pegs.description += t(' · 脱锚阈值 ', ' · Depeg limit ') + bpsToPctText(depeg);
    if (typeof healthy === 'boolean') {
        pegs.status = healthy ? t('锚定正常', 'Healthy') : t('脱锚告警', 'Depeg alert');
        pegs.color = healthy ? 'tag-positive' : 'tag-negative';
    }
    if (Array.isArray(isolated)) {
        venues.status = isolated.length ? t(`已隔离 ${isolated.length} 家`, `${isolated.length} isolated`) : t('暂无隔离', 'None isolated');
        venues.color = isolated.length ? 'tag-warning' : 'tag-positive';
        if (isolated.length) venues.description = isolated.join(' · ').toUpperCase();
    }
    setHtml('shields-grid', cards.map(card => `<div class="step-card">
        <strong>${card.title}</strong>
        <span class="tag ${card.color || ''}">${escapeHtml(card.status)}</span>
        <span class="muted">${escapeHtml(card.description)}</span>
    </div>`).join(''));
}

/** 快照按时间倒序，合并相同事件时保留最近一次，级别、类别、标题、正文和确认状态均需一致。 */
function groupDeskAlerts(alerts) {
    const events = new Map();
    for (const alert of alerts) {
        const key = JSON.stringify([alert.severity, alert.category, alert.title, alert.message, alert.acknowledged]);
        const current = events.get(key);
        if (current) {
            current.count++;
            continue;
        }
        events.set(key, { alert, count: 1 });
    }
    return Array.from(events.values());
}

// 不同级别同时使用形状与颜色，避免只凭颜色判断。
const ALERT_ICON_PATHS = {
    warning: 'M10.25 4.5a2 2 0 0 1 3.5 0l8 14a1.75 1.75 0 0 1-1.5 2.5H3.75a1.75 1.75 0 0 1-1.5-2.5z M12 9v4.5m0 3.5h.01',
    critical: 'M8 2h8l6 6v8l-6 6H8l-6-6V8z M12 7v6m0 4h.01',
    info: 'M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0 M12 11v6m0-10h.01'
};

/** 用不同形状和文字区分级别，标题和说明始终在同一列阅读。 */
function deskAlertItem({ alert, count }) {
    const level = String(alert.severity).toLowerCase();
    const severity = Object.hasOwn(ALERT_ICON_PATHS, level) ? level : 'info';
    const repeated = count > 1 ? `<span class="alert-count">${t(`${count} 次`, `×${count}`)}</span>` : '';
    const description = alert.message ? `<p>${escapeHtml(alert.message)}</p>` : '';
    return `<li class="alert-item" data-level="${severity}">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="${ALERT_ICON_PATHS[severity]}"/></svg>
        <div class="alert-content">
            <div class="alert-title"><strong>${escapeHtml(alert.title)}</strong>${repeated}</div>
            ${description}
        </div>
        <div class="alert-meta">
            <time>${fmtTime(alert.timestamp_ms)}</time>
            <span>${localizeSeverity(severity)}</span>
        </div>
    </li>`;
}

/** 切换合并方式只影响本地显示，数量始终对应同一批最近告警。 */
function renderDeskAlerts(alerts) {
    const recent = alerts.slice(0, RISK_FEED_LIMIT);
    const toggle = document.getElementById('group-alerts');
    toggle.disabled = recent.length === 0;
    const items = toggle.checked ? groupDeskAlerts(recent) : recent.map(alert => ({ alert, count: 1 }));
    const summary = t(`最近 ${recent.length} 条`, `Latest ${recent.length}`);
    const groups = items.length < recent.length ? t(` · ${items.length} 组`, ` · ${items.length} groups`) : '';
    setText('alert-window', summary + groups);
    const empty = `<li class="muted">${t('暂无告警通知', 'No recent alerts')}</li>`;
    setHtml('alert-list', items.map(deskAlertItem).join('') || empty);
}

/** 用同一份快照刷新三个标签，保留当前选中的告警、拒单或风控状态。 */
function renderShieldsAndAlerts(risk, alerts) {
    renderRiskStatus(risk);
    const rejected = (risk.recent_rejections || []).slice(0, RISK_FEED_LIMIT);
    setLabeledRows('risk-rejects-tbody', rejected.map(r => `<tr>
        <td class="mono muted">${fmtTime(r.timestamp_ms)}</td>
        <td><span class="tag ${strategyTagClass(r.strategy)}">${escapeHtml(localizeStrategyLabel(r.strategy))}</span></td>
        <td class="mono route">${escapeHtml(r.route_key)}</td>
        <td class="neg">${escapeHtml(r.reason)}</td>
    </tr>`).join('') || `<tr><td colspan="4" class="muted">${t('暂无风控拒单记录', 'No recent risk rejections')}</td></tr>`);

    renderDeskAlerts(alerts);
}

function sandboxStatusBadge(status) {
    if (status === 'healthy') {
        return `<span class="tag tag-positive">${t('健康运行', 'HEALTHY')}</span>`;
    }
    if (status === 'quarantined_panic') {
        return `<span class="tag tag-negative">${t('已隔离 (捕获Panic)', 'QUARANTINED (PANIC)')}</span>`;
    }
    if (status === 'quarantined_latency_sla') {
        return `<span class="tag tag-warning">${t('已隔离 (耗时超限)', 'QUARANTINED (SLA)')}</span>`;
    }
    return `<span class="tag">${status}</span>`;
}

function renderDeskClusterView(cl) {
    if (!cl) return;
    const totalConflated = (cl.shards || []).reduce((acc, s) => acc + Number(s.conflated_ticks_total || 0), 0);

    setText('desk-cl-role', cl.active_node_role || 'all-in-one');
    setText('desk-cl-shards', t(`${cl.worker_shards_count} 个独立分片`, `${cl.worker_shards_count} Shards`));
    setText('desk-cl-syms', t(
        `O(1) 倒排索引路由币对: ${cl.indexed_symbols_count} · 策略绑定: ${cl.indexed_strategy_bindings}`,
        `O(1) Indexed Pairs: ${cl.indexed_symbols_count} · Strategy Bindings: ${cl.indexed_strategy_bindings}`
    ));
    setText('desk-cl-pruned', `${cl.inverted_index_pruned_pct}%`);
    setText('desk-cl-conflated', fmtNum(totalConflated, 0));
    setText('desk-cl-wal', t(
        `异步 WAL 已落盘批次: ${cl.wal_writer.flushed_batches_total} · 队列积压: ${cl.wal_writer.pending_queue_depth}`,
        `Async WAL Batches: ${cl.wal_writer.flushed_batches_total} · Pending Queue: ${cl.wal_writer.pending_queue_depth}`
    ));

    setHtml('desk-planes-grid', (cl.planes || []).map(p => `
        <div class="step-card">
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;">
                <strong class="mono cyan-text">${p.plane_id} (${p.role})</strong>
                <span class="tag tag-positive">${p.status}</span>
            </div>
            <div style="font-size:13px;margin-bottom:4px;">${p.detail}</div>
            <div class="muted" style="font-size:12px;">${p.isolation_mode}</div>
        </div>
    `).join(''));

    setHtml('desk-shards-tbody', (cl.shards || []).map(sh => `
        <tr>
            <td class="mono cyan-text"><strong>shard-${sh.shard_id}</strong></td>
            <td class="num">${sh.assigned_symbols_count}</td>
            <td class="num">${sh.pending_dirty_symbols}</td>
            <td class="num">${fmtNum(sh.batches_drained_total, 0)}</td>
            <td class="num pos">${fmtNum(sh.conflated_ticks_total, 0)}</td>
            <td class="num mono">${sh.last_batch_eval_us} µs / ${sh.max_batch_eval_us} µs</td>
        </tr>
    `).join(''));

    setHtml('desk-sandboxes-tbody', (cl.sandboxes || []).map(sb => `
        <tr>
            <td><strong>${escapeHtml(sb.label)}</strong><div class="mono muted" style="font-size:11px;">${escapeHtml(sb.strategy_id)}</div></td>
            <td>${sandboxStatusBadge(sb.status)}</td>
            <td class="num">${fmtNum(sb.evaluations_total, 0)}</td>
            <td class="num ${sb.panics_caught_total > 0 ? 'neg' : 'muted'}"><strong>${sb.panics_caught_total}</strong></td>
            <td class="num mono">${sb.last_eval_us} µs / ${sb.max_eval_us} µs</td>
        </tr>
    `).join(''));
}

// ================= 120FPS SCROLL-SAFE WEBSOCKET SCHEDULER =================
// Pauses JSON parsing & DOM mutations during active scroll/wheel/touch gestures,
// and coalesces routine 250ms backend WS pushes onto requestAnimationFrame.
const WS_MIN_RENDER_INTERVAL_MS = 500;
let scrollIdleAtMs = 0;
let scrollResumeTimer = null;
let pendingWsRaw = null;
let wsRafId = 0;
let wsThrottleTimer = null;
let lastWsRenderMs = 0;

function ensureLatestStateParsed() {
    if (pendingWsRaw) {
        try {
            const incoming = JSON.parse(pendingWsRaw);
            if (incoming && incoming._partial && latestState) {
                latestState = Object.assign({}, latestState, incoming);
            } else {
                latestState = incoming;
            }
        } catch (_) {}
        pendingWsRaw = null;
    }
    return latestState;
}

/**
 * 在已建立的观测端 WebSocket 上发送当前视图订阅切换指令，使后端仅推送当前展示页所需的增量切片。
 * @param {string} viewId 当前激活视图 ID
 */
function sendWsViewSubscription(viewId) {
    if (!viewId || !activeWs || activeWs.readyState !== WebSocket.OPEN) return;
    try {
        activeWs.send(JSON.stringify({ op: 'subscribe', view: viewId }));
    } catch (_) {}
}

function flushPendingWsRender() {
    if (!pendingWsRaw) return;
    if (performance.now() < scrollIdleAtMs) return;
    if (wsRafId) return;

    wsRafId = requestAnimationFrame(() => {
        wsRafId = 0;
        if (!pendingWsRaw || performance.now() < scrollIdleAtMs) return;
        const parsed = ensureLatestStateParsed();
        if (parsed) {
            lastWsRenderMs = performance.now();
            renderDashboard(parsed);
        }
    });
}

function handleScrollActivity() {
    scrollIdleAtMs = Math.max(scrollIdleAtMs, performance.now() + 220);
    if (scrollResumeTimer) clearTimeout(scrollResumeTimer);
    scrollResumeTimer = setTimeout(() => {
        scrollResumeTimer = null;
        flushPendingWsRender();
    }, 240);
}

// 按下鼠标/触控板期间暂停后台 innerHTML 重建，防止 pointerdown 与 pointerup 之间按钮节点被替换吞掉点击
window.addEventListener('pointerdown', () => {
    scrollIdleAtMs = Math.max(scrollIdleAtMs, performance.now() + 320);
    if (scrollResumeTimer) clearTimeout(scrollResumeTimer);
    scrollResumeTimer = setTimeout(() => {
        scrollResumeTimer = null;
        flushPendingWsRender();
    }, 340);
}, { passive: true, capture: true });
window.addEventListener('scroll', handleScrollActivity, { passive: true, capture: true });
window.addEventListener('wheel', handleScrollActivity, { passive: true });
window.addEventListener('touchmove', handleScrollActivity, { passive: true });

function scheduleWsRawUpdate(rawJson) {
    pendingWsRaw = rawJson;
    const now = performance.now();
    if (now < scrollIdleAtMs) {
        return;
    }
    const elapsed = now - lastWsRenderMs;
    if (elapsed >= WS_MIN_RENDER_INTERVAL_MS) {
        flushPendingWsRender();
    } else if (!wsThrottleTimer) {
        wsThrottleTimer = setTimeout(() => {
            wsThrottleTimer = null;
            flushPendingWsRender();
        }, WS_MIN_RENDER_INTERVAL_MS - elapsed);
    }
}

function workerStatusBadge(status) {
    if (status === 'online') {
        return `<span class="tag tag-positive">${t('在线运行', 'ONLINE')}</span>`;
    }
    if (status === 'draining') {
        return `<span class="tag tag-warning">${t('优雅排空中', 'DRAINING')}</span>`;
    }
    if (status === 'drained') {
        return `<span class="tag tag-warning">${t('已安全排空', 'DRAINED')}</span>`;
    }
    return `<span class="tag tag-negative">${t('失联已隔离', 'OFFLINE (FENCED)')}</span>`;
}

function formatVenueRttBadges(probes) {
    if (!probes || probes.length === 0) return '<span class="muted">--</span>';
    const sorted = [...probes].sort((a, b) => a.rtt_ms - b.rtt_ms);
    const minRtt = sorted[0]?.rtt_ms ?? 9999;
    return probes.map(p => {
        const cls = p.rtt_ms === minRtt ? 'tag-positive' : 'tag';
        return `<span class="tag ${cls} mono" style="margin-right:4px;">${String(p.exchange).toUpperCase()} ${p.rtt_ms}ms</span>`;
    }).join('');
}

function renderFailoverRows(events) {
    if (!events || events.length === 0) {
        return `<tr><td colspan="5" class="muted">${t('集群运行平稳，暂无节点故障漂移或策略迁移记录', 'Fleet healthy — no failover or lease migration events recorded yet')}</td></tr>`;
    }
    return events.map(ev => `
        <tr>
            <td class="mono muted">${fmtTime(ev.timestamp_ms)}</td>
            <td><strong>${localizeName(ev.strategy_name)}</strong><div class="mono muted" style="font-size:11px;">${ev.instance_id}</div></td>
            <td class="mono"><span class="neg">${ev.from_node_id}</span> &rarr; <span class="pos"><strong>${ev.to_node_id}</strong></span></td>
            <td class="num mono cyan-text"><strong>epoch #${ev.new_lease_epoch}</strong></td>
            <td>${ev.trigger_reason}</td>
        </tr>
    `).join('');
}

function renderDeskFleetView(fl) {
    if (!fl) return;
    setText('desk-fl-online', t(`${fl.online_workers_count} 台在线`, `${fl.online_workers_count} Online`));
    setText('desk-fl-sub', t(
        `排空维护: ${fl.draining_workers_count} · 离线已隔离: ${fl.offline_workers_count}`,
        `Draining: ${fl.draining_workers_count} · Offline Fenced: ${fl.offline_workers_count}`
    ));
    setText('desk-fl-fo-badge', fl.auto_failover_enabled
        ? t('自动故障转移已开启', 'Auto-Failover Enabled')
        : t('自动故障转移已关闭', 'Auto-Failover Disabled'));
    setClass('desk-fl-fo-badge', `tag ${fl.auto_failover_enabled ? 'tag-cyan' : 'tag-warning'}`);
    setText('desk-fl-ttl', t(`${(fl.lease_ttl_ms / 1000).toFixed(1)}s 租约`, `${(fl.lease_ttl_ms / 1000).toFixed(1)}s Lease`));
    setText('desk-fl-exp', `$${fmtNum(fl.cluster_exposure_used_usd, 0)} / $${fmtNum(fl.cluster_exposure_limit_usd, 0)}`);
    setText('desk-fl-api', t(
        `观测端只读接口: ${formatHostShort(deskApiOrigin)}`,
        `Read-Only Desk-API: ${formatHostShort(deskApiOrigin)}`
    ));

    const leaseByInst = new Map((fl.assignments || []).map(a => [a.instance_id, a]));

    setHtml('desk-fleet-nodes-tbody', (fl.nodes || []).map(n => {
        const pnl = Number(n.realized_pnl_usd || 0);
        const stratTags = (n.assigned_instance_ids || []).map(id => {
            const l = leaseByInst.get(id);
            const label = l ? localizeName(l.strategy_name) : id;
            return `<span class="tag tag-cyan" style="margin:2px;">${escapeHtml(label)}</span>`;
        }).join('') || `<span class="muted">${t('空闲待命', 'Standby')}</span>`;

        return `<tr>
            <td>
                <strong class="mono cyan-text">${escapeHtml(n.node_id)}</strong>
                <div class="muted" style="font-size:11px;">${escapeHtml(n.region)} / ${escapeHtml(n.zone)} · ${escapeHtml(n.listen_addr)}</div>
            </td>
            <td>${workerStatusBadge(n.status)}</td>
            <td class="num mono">epoch #${n.lease_epoch}</td>
            <td>${formatVenueRttBadges(n.venue_latencies)}</td>
            <td class="num mono">${n.cpu_usage_pct}% / ${n.worker_shards} ${t('核', 'sh')}</td>
            <td class="num mono">$${fmtNum(n.risk_quota?.allocated_exposure_quota_usd || 0, 0)}</td>
            <td>${stratTags}</td>
            <td class="num ${pnl >= 0 ? 'pos' : 'neg'}">
                <strong>${n.fills_total}</strong> · ${pnl >= 0 ? '+' : ''}$${fmtNum(pnl, 2)}
            </td>
        </tr>`;
    }).join('') || `<tr><td colspan="8" class="muted">${t('正在等待 arb-worker 节点心跳注册...', 'Waiting for arb-worker nodes to register...')}</td></tr>`);

    setHtml('desk-fleet-failovers-tbody', renderFailoverRows(fl.recent_failovers));
}

const WS_BG_HIBERNATE_DELAY_MS = 10000;
let wsPausedByVisibility = false;
let wsVisibilityHibernateTimer = null;

/**
 * 标签页切入后台超过 10 秒时自动挂起 WebSocket 推送实现零后台带宽消耗，切回前台时毫秒级无缝恢复并拉取最新快照。
 */
function handleDeskVisibilityChange() {
    if (document.hidden) {
        if (wsVisibilityHibernateTimer) clearTimeout(wsVisibilityHibernateTimer);
        wsVisibilityHibernateTimer = setTimeout(() => {
            wsVisibilityHibernateTimer = null;
            if (!document.hidden || !sessionToken) return;
            wsPausedByVisibility = true;
            if (wsReconnectTimer) {
                clearTimeout(wsReconnectTimer);
                wsReconnectTimer = null;
            }
            if (activeWs) {
                const closing = activeWs;
                activeWs = null;
                wsConnected = false;
                try { closing.close(); } catch (_) {}
            }
            updateWsBadgeText();
        }, WS_BG_HIBERNATE_DELAY_MS);
    } else {
        if (wsVisibilityHibernateTimer) {
            clearTimeout(wsVisibilityHibernateTimer);
            wsVisibilityHibernateTimer = null;
        }
        if (wsPausedByVisibility) {
            wsPausedByVisibility = false;
            updateWsBadgeText();
            if (sessionToken && !activeWs) {
                connectWebSocket();
            }
        }
    }
}

/**
 * 先通过 Bearer 鉴权头换取 30 秒一次性临时票据再建立只读观测 WebSocket，避免在 URL 查询串暴露长效会话令牌。
 * @returns {Promise<void>}
 */
async function connectWebSocket() {
    if (wsReconnectTimer) {
        clearTimeout(wsReconnectTimer);
        wsReconnectTimer = null;
    }
    if (!sessionToken || wsPausedByVisibility) return;
    let queryAuth = `token=${encodeURIComponent(sessionToken)}`;
    try {
        const tktRes = await deskFetch('/api/desk/auth/ws-ticket', { method: 'POST' });
        if (tktRes && tktRes.ticket) {
            queryAuth = `ticket=${encodeURIComponent(tktRes.ticket)}`;
        }
    } catch (_) {
        // 滚动升级期间若旧网关尚未提供 ws-ticket 接口则平滑回退
    }
    if (!sessionToken) return;
    const viewParam = `view=${encodeURIComponent(currentView)}`;
    const wsUrl = `${deskApiOrigin.replace(/^http/i, 'ws')}/ws?${queryAuth}&${viewParam}`;
    let ws;
    try {
        ws = new WebSocket(wsUrl);
    } catch (_) {
        wsReconnectTimer = setTimeout(connectWebSocket, 1500);
        return;
    }
    activeWs = ws;

    ws.onopen = () => {
        wsConnected = true;
        updateWsBadgeText();
        sendWsViewSubscription(currentView);
    };
    ws.onmessage = ev => {
        scheduleWsRawUpdate(ev.data);
    };
    ws.onclose = () => {
        if (activeWs === ws) activeWs = null;
        wsConnected = false;
        updateWsBadgeText();
        if (sessionToken && !wsPausedByVisibility) {
            wsReconnectTimer = setTimeout(connectWebSocket, 1500);
        }
    };
}

async function loadInitialDeskState() {
    const snap = await deskFetch('/api/desk/state');
    lastWsRenderMs = performance.now();
    renderDashboard(snap);
    connectWebSocket();
}

async function bootstrapDeskSession() {
    if (!sessionToken) {
        showLoginGate();
        return;
    }
    try {
        const me = await deskFetch('/api/desk/auth/me');
        if (!me.authenticated) {
            sessionToken = '';
            localStorage.removeItem(DESK_SESSION_STORAGE_KEY);
            showLoginGate();
            return;
        }
        enterAuthenticatedDesk({
            session_id: me.session_id,
            username: me.username,
            display_name: me.display_name,
            role: me.role
        });
        await loadInitialDeskState();
    } catch (_) {
        sessionToken = '';
        localStorage.removeItem(DESK_SESSION_STORAGE_KEY);
        showLoginGate();
    }
}

window.addEventListener('DOMContentLoaded', async () => {
    // 支持点击遮罩空白处及按 Escape 键快速退出模态 Sheet 与窄屏抽屉导航
    document.querySelectorAll('.modal-backdrop').forEach(backdrop => {
        backdrop.addEventListener('click', e => {
            if (e.target === backdrop) backdrop.classList.remove('open');
        });
    });
    document.addEventListener('click', e => {
        document.querySelectorAll('.topbar-menu[open]').forEach(menu => {
            if (!menu.contains(e.target)) menu.removeAttribute('open');
        });
    });
    document.addEventListener('keydown', e => {
        if (e.key === 'Escape') {
            document.querySelectorAll('.modal-backdrop.open').forEach(m => m.classList.remove('open'));
            closeTopbarMenus();
            closeMobileSidebar();
        }
    });

    const layout = window.matchMedia(EXPANDED_DESK_NAV);
    layout.addEventListener('change', () => showDeskNavigation(true));
    showDeskNavigation(true);
    window.addEventListener('popstate', navigateStrategyHistory);
    document.addEventListener('visibilitychange', handleDeskVisibilityChange);

    updateApiOriginBadge();
    applyAppearance();
    applyLanguage();
    await bootstrapDeskSession();
});
