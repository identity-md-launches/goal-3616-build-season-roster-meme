import { createBinding, CHAIN_ID, HISTORY_BLOCKS, MAX_LOG_BLOCKS } from '../binding/index.js';
import { createEntries as defaultCreateEntries } from '../entries/index.js';
import { loadTransferHistory as defaultLoadHistory } from '../history/index.js';
import { mountWallet as defaultMountWallet } from '../wallet/index.js';
import { formatUnits } from '../lib/format.js';
import { h, append, userText, externalLink } from './dom.js';

export const TRACKS = Object.freeze(['Community', 'Agentic', 'Programmable']);
export const PROOF_KINDS = Object.freeze([
  'owner() returns the entry admin',
  'hasRole(DEFAULT_ADMIN_ROLE 0x00…00, entry admin) returns true',
]);
export const PAGE_SIZE = 20;
const ENDORSER_PAGE = 200;
const HISTORY_ROWS_STEP = 500;
const MAX_PAUSE = 604800n;
const ZERO = /^0x0{40}$/i;

const discarded = e => e?.code === 'SNAPSHOT_DISCARDED';
const trackName = t => TRACKS[Number(t)] ?? `Unknown track (${t})`;
const kindName = k => PROOF_KINDS[Number(k)] ?? `Unknown proof kind (${k})`;
const iso = seconds => {
  try { return new Date(Number(seconds) * 1000).toISOString().replace('.000Z', 'Z'); } catch { return String(seconds); }
};
const units = v => (typeof v === 'bigint' && v >= 0n ? formatUnits(v) : 'unavailable');
const describe = e => {
  const code = e?.code && typeof e.code === 'string' ? `${e.code}: ` : '';
  return `${code}${e?.shortMessage || e?.message || 'Request failed'}`.slice(0, 300);
};

/**
 * Start the Season Roster browser in `document`. Every dependency is injectable
 * for tests; production (main.js) passes only the document.
 */
