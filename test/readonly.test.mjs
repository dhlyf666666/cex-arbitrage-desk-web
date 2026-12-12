import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const js = fs.readFileSync(path.join(ROOT, 'desk.js'), 'utf8');

// 1. Must contain Observation Desk login screen & 10 read-only views
assert.ok(html.includes('id="auth-login-screen"'), 'Missing Observation Desk login gate');
assert.ok(html.includes('id="view-desk-overview"'), 'Missing desk-overview view');
assert.ok(html.includes('id="view-desk-fleet"'), 'Missing desk-fleet view');
assert.ok(js.includes('/api/desk/auth/login'), 'Must authenticate against standalone arb-desk-api');

// 2. Must contain complete bilingual 10-strategy production deployment specs & 9-algorithm opportunity leaderboard
for (const stratKey of [
    'spatial_taker_taker',
    'spatial_maker_taker',
    'perp_spatial_taker',
    'perp_basis_mean_reversion',
    'derivatives_funding_lifecycle',
    'cross_perp_funding_arb',
    'auto_graph_triangular',
    'stablecoin_bridge_fx',
    'vip_volume_rebalance_assist',
    'dislocation_wick_sniper',
    'quant_xs_momentum',
    'quant_obi_reversal',
    'quant_vol_breakout',
    'quant_ml_gbdt',
    'quant_hl_cascade'
]) {
    assert.ok(js.includes(stratKey), `Missing strategy guide definition for ${stratKey}`);
}
assert.ok(
    html.includes('id="desk-hlp-vault-panel"')
        && js.includes('function renderDeskHlpVaultSummary(')
        && js.includes('14 大算法'),
    'Missing read-only HLP Official Vault telemetry panel or 14-algorithm leaderboard copy in desk-web'
);
assert.ok(
    html.includes('id="algo-leaderboard-tbody"') && js.includes('function renderAlgorithmLeaderboard('),
    'Missing per-algorithm opportunity leaderboard in desk-web'
);
assert.ok(js.includes('STRATEGY_DEPLOY_SPECS') && js.includes('STRATEGY_DEPLOY_SPECS_EN'), 'Missing bilingual production deployment specs');
assert.ok(js.includes('guide-specs-panel'), 'Missing strategy deployment specs panel renderer');

// 3. Must contain ZERO admin views, ZERO admin modals, ZERO mutation handlers, ZERO fake role dropdowns
const forbidden = [
    'view-adm-',
    'modal-rule',
    'modal-account',
    'modal-instance',
    'modal-user',
    'rbac-role-select',
    'X-Simulated-Role',
    'portal-switcher',
    'switchPortal',
    'injectScenario',
    'closePosition',
    'sweepDust',
    'ackAllAlerts',
    'togglePause',
    'tripCircuitBreaker',
    '/api/admin'
];
for (const item of forbidden) {
    assert.ok(!html.includes(item), `Forbidden admin/mutation artifact '${item}' found in desk-web index.html`);
    assert.ok(!js.includes(item), `Forbidden admin/mutation artifact '${item}' found in desk.js`);
}

// 4. Must include Vercel / Cloudflare Pages static build configuration (`vercel.json` + `scripts/build-static.mjs`)
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const vercelCfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'vercel.json'), 'utf8'));
assert.equal(pkg.scripts?.build, 'node scripts/build-static.mjs', 'Missing npm run build script in package.json');
assert.equal(vercelCfg.outputDirectory, 'dist', 'vercel.json outputDirectory must point to dist');
assert.ok(fs.existsSync(path.join(ROOT, 'scripts', 'build-static.mjs')), 'Missing scripts/build-static.mjs');

// 5. Security audit regressions: block ?desk_api= URL hijack, enforce escapeHtml & ephemeral ws-ticket
assert.ok(!js.includes("_searchParams.get('desk_api')"), 'Must NOT auto-overwrite deskApiOrigin from ?desk_api= query parameter');
assert.ok(js.includes('function escapeHtml(') && js.includes('/api/desk/auth/ws-ticket'), 'Missing escapeHtml helper or one-time ws-ticket handshake');

