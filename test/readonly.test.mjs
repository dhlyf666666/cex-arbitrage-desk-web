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
runInNewContext(js, monitor);
monitor.renderDeskLiveMonitor({
    live_strategies: [
        { instance_id: 'first', name: '策略一', enabled: true },
        { instance_id: 'second', name: '策略二', enabled: false, loss_guard_tripped: true }
    ]
});
assert.equal(counter.textContent, '1 / 2 运行中');
assert.equal(cards.innerHTML.match(/openStrategyPage\(/g).length, 2);
assert.match(cards.innerHTML, /<details data-strategy="second">/);
assert.doesNotMatch(cards.innerHTML, /data-perm|toggleInstanceEnabled|closeInstancePositions|sellInstanceSpot/);

console.log('[PASS] cex-arbitrage-desk-web strict read-only, 6-strategy deployment guides & physical isolation assertions passed.');
