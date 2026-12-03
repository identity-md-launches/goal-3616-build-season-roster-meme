import { CHAIN_ID, RPC_URLS, createHTTPTransport } from '../binding/index.js';
import { actions, address, prepareAction } from './actions.js';

const BASE = '0x' + CHAIN_ID.toString(16);
const BASE_CHAIN = {
  chainId: BASE, chainName: 'Base',
  nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
  rpcUrls: [RPC_URLS[1]],
};
const hashPattern = /^0x[0-9a-f]{64}$/i;
const quantityPattern = /^0x(?:0|[1-9a-f][0-9a-f]*)$/i;

function describe(error) {
  if (Number(error?.code) === 4001) return 'Request rejected in the wallet.';
  if ([4900, 4901].includes(Number(error?.code))) return 'Wallet disconnected from the requested network.';
  return error?.shortMessage || error?.message || 'The wallet request failed.';
}

function onBase(chain) {
  return typeof chain === 'string' && quantityPattern.test(chain) && BigInt(chain) === BigInt(CHAIN_ID);
}

function publicReceipt() {
  const request = createHTTPTransport();
  return async hash => {
    for (const url of RPC_URLS) {
      try {
        if (!onBase(await request(url, 'eth_chainId', []))) continue;
        const receipt = await request(url, 'eth_getTransactionReceipt', [hash]);
        if (receipt === null) return null;
        if (receipt?.transactionHash?.toLowerCase() === hash) return receipt;
      } catch {
        // Try the next allowed Base RPC.
      }
    }
    throw new Error('Base receipt lookup is temporarily unavailable.');
  };
}