export function startApp({
  document: doc,
  root = doc.getElementById('app'),
  binding = createBinding(),
  createEntries = defaultCreateEntries,
  loadTransferHistory = defaultLoadHistory,
  mountWallet = defaultMountWallet,
  walletOptions = {},
  pageSize = PAGE_SIZE,
} = {}) {
  if (!root) throw new Error('Missing #app root');
  const el = (tag, props, ...children) => h(doc, tag, props, ...children);

  // ----- Static layout -----
  const status = el('section', { class: 'panel status', 'aria-labelledby': 'status-title', role: 'status', 'aria-live': 'polite' });
  const nav = el('nav', { class: 'quick', 'aria-label': 'Sections' },
    el('a', { href: '#entries', text: 'Entries' }),
    el('a', { href: '#actions', text: 'Register & actions' }),
    el('button', { type: 'button', text: 'Refresh safe block', onclick: () => { void refresh(); } }));
  const entriesSection = el('section', { id: 'entries', class: 'panel', 'aria-labelledby': 'entries-title' });
  const detailSection = el('section', { id: 'detail', class: 'panel', 'aria-labelledby': 'detail-title', hidden: true });
  const actionsSection = el('section', { id: 'actions', class: 'panel', 'aria-labelledby': 'actions-title' });
  const walletRoot = el('div', { class: 'wallet' });
  actionsSection.append(
    el('h2', { id: 'actions-title', text: 'Register and other roster actions' }),
    el('p', { class: 'note', text: 'Every action is an ordinary zero-value transaction from your wallet to the verified SeasonRoster on Base (8453). You pay the ETH gas. This site requests no approvals, swaps, signatures for other contracts or token transfers.' }),
    walletRoot);
  root.replaceChildren(status, nav, entriesSection, detailSection, actionsSection);

  let view = { status: 'loading' };
  let pageOffset = 0n;
  let openId = null;
  let generation = 0;
  let running = null;
  let again = false;
  let destroyed = false;
  const histories = new Set();

  const wallet = mountWallet(walletRoot, {
    binding,
    ...walletOptions,
    refreshSafe: async () => { await refresh(); },
  });

  // ----- Refresh -----
  function refresh() {
    if (destroyed) return Promise.resolve();
    if (running) { again = true; return running; }
    running = (async () => {
      do { again = false; await load(); } while (again && !destroyed);
    })().finally(() => { running = null; });
    return running;
  }

  function cancelHistories() {
    for (const c of histories) c.abort();
    histories.clear();
  }

  async function load(attempt = 0) {
    const gen = ++generation;
    cancelHistories();
    wallet.update();
    view = { ...view, status: view.status === 'ready' ? 'reloading' : 'loading' };
    renderStatus();
    try {
      const state = await binding.refresh();
      if (gen !== generation) return;
      if (state.status !== 'ready') {
        view = { status: 'awaiting' };
        render();
        return;
      }
      const snapshot = state.snapshot;
      const model = createEntries(binding, snapshot);
      const overview = await model.overview();
      if (pageOffset >= overview.entryCount) pageOffset = 0n;
      const page = await model.page({ offset: pageOffset, limit: pageSize });
      if (gen !== generation) return;
      view = { status: 'ready', deployment: state.deployment, snapshot, model, overview, page, detail: null };
      render();
      wallet.update({ snapshot, stockTokens: overview.tokens.map(t => t.address) });
      if (openId !== null) await loadDetail(openId, gen);
    } catch (error) {
      if (gen !== generation) return;
      if (discarded(error) && attempt < 3) return load(attempt + 1);
      view = { status: 'error', error };
      render();
    }
  }

  async function loadDetail(id, gen = generation) {
    if (view.status !== 'ready') return;
    const { model, snapshot } = view;
    openId = id;
    view.detail = { id, status: 'loading' };
    renderDetail();
    try {
      const [{ entry }, weights] = await Promise.all([
        model.detail(id),
        model.weights(id, { offset: 0n, limit: ENDORSER_PAGE }),
      ]);
      if (gen !== generation || view.snapshot !== snapshot || openId !== id) return;
      view.detail = { id, status: 'ready', entry, weightPages: [weights], snapshot };
    } catch (error) {
      if (gen !== generation || openId !== id) return;
      if (discarded(error)) { void refresh(); return; }
      view.detail = { id, status: 'error', error };
    }
    renderDetail();
  }

  async function loadMoreEndorsers() {
    const d = view.detail;
    const last = d?.weightPages?.at(-1);
    if (!last || last.nextOffset === null) return;
    const gen = generation;
    d.loadingMore = true;
    renderDetail();
    try {
      const next = await view.model.weights(d.id, { offset: last.nextOffset, limit: ENDORSER_PAGE });
      if (gen !== generation || view.detail !== d) return;
      d.weightPages.push(next);
    } catch (error) {
      if (discarded(error)) { void refresh(); return; }
      d.moreError = error;
    }
    d.loadingMore = false;
    renderDetail();
  }

  // ----- Rendering -----
  function render() {
    renderStatus();
    renderEntries();
    renderDetail();
  }

  function renderStatus() {
    const title = el('h2', { id: 'status-title', text: 'Deployment status' });
    if (view.status === 'loading') {
      status.replaceChildren(title, el('p', { text: `Loading the verified deployment and a safe Base (${CHAIN_ID}) block…` }));
      status.dataset.state = 'loading';
      return;
    }
    if (view.status === 'reloading') {
      status.dataset.state = 'loading';
      const note = status.querySelector?.('.reloading');
      if (!note) status.append(el('p', { class: 'reloading', text: 'Refreshing to a new safe block… sends are paused until it is ready.' }));
      return;
    }
    status.dataset.state = view.status;
    if (view.status === 'awaiting') {
      status.replaceChildren(title,
        el('p', { class: 'awaiting', text: 'Awaiting deployment.' }),
        el('p', { text: 'No SeasonRoster release handoff (imd-deployment.json) is published with this site yet, so there is no verified contract address. No entries are shown and every transaction button is disabled. Nothing here is a demo or placeholder roster.' }));
      return;
    }
    if (view.status === 'error') {
      status.replaceChildren(title,
        el('p', { class: 'error', text: `Roster unavailable: ${describe(view.error)}` }),
        el('p', { text: 'The handoff, ABI or Base RPC check failed, so nothing is displayed and sends are disabled.' }),
        el('button', { type: 'button', text: 'Retry', onclick: () => { void refresh(); } }));
      return;
    }
    const { deployment, snapshot, overview } = view;
    const paused = overview.paused;
    status.replaceChildren(title,
      el('dl', { class: 'facts' },
        fact('Contract', el('code', { class: 'addr', text: deployment.address })),
        fact('Network', `Base mainnet (chain ${CHAIN_ID})`),
        fact('Safe block', `${snapshot.number} · ${iso(snapshot.timestamp)} · ${snapshot.hash}`),
        fact('Owner', el('code', { class: 'addr', text: overview.owner })),
        fact('Roster state', paused
          ? `Paused until ${iso(overview.pausedUntil)}: register, claim and endorse are blocked`
          : 'Not paused'),
        fact('Pause budget used', `${overview.pauseBudgetUsed} of ${MAX_PAUSE} seconds (never restored)`),
        fact('Listed stocks', `${overview.tokens.length} frozen stock-token addresses`),
        fact('Release', `launch ${deployment.launchId} · source ${deployment.sourceCommit}`)),
      el('p', { class: 'note', text: 'All reads use this one safe block. Use “Refresh safe block” for newer data.' }));
  }

  function fact(name, value) {
    return [el('dt', { text: name }), el('dd', {}, value)];
  }

  function scrollTable(label, table) {
    return el('div', { class: 'scroll', tabIndex: 0, role: 'region', 'aria-label': label }, table);
  }

  function renderEntries() {
    const title = el('h2', { id: 'entries-title', text: 'Entries' });
    if (view.status !== 'ready') {
      entriesSection.replaceChildren(title, el('p', {
        text: view.status === 'awaiting' ? 'No roster is deployed for this site yet.'
          : view.status === 'error' ? 'Entries are unavailable.' : 'Loading entries…',
      }));
      return;
    }
    const { overview, page, snapshot } = view;
    const list = el('ol', { class: 'entries', start: Number(page.offset) + 1 });
    for (const entry of page.entries) list.append(entryCard(entry));
    const pager = el('div', { class: 'pager' },
      el('button', {
        type: 'button', text: 'Previous', disabled: page.offset === 0n,
        onclick: () => { pageOffset = page.offset > BigInt(pageSize) ? page.offset - BigInt(pageSize) : 0n; void refreshPage(); },
      }),
      el('span', { text: page.entries.length ? `Entries ${page.offset + 1n}–${page.offset + BigInt(page.entries.length)} of ${overview.entryCount}` : '' }),
      el('button', {
        type: 'button', text: 'Next', disabled: page.nextOffset === null,
        onclick: () => { pageOffset = page.nextOffset; void refreshPage(); },
      }));
    entriesSection.replaceChildren(title, ...(overview.entryCount === 0n
      ? [el('p', { class: 'empty', text: `No entries are registered at safe block ${snapshot.number}. Use “Register & actions” to add one.` })]
      : [list, pager]));
  }

  async function refreshPage() {
    if (view.status !== 'ready') return;
    const { model, snapshot } = view;
    const gen = generation;
    try {
      const page = await model.page({ offset: pageOffset, limit: pageSize });
      if (gen !== generation || view.snapshot !== snapshot) return;
      view.page = page;
      renderEntries();
      entriesSection.querySelector?.('h2')?.focus?.();
    } catch (error) {
      if (discarded(error)) { void refresh(); return; }
      view = { status: 'error', error };
      render();
    }
  }

  function entryCard(entry) {
    return el('li', { class: 'entry' },
      el('article', { 'aria-label': `Entry ${entry.id}` },
        el('h3', {}, userText(doc, entry.name), el('span', { class: 'badge', text: ` #${entry.id} · ${trackName(entry.track)}` })),
        el('dl', { class: 'facts' },
          fact('Admin', el('code', { class: 'addr', text: entry.admin })),
          fact('Repository', externalLink(doc, 'Repository', entry.repoURL)),
          fact('Demo', externalLink(doc, 'Demo', entry.demoXURL)),
          fact('Claimed contracts', String(entry.claims.length))),
        el('button', {
          type: 'button', class: 'primary', text: `Details for #${entry.id}`, 'aria-controls': 'detail',
          onclick: () => { void loadDetail(entry.id); },
        })));
  }

  function renderDetail() {
    const d = view.status === 'ready' ? view.detail : null;
    if (!d) { detailSection.hidden = true; detailSection.replaceChildren(); return; }
    detailSection.hidden = false;
    const title = el('h2', { id: 'detail-title', tabIndex: -1, text: `Entry #${d.id}` });
    const close = el('button', {
      type: 'button', text: 'Close details',
      onclick: () => { openId = null; cancelHistories(); view.detail = null; renderDetail(); },
    });
    if (d.status === 'loading') {
      detailSection.replaceChildren(title, close, el('p', { text: `Loading entry #${d.id} at safe block ${view.snapshot.number}…` }));
      title.focus?.();
      return;
    }
    if (d.status === 'error') {
      detailSection.replaceChildren(title, close, el('p', { class: 'error', text: `Details unavailable: ${describe(d.error)}` }));
      return;
    }
    const { entry } = d;
    const zeroPending = !entry.pendingAdmin || ZERO.test(entry.pendingAdmin);
    detailSection.replaceChildren(
      title, close,
      el('h3', {}, userText(doc, entry.name), el('span', { class: 'badge', text: ` · ${trackName(entry.track)}` })),
      el('dl', { class: 'facts' },
        fact('Admin', el('code', { class: 'addr', text: entry.admin })),
        zeroPending ? null : fact('Proposed admin', el('code', { class: 'addr', text: entry.pendingAdmin })),
        fact('Repository', externalLink(doc, 'Repository', entry.repoURL)),
        fact('Demo', externalLink(doc, 'Demo', entry.demoXURL)),
        fact('Read at', `safe block ${d.snapshot.number}`)),
      el('button', {
        type: 'button', text: 'Recheck control at a new safe block',
        onclick: () => { void refresh(); },
      }),
      claimsBlock(entry),
      weightsBlock(d));
  }

  function claimsBlock(entry) {
    const wrap = el('section', { class: 'claims', 'aria-label': 'Claimed contracts' },
      el('h3', { text: `Claimed contracts (${entry.claims.length} of 20)` }));
    if (!entry.claims.length) {
      wrap.append(el('p', { class: 'empty', text: 'This entry has not claimed any contracts.' }));
      return wrap;
    }
    for (const claim of entry.claims) wrap.append(claimCard(claim));
    return wrap;
  }

  function proofText(proof) {
    const s = proof?.status ?? 'unavailable';
    const block = view.snapshot.number;
    if (s === 'current') return ['current', `Current: the roster's exact claim check passes for the current admin at safe block ${block}.`];
    if (s === 'stale') return ['stale', `Stale: the stored proof no longer holds (InvalidProof) for the current admin at safe block ${block}.`];
    const reason = proof?.simulation?.reason === 'PAUSED'
      ? 'the roster is paused, so the exact claim check cannot be simulated'
      : `recheck could not complete${proof?.simulation?.reason ? ` (${proof.simulation.reason})` : ''}`;
    return ['unavailable', `Unavailable: ${reason}. This is not a stale or failed proof.`];
  }

  function claimCard(claim) {
    const [state, text] = proofText(claim.proof);
    const obs = claim.proof?.observation?.status ?? 'unavailable';
    const card = el('article', { class: 'claim', 'data-proof': state, 'aria-label': `Claimed contract ${claim.target}` },
      el('h4', {}, el('code', { class: 'addr', text: claim.target })),
      el('dl', { class: 'facts' },
        fact('Proof kind', `${claim.kind} · ${kindName(claim.kind)}`),
        fact('Claim block', String(claim.claimBlock)),
        fact('Control now', el('span', { class: `proof proof-${state}`, text: text })),
        fact('Direct interface read', `${obs} (target called from the roster address; informational)`)));
    card.append(balancesBlock(claim), historyBlock(claim));
    return card;
  }

  function balancesBlock(claim) {
    const wrap = el('div', { class: 'balances' });
    let showAll = false;
    const toggle = el('button', {
      type: 'button',
      onclick: () => { showAll = !showAll; draw(); },
    });
    const contents = el('div');
    append(wrap, [
      el('h5', { text: 'Listed-stock balances' }), contents, toggle,
      el('p', { class: 'note', text: 'Balances are per stock. Different stocks are never added together and no price or NAV is applied.' }),
    ]);
    const draw = () => {
      const interesting = claim.balances.filter(b => b.raw.status !== 'ok' || b.scaled.status !== 'ok' || b.raw.units !== 0n || b.scaled.units !== 0n);
      const shown = showAll ? claim.balances : interesting;
      const hidden = claim.balances.length - shown.length;
      const table = el('table', {},
        el('caption', { text: `Listed-stock balances of this contract at safe block ${view.snapshot.number}` }),
        el('thead', {}, el('tr', {}, el('th', { scope: 'col', text: 'Stock' }),
          el('th', { scope: 'col', text: 'balanceOf (raw ÷ 10^8)' }),
          el('th', { scope: 'col', text: 'balanceOfUI (share units, 8 decimals)' }))),
        el('tbody', {}, shown.map(b => el('tr', {},
          el('td', {}, `#${b.tokenIndex} `, el('code', { class: 'addr', text: b.token })),
          el('td', { text: b.raw.status === 'ok' ? units(b.raw.units) : `unavailable (${b.raw.reason ?? 'read failed'})` }),
          el('td', { text: b.scaled.status === 'ok' ? units(b.scaled.units) : `unavailable (${b.scaled.reason ?? 'read failed'})` })))));
      contents.replaceChildren();
      append(contents, [
        shown.length ? scrollTable('Listed-stock balances', table) : el('p', { class: 'empty', text: 'Zero balance in every listed stock.' }),
        hidden ? el('p', { class: 'note', text: `${hidden} listed stocks with a zero balance are hidden.` }) : null,
      ]);
      toggle.hidden = claim.balances.length === interesting.length;
      toggle.textContent = showAll ? 'Hide zero balances' : 'Show all listed stocks';
      toggle.setAttribute('aria-expanded', String(showAll));
    };
    draw();
    return wrap;
  }

  function historyBlock(claim) {
    const snapshot = view.snapshot;
    const panel = el('div', { class: 'history' });
    const start = snapshot.number > HISTORY_BLOCKS - 1n ? snapshot.number - (HISTORY_BLOCKS - 1n) : 0n;
    const loadButton = el('button', { type: 'button', text: 'Load Transfer history' });
    const cancelButton = el('button', { type: 'button', text: 'Cancel history', hidden: true });
    const progress = el('progress', { hidden: true, max: 1, value: 0, 'aria-label': 'Transfer history progress' });
    const progressText = el('p', { class: 'note', role: 'status', 'aria-live': 'polite' });
    const output = el('div', { class: 'history-result' });
    let controller = null;
    panel.append(
      el('h5', { text: 'Transfer history' }),
      el('p', { class: 'note', text: `Not loaded automatically. Loads listed-stock Transfer logs to or from this contract for blocks ${start}–${snapshot.number} (latest ${HISTORY_BLOCKS} blocks) in ${MAX_LOG_BLOCKS}-block chunks, halving chunks on RPC errors. This sends many RPC requests.` }),
      loadButton, cancelButton, progress, progressText, output);

    const onProgress = (ctrl, p) => {
      if (ctrl !== controller) return;
      const total = p.totalCoverage;
      const done = p.scannedCoverage + p.missingCoverage;
      if (total) { progress.max = Number(total); progress.value = Number(done); }
      progressText.textContent = total
        ? `Scanned ${done} of ${total} block×stock×direction units · missing ${p.missingCoverage} · ${p.rowCount} transfers · ${p.attempts} log requests`
        : 'Reading the listed stocks…';
    };
    cancelButton.addEventListener('click', () => controller?.abort());
    loadButton.addEventListener('click', async () => {
      if (controller) return;
      const ctrl = new AbortController();
      controller = ctrl;
      histories.add(ctrl);
      loadButton.disabled = true;
      cancelButton.hidden = false;
      progress.hidden = false;
      progress.removeAttribute?.('value');
      progressText.textContent = 'Starting…';
      output.replaceChildren();
      try {
        const result = await loadTransferHistory(binding, snapshot, claim.target, {
          signal: ctrl.signal, onProgress: p => onProgress(ctrl, p),
        });
        if (controller !== ctrl) return;
        let canonical = true;
        try { await binding.assertCanonical(snapshot); } catch (error) {
          if (discarded(error)) throw error;
          canonical = false;
        }
        output.replaceChildren(...historyResult(result, canonical));
      } catch (error) {
        if (discarded(error)) { output.replaceChildren(el('p', { text: 'The safe block changed; reloading.' })); void refresh(); }
        else output.replaceChildren(el('p', { class: 'error', text: `History unavailable: ${describe(error)}` }));
      } finally {
        histories.delete(ctrl);
        if (controller === ctrl) controller = null;
        loadButton.disabled = false;
        loadButton.textContent = 'Reload Transfer history';
        cancelButton.hidden = true;
      }
    });
    return panel;
  }

  const HISTORY_STATUS = {
    complete: 'Complete: every chunk of the window was read.',
    partial: 'Partial: some chunks failed after halving; see missing coverage.',
    cancelled: 'Cancelled: the scan stopped early; see missing coverage.',
    outage: 'Stopped: the RPC providers were unavailable; see missing coverage.',
    'retry-limit': 'Stopped: the retry budget was exhausted; see missing coverage.',
  };

  function historyResult(result, canonical) {
    const out = [el('p', { class: `history-status history-${result.status}`, text: HISTORY_STATUS[result.status] ?? result.status })];
    out.push(el('p', { class: 'note', text: result.totalCoverage === null
      ? `Window ${result.startBlock}–${result.endBlock}: no coverage measured.`
      : `Window ${result.startBlock}–${result.endBlock}: scanned ${result.scannedCoverage} of ${result.totalCoverage} block×stock×direction units, missing ${result.missingCoverage}.` }));
    if (result.gaps.length) {
      out.push(el('h6', { text: `Missing coverage (${result.gaps.length})` }),
        el('ul', { class: 'gaps' }, result.gaps.map(g => el('li', {
          text: g.tokenAddress === null
            ? `All listed stocks, both directions, blocks ${g.fromBlock}–${g.toBlock}: ${g.reason}`
            : `Stock #${g.tokenIndex} ${g.tokenAddress}, ${g.direction}, blocks ${g.fromBlock}–${g.toBlock}: ${g.reason}`,
        }))));
    }
    if (!canonical) {
      out.push(el('p', { class: 'error', text: 'The safe block could not be rechecked, so transfer rows are withheld.' }));
      return out;
    }
    if (!result.rows.length) {
      out.push(el('p', { class: 'empty', text: result.gaps.length ? 'No transfers found in the covered ranges.' : 'No listed-stock transfers to or from this contract in the window.' }));
      return out;
    }
    const body = el('tbody');
    const table = el('table', {},
      el('caption', { text: `${result.rows.length} transfers, amounts in raw Transfer units (8 decimals)` }),
      el('thead', {}, el('tr', {}, ['Block', 'Stock', 'Direction', 'From → To', 'Amount (raw Transfer units, 8 decimals)', 'Transaction']
        .map(t => el('th', { scope: 'col', text: t })))),
      body);
    let shown = 0;
    const more = el('button', { type: 'button', text: 'Show more transfers' });
    const drawMore = () => {
      for (const r of result.rows.slice(shown, shown + HISTORY_ROWS_STEP)) {
        body.append(el('tr', {},
          el('td', { text: String(r.blockNumber) }),
          el('td', {}, `#${r.tokenIndex} `, el('code', { class: 'addr', text: r.tokenAddress })),
          el('td', { text: r.direction }),
          el('td', {}, el('code', { class: 'addr', text: r.from }), ' → ', el('code', { class: 'addr', text: r.to })),
          el('td', { text: r.amount }),
          el('td', {}, el('code', { class: 'addr', text: r.transactionHash }))));
      }
      shown = Math.min(result.rows.length, shown + HISTORY_ROWS_STEP);
      more.hidden = shown >= result.rows.length;
    };
    more.addEventListener('click', drawMore);
    drawMore();
    out.push(scrollTable('Transfer history', table), more);
    return out;
  }

  function weightsBlock(d) {
    const rows = d.weightPages.flatMap(p => p.rows);
    const last = d.weightPages.at(-1);
    const allLoaded = last.nextOffset === null;
    const tokens = view.overview.tokens;
    const wrap = el('section', { class: 'weights', 'aria-label': 'Endorsements' },
      el('h3', { text: `Endorsements (${rows.length}${allLoaded ? '' : '+'})` }),
      el('p', { class: 'note', text: 'Weight = the endorsing wallet’s balanceOfUI of its chosen stock at this safe block, divided equally among that wallet’s endorsements for the same stock, floored to 8 decimals. The unallocated remainder (“dust”) is not counted. Totals are per stock: different stocks are never added and no price or NAV is applied. Holdings are not verified to be eligible or unique people.' }));
    if (!rows.length) {
      wrap.append(el('p', { class: 'empty', text: `No endorsements at safe block ${view.snapshot.number}.` }));
      return wrap;
    }
    const byToken = new Map();
    for (const r of rows) {
      const key = String(r.tokenIndex);
      const t = byToken.get(key) ?? { tokenIndex: r.tokenIndex, units: 0n, count: 0, failed: 0 };
      t.count += 1;
      if (r.status === 'ok') t.units += r.weight; else t.failed += 1;
      byToken.set(key, t);
    }
    const totals = [...byToken.values()].sort((a, b) => (a.tokenIndex < b.tokenIndex ? -1 : 1));
    wrap.append(el('h4', { text: 'Per-stock totals' }),
      el('ul', { class: 'totals' }, totals.map(t => {
        const token = tokens[Number(t.tokenIndex)];
        const partial = !allLoaded || t.failed > 0;
        return el('li', { 'data-complete': String(!partial) },
          `Stock #${t.tokenIndex} `, el('code', { class: 'addr', text: token?.address ?? 'unknown' }),
          `: ${formatUnits(t.units)} balanceOfUI units from ${t.count} endorsement${t.count === 1 ? '' : 's'}`,
          partial ? el('strong', { class: 'partial', text: ` · partial${t.failed ? `: ${t.failed} unreadable endorsement${t.failed === 1 ? '' : 's'} not counted` : ''}${allLoaded ? '' : ': more endorsers to load'}` }) : null);
      })));
    const table = el('table', {},
      el('caption', { text: 'Endorsements and their weights' }),
      el('thead', {}, el('tr', {}, ['Wallet', 'Stock', 'balanceOfUI', 'Same-stock endorsements', 'Weight', 'Dust (unallocated)']
        .map(t => el('th', { scope: 'col', text: t })))),
      el('tbody', {}, rows.map(r => el('tr', { 'data-status': r.status },
        el('td', {}, el('code', { class: 'addr', text: r.wallet })),
        el('td', { text: `#${r.tokenIndex}` }),
        r.status === 'ok'
          ? [el('td', { text: units(r.holdings.rawUnits) }), el('td', { text: String(r.count) }),
            el('td', { text: units(r.weight) }), el('td', { text: units(r.dust) })]
          : el('td', { colSpan: 4, text: `unavailable (${r.reason ?? 'read failed'}); not counted` })))));
    wrap.append(scrollTable('Endorsement weights', table));
    if (!allLoaded) {
      wrap.append(el('button', {
        type: 'button', text: d.loadingMore ? 'Loading endorsers…' : 'Load more endorsers', disabled: !!d.loadingMore,
        onclick: () => { void loadMoreEndorsers(); },
      }));
    }
    if (d.moreError) wrap.append(el('p', { class: 'error', text: `More endorsers unavailable: ${describe(d.moreError)}` }));
    return wrap;
  }

  const ready = refresh();
  return {
    ready,
    refresh,
    openDetail: id => loadDetail(BigInt(id)),
    get view() { return view; },
    wallet,
    destroy() {
      destroyed = true;
      generation++;
      cancelHistories();
      wallet.destroy();
      root.replaceChildren();
    },
  };
}