// 6. Apple HIG 2-Level Accordion Sidebar & Single-Purpose Split Pages (Zero Horizontal Sub-Tab Bars)
for (const groupKey of ['dgrp-overview', 'dgrp-portfolio', 'dgrp-markets', 'dgrp-system']) {
    assert.ok(html.includes(`id="${groupKey}"`), `Missing 2-level accordion sidebar group '${groupKey}'`);
}
for (const splitViewId of [
    'view-desk-overview',
    'view-desk-live-monitor',
    'view-desk-exchange-ledger',
    'view-desk-opportunities',
    'view-desk-leaderboard',
    'view-desk-quant',
    'view-desk-decay',
    'view-desk-funding',
    'view-desk-fleet'
]) {
    assert.ok(html.includes(`id="${splitViewId}"`), `Missing dedicated single-purpose view '${splitViewId}'`);
}
assert.ok(
    html.includes('id="desk-live-cards-grid"')
        && html.includes('<section id="strategy-detail"')
        && html.includes('id="strategy-back"')
        && !html.includes('id="modal-desk-live-detail"')
        && html.includes('id="desk-exl-positions-tbody"')
        && html.includes('id="desk-exl-orders-tbody"')
        && html.includes('id="desk-exl-trades-tbody"')
        && js.includes('function renderDeskLiveMonitor(')
        && js.includes('function renderDeskExchangeLedger(')
        && js.includes('function sendWsViewSubscription(')
        && js.includes("op: 'subscribe'")
        && js.includes('incoming._partial'),
    'Missing Observation Desk Live Strategy Monitor, Exchange Ledger view, or view-scoped WebSocket subscription'
);
assert.ok(
    !html.includes('id="desk-hub-subnav"')
        && html.includes('id="seg-opp-cat"')
        && html.includes('id="seg-opp-filter"')
        && html.includes('id="seg-book-filter"')
        && html.includes('id="seg-exec-filter"')
        && html.includes('id="seg-attr-dim"')
        && html.includes('id="modal-guide-cat-tabs"')
        && html.includes('id="modal-seg-strategy-guide"')
        && js.includes('function toggleSidebarGroup(')
        && js.includes('OPP_FILTER_GROUPS')
        && js.includes('DESK_MENU_GROUPS'),
    'Must use 2-level accordion sidebar for page navigation and 1-click segmented tabs for quick filters'
);

// 同时显示两套策略，验证每套均可查看详情，页面只提供只读操作。
const cards = { querySelectorAll: () => [] };
const counter = {};
const elements = { 'desk-live-cards-grid': cards, 'desk-lm-count': counter };
const monitor = {
    URLSearchParams,
    window: { location: new URL('http://localhost/'), addEventListener() {} },
    localStorage: { getItem: () => null },
    document: {
        activeElement: { closest: () => null, getAttribute: () => null },
        getElementById: id => elements[id]
    }
};
const recordsJs = fs.readFileSync(path.join(ROOT, 'strategy-records.js'), 'utf8');
runInNewContext(recordsJs, monitor);
runInNewContext(js, monitor);

// 每个业务页面只对应一个导航入口，搜索结果能定位到同页的实际数据标签。
const navigation = runInNewContext('menuPages', monitor);
const viewIds = Array.from(html.matchAll(/<section id="view-([^"]+)"/g), match => match[1]);
assert.equal(navigation.size, viewIds.length);
for (const view of viewIds) {
    const page = navigation.get(view);
    assert.ok(page, view);
    assert.equal(html.split(`data-view="${view}"`).length, 2, view);
    const group = html.split(`id="${page.groupId}-pages"`)[1].split('</div>')[0];
    assert.ok(group.includes(`data-view="${view}"`), view);
    for (const tab of Object.keys(page.tabs || {})) {
        if (view.endsWith('-strategy-records')) continue;
        const selector = view.endsWith('-exchange-ledger') ? `data-sec="${tab}"` : `id="${view}-tab-${tab}"`;
        assert.ok(html.includes(selector), selector);
    }
}

// 搜索回车打开首个匹配结果，页名与某个标签同时命中时直达该标签。
const shortcuts = [
    ['回滚', 'desk-strategy-records', 'executions'],
    ['交易所订单', 'desk-exchange-ledger', 'orders'],
    ['  Rollback  ', 'desk-strategy-records', 'executions'],
    ['拒单', 'desk-shields', 'rejects'],
    ['告警', 'desk-shields', 'alerts'],
    ['脱锚', 'desk-shields', 'status'],
    ['衰减', 'desk-decay', '']
];
for (const [term, view, tab] of shortcuts) {
    const [first] = monitor.findMenuMatches(term);
    assert.equal(first.view, view, term);
    assert.equal(first.tab, tab, term);
}
assert.equal(monitor.findMenuMatches('   ').length, 0);
assert.equal(monitor.findMenuMatches('未收录的菜单名称').length, 0);

// 合并只影响当前告警列表，保留每一条不同的风险和最新发生时间。
const warning = {
    category: 'network', severity: 'warning', title: 'RTT 411ms', message: '节点 <sg>',
    timestamp_ms: 5000, acknowledged: false
};
const alerts = [
    warning,
    { ...warning, timestamp_ms: 4000, title: 'RTT 352ms' },
    { ...warning, timestamp_ms: 3000 },
    { ...warning, category: 'feed' },
    { ...warning, severity: 'critical' },
    { ...warning, message: '节点 <tyo>' },
    { ...warning, acknowledged: true }
];
const grouped = monitor.groupDeskAlerts(alerts);
assert.equal(grouped.length, 6);
assert.equal(grouped[0].count, 2);
assert.equal(grouped[0].alert.timestamp_ms, 5000);
assert.equal(grouped[1].alert.title, 'RTT 352ms');
elements['alert-window'] = {};
elements['alert-list'] = {};
elements['group-alerts'] = { checked: true };
monitor.renderDeskAlerts(alerts);
assert.match(elements['alert-list'].innerHTML, /2 次/);
assert.match(elements['alert-list'].innerHTML, /节点 &lt;sg&gt;/);
assert.match(elements['alert-list'].innerHTML, /data-level="critical"/);
assert.equal(elements['alert-window'].textContent, '最近 7 条 · 6 组');
elements['group-alerts'].checked = false;
monitor.renderDeskAlerts(alerts);
assert.equal(elements['alert-list'].innerHTML.match(/<li /g).length, 7);
assert.doesNotMatch(elements['alert-list'].innerHTML, /alert-count/);
monitor.renderDeskAlerts([]);
assert.equal(elements['group-alerts'].disabled, true);
assert.match(elements['alert-list'].innerHTML, /暂无告警通知/);