export function createWalletSession({
  binding, refreshSafe, onChange = () => {}, getReceipt = publicReceipt(), pollInterval = 4000,
}) {
  if (typeof refreshSafe !== 'function') throw new TypeError('A safe-read callback is required.');
  let provider = null;
  let listeners = [];
  let account = null;
  let chain = null;
  let identity = 0;
  let destroyed = false;
  let connecting = false;
  let busy = false;
  let snapshot = null;
  let transaction = null;
  let review = null;
  let timer;
  let checking = false;
  let message = '';
  let phase = 'idle';

  const destination = () => snapshot && binding.snapshot === snapshot ? address(binding.address) : null;
  const getState = () => Object.freeze({
    account, chain, onBase: onBase(chain), connecting, busy, checking,
    destination: destination(), phase, message, hash: transaction?.hash ?? null,
    review: review?.summary ?? null,
  });
  const publish = () => { if (!destroyed) onChange(getState()); };
  const report = (next, text) => {
    phase = next;
    message = text;
    publish();
  };

  function setSnapshot(next) {
    if (next !== snapshot) cancelReview('The safe view changed. Review the action again.');
    snapshot = next ?? null;
    publish();
  }

  function detach() {
    for (const [event, listener] of listeners) provider?.removeListener?.(event, listener);
    listeners = [];
  }

  function chooseProvider(next) {
    if (destroyed || connecting || provider === next) return;
    detach();
    provider = next;
    account = null;
    chain = null;
    identity++;
    cancelReview();
    if (next?.on) {
      const listen = (event, apply) => {
        const listener = value => {
          if (destroyed || provider !== next) return;
          apply(value);
          identity++;
          cancelReview('Wallet account or network changed. Review the action again.');
          publish();
        };
        listeners.push([event, listener]);
        next.on(event, listener);
      };
      listen('accountsChanged', accounts => { account = address(accounts?.[0]); });
      listen('chainChanged', chainId => { chain = chainId; });
      listen('disconnect', () => { account = null; chain = null; });
    }
    if (!busy) report('idle', '');
    else publish();
  }

  async function connect() {
    if (destroyed || connecting || !provider) return false;
    const active = provider;
    cancelReview();
    connecting = true;
    publish();
    try {
      const requested = await active.request({ method: 'eth_requestAccounts' });
      if (!address(requested?.[0])) throw new Error('The selected wallet returned no account.');
      if (!onBase(await active.request({ method: 'eth_chainId' }))) {
        try {
          await active.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: BASE }] });
        } catch (error) {
          if (Number(error?.code) !== 4902) throw error;
          await active.request({ method: 'wallet_addEthereumChain', params: [BASE_CHAIN] });
          if (!onBase(await active.request({ method: 'eth_chainId' }))) {
            await active.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: BASE }] });
          }
        }
      }
      const revision = identity;
      const [currentChain, accounts] = await Promise.all([
        active.request({ method: 'eth_chainId' }), active.request({ method: 'eth_accounts' }),
      ]);
      if (destroyed || revision !== identity) throw new Error('Wallet changed during connection. Try again.');
      chain = currentChain;
      account = address(accounts?.[0]);
      identity++;
      if (!onBase(chain)) throw new Error('Switch the wallet to Base (8453).');
      if (!account) throw new Error('The wallet is disconnected.');
      if (!busy) report('idle', '');
      return true;
    } catch (error) {
      if (!busy) report('error', describe(error));
      return false;
    } finally {
      connecting = false;
      publish();
    }
  }

  function schedule() {
    if (destroyed || !transaction || pollInterval == null) return;
    clearTimeout(timer);
    timer = setTimeout(() => { void checkReceipt(); }, pollInterval);
  }

  async function checkReceipt() {
    if (destroyed || checking || !transaction) return;
    clearTimeout(timer);
    checking = true;
    publish();
    const current = transaction;
    try {
      const validateReceipt = receipt => {
        if (!receipt || typeof receipt.transactionHash !== 'string' ||
            receipt.transactionHash.toLowerCase() !== current.hash ||
            typeof receipt.blockNumber !== 'string' || !quantityPattern.test(receipt.blockNumber) ||
            typeof receipt.blockHash !== 'string' || !hashPattern.test(receipt.blockHash) ||
            !['0x0', '0x1'].includes(receipt.status)) {
          throw new Error('Base receipt is missing or invalid; waiting for canonical inclusion.');
        }
        return { number: BigInt(receipt.blockNumber), hash: receipt.blockHash.toLowerCase(), status: receipt.status };
      };
      const first = await getReceipt(current.hash);
      if (destroyed) return;
      if (first === null) { report('pending', `Waiting for receipt · ${current.hash}`); return; }
      const observed = validateReceipt(first);
      const blockNumber = observed.number;
      report('refreshing', `Receipt confirmed. Waiting for a new safe read · ${current.hash}`);
      await refreshSafe({
        minimumBlock: blockNumber, hash: current.hash, action: current.action, account: current.account,
      });
      if (destroyed) return;
      if (!destination() || snapshot === current.snapshot || snapshot.number < blockNumber) return;
      if (destination() !== current.to) throw new Error('Roster destination changed after submission.');
      const safe = snapshot;
      const receipt = validateReceipt(await getReceipt(current.hash));
      if (destroyed) return;
      if (receipt.number !== observed.number || receipt.hash !== observed.hash || receipt.status !== observed.status) {
        throw new Error('Receipt changed; waiting for canonical inclusion.');
      }
      const inclusion = await binding.canonicalBlock(safe, receipt.number);
      if (destroyed) return;
      if (snapshot !== safe || destination() !== current.to || inclusion.hash !== receipt.hash) {
        throw new Error('Receipt is not canonical in the current safe view.');
      }
      transaction = null;
      busy = false;
      if (receipt.status === '0x0') report('failed', `Transaction reverted on Base · ${current.hash}`);
      else report('confirmed', `Confirmed and refreshed at safe block ${snapshot.number} · ${current.hash}`);
    } catch (error) {
      report('pending', `${describe(error)} · ${current.hash}`);
    } finally {
      checking = false;
      publish();
      schedule();
    }
  }

  function cancelReview(text = '') {
    if (!review) return;
    review = null;
    report('idle', text);
  }

  async function prepare(action, fields = {}) {
    if (destroyed || busy || connecting || review || !Object.hasOwn(actions, action)) return false;
    const snap = snapshot;
    const to = destination();
    const active = provider;
    const sender = account;
    const revision = identity;
    if (!to || !sender || !active || !onBase(chain)) {
      report('error', to ? 'Connect your wallet on Base (8453) first.' : 'Verified roster deployment is unavailable.');
      return false;
    }

    busy = true;
    report('validating', `Checking ${actions[action][0].toLowerCase()} against safe block ${snap.number}.`);
    try {
      const args = await prepareAction(binding, snap, sender, action, fields);
      await binding.assertCanonical(snap);
      if (destroyed) return false;
      if (snapshot !== snap || destination() !== to || revision !== identity || connecting) {
        throw new Error('The safe view or wallet changed. Review the action again.');
      }
      const unsigned = binding.encodeWrite(snap, action, args);
      if (address(unsigned.to) !== to || unsigned.value !== '0x0') {
        throw new Error('The encoded transaction does not match the verified roster and zero value.');
      }
      const summary = Object.freeze({
        action, to, from: sender,
        fields: Object.freeze(actions[action][1].map(([, caption, options], index) =>
          Object.freeze([caption, Array.isArray(options) ? options[Number(args[index])] : String(args[index])]),
        )),
      });
      review = { summary, snap, to, active, sender, revision, unsigned, action };
      report('review', 'Review the action and submit when ready.');
      return true;
    } catch (error) {
      report('error', describe(error));
      return false;
    } finally {
      busy = false;
      publish();
    }
  }

  async function send() {
    if (destroyed || busy || connecting || !review) return null;
    const staged = review;
    const { snap, to, active, sender, revision, unsigned, action } = staged;
    busy = true;
    try {
      if (snapshot !== snap || destination() !== to) {
        throw new Error('The safe view changed. Review the action again.');
      }
      report('signing', `Review in your wallet · ${actions[action][0]} · ${to} · You pay ETH gas.`);
      const [currentChain, accounts] = await Promise.all([
        active.request({ method: 'eth_chainId' }), active.request({ method: 'eth_accounts' }),
      ]);
      if (destroyed) return null;
      if (active === provider && revision === identity) {
        chain = currentChain;
        account = address(accounts?.[0]);
      }
      if (!onBase(currentChain)) throw new Error('Switch the wallet to Base (8453) before submitting again.');
      if (revision !== identity || active !== provider || connecting || address(accounts?.[0]) !== sender) {
        throw new Error('Wallet account or network changed. Review and submit again.');
      }
      if (snapshot !== snap || destination() !== to) {
        throw new Error('The safe view changed. Review and submit again.');
      }
      await binding.assertCanonical(snap);
      if (destroyed) return null;
      if (review !== staged || snapshot !== snap || destination() !== to || revision !== identity ||
          active !== provider || connecting || account !== sender || !onBase(chain)) {
        throw new Error('The safe view or wallet changed. Review the action again.');
      }
      review = null;
      const returnedHash = await active.request({
        method: 'eth_sendTransaction',
        params: [{ from: sender, to, data: unsigned.data, value: '0x0', chainId: BASE }],
      });
      if (typeof returnedHash !== 'string' || !hashPattern.test(returnedHash)) {
        throw new Error('Wallet did not return a transaction hash. Check wallet activity.');
      }
      const hash = returnedHash.toLowerCase();
      transaction = { hash, action, account: sender, snapshot: snap, to };
      report('pending', `Pending on Base · ${hash}`);
      schedule();
      return hash;
    } catch (error) {
      busy = false;
      review = null;
      report('error', `${describe(error)} Review the action again.`);
      return null;
    }
  }

  function destroy() {
    destroyed = true;
    identity++;
    clearTimeout(timer);
    detach();
  }

  return { getState, setSnapshot, chooseProvider, connect, prepare, send, cancelReview, checkReceipt, destroy };
}
