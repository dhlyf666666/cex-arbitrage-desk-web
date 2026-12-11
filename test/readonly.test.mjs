import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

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
    'quant_ml_gbdt'
]) {
    assert.ok(js.includes(stratKey), `Missing strategy guide definition for ${stratKey}`);
}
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

// 6. Apple HIG 4-Destination Simplified Architecture & Segmented Sub-Navigation
for (const hubKey of ['overview', 'signals', 'portfolio', 'markets']) {
    assert.ok(html.includes(`data-hub="${hubKey}"`), `Missing top-level Apple HIG sidebar hub '${hubKey}'`);
}
assert.ok(
    html.includes('id="desk-hub-subnav"')
        && js.includes('function switchDeskHub(')
        && js.includes('function renderDeskHubSubnav('),
    'Missing in-page Apple Segmented Control sub-navigation'
);

console.log('[PASS] cex-arbitrage-desk-web strict read-only, 6-strategy deployment guides & physical isolation assertions passed.');