// 快照未齐时避免误报健康或脱锚，已隔离的交易所按实际名单展示。
elements['shields-grid'] = {};
monitor.renderRiskStatus({});
assert.match(elements['shields-grid'].innerHTML, /待同步/);
assert.doesNotMatch(elements['shields-grid'].innerHTML, /NaN|undefined|正常|脱锚告警|暂无隔离/);
monitor.renderRiskStatus({ stablecoin_peg_healthy: false, isolated_venues: ['okx'] });
assert.match(elements['shields-grid'].innerHTML, /脱锚告警/);
assert.match(elements['shields-grid'].innerHTML, /OKX/);

monitor.renderDeskLiveMonitor({
    live_strategies: [
        { instance_id: 'first', name: '策略一', enabled: true },
        { instance_id: 'second', name: '策略二', enabled: false, loss_guard_tripped: true }
    ]
});
assert.equal(counter.textContent, '1 / 2 运行中');
assert.equal(cards.innerHTML.match(/openStrategyPage\(/g).length, 2);
assert.match(cards.innerHTML, /class="live-strat-card" data-strategy="second"/);
assert.doesNotMatch(cards.innerHTML, /<details|<summary/);
assert.doesNotMatch(cards.innerHTML, /data-perm|toggleInstanceEnabled|closeInstancePositions|sellInstanceSpot/);

assert.ok(html.includes('id="view-desk-strategy-records"'));
assert.ok(html.includes('aria-controls="live-positions"') && html.includes('aria-controls="live-executions"'));
assert.ok(js.includes('/api/desk/strategy-records'));
for (const item of forbidden) assert.ok(!recordsJs.includes(item));

// 同一笔共享回报只展示一次；订单号在同一交易所、市场和币对下精确关联。
const leg = { exchange: 'binance', instrument: 'spot', symbol: 'BTC/USDT', exchange_order_id: '7' };
const rollback = { exchange: 'okx', instrument: 'perp', symbol: 'ETH/USDT', is_rollback: true };
const report = { execution_id: 'fill', timestamp_ms: 7, legs: [leg, rollback], status: 'rolled_back' };
const candidates = [{ detected_at_ms: 42, legs: [leg], net_edge_bps: '6.0' }];
const shared = { ...leg, order_id: '7', strategy_ids: ['a', 'b', 'c'] };
const groups = monitor.groupStrategyRecords({
    strategies: [
        { instance_id: 'a', recent_executions: [report], min_net_spread_bps: '5.0', recent_candidates: candidates },
        { instance_id: 'b', recent_executions: [report], min_net_spread_bps: '9.0', recent_candidates: candidates }
    ],
    orders: [shared, { ...shared, instrument: 'perp' }],
    trades: [shared],
    positions: [{ ...leg, strategy_ids: [] }],
    hedges: [{ ...shared, short_exchange: 'okx', status: 'open' }, { ...shared, status: 'closed' }],
    history: [],
    balances: []
});
assert.equal(groups.executions.length, 1);
assert.equal(groups.trades.length, 1);
assert.equal(groups.history.length, 1);
assert.equal(groups.positions.length, 2);
assert.deepEqual([...groups.trades[0].strategy_ids], ['a', 'b']);
assert.deepEqual([...groups.orders[1].strategy_ids], ['a', 'b', 'c']);
assert.equal(groups.candidates[0].status, 'qualified');
assert.equal(groups.candidates[1].status, 'below');
const query = monitor.normalizeRecordPair('eth-usdt');
const filters = { tab: 'executions', venue: 'okx', strategy: 'b', query, status: 'rolled_back' };
assert.ok(monitor.matchesRecord(groups.executions[0], filters));
assert.ok(!monitor.matchesRecord(groups.executions[0], { ...filters, venue: 'binance' }));
assert.ok(!monitor.matchesRecord(groups.executions[0], { ...filters, strategy: 'c' }));
assert.ok(!monitor.matchesRecord(groups.executions[0], { ...filters, status: 'filled' }));
assert.ok(monitor.matchesRecord(groups.positions[1], { venue: 'okx', query: 'BTCUSDT' }));
assert.ok(!monitor.matchesRecord(groups.positions[0], { strategy: 'a' }));
assert.match(monitor.recordStrategyNames(shared, new Map([['a', '<test>']])), /&lt;test&gt;/);

console.log('[PASS] cex-arbitrage-desk-web strict read-only, 6-strategy deployment guides & physical isolation assertions passed.');
