import { CHAIN_ID } from '../binding/index.js';
import { actions } from './actions.js';
import { createWalletSession } from './session.js';
import { createCoinbaseWalletSDK } from './vendor/coinbase.js';

export { createWalletSession };

function smartWalletProvider() {
  return createCoinbaseWalletSDK({
    appName: 'Season Roster',
    appChainIds: [CHAIN_ID],
    preference: { options: 'smartWalletOnly' },
  }).getProvider();
}

/**
 * Mount all roster write forms. See README.md for the safe-view contract.
 */
export function mountWallet(root, {
  binding, refreshSafe, onWalletChange = () => {},
  walletWindow = root.ownerDocument.defaultView, createSmartWallet = smartWalletProvider,
  getReceipt, pollInterval,
}) {
  const doc = root.ownerDocument;
  const element = (tag, text) => {
    const node = doc.createElement(tag);
    if (text !== undefined) node.textContent = text;
    return node;
  };
  const button = text => {
    const node = element('button', text);
    node.type = 'button';
    return node;
  };
  function label(text, input) {
    const node = element('label');
    node.append(element('span', text), input);
    return node;
  }

  const section = element('section');
  const chooser = element('select');
  const connect = button('Connect wallet');
  const connection = element('p');
  const destination = element('p');
  const status = element('p');
  status.setAttribute('role', 'status');
  status.setAttribute('aria-live', 'polite');
  const review = element('section');
  const reviewDetails = element('div');
  const confirm = button('Submit in wallet');
  const cancel = button('Cancel review');
  review.append(reviewDetails, confirm, cancel);
  review.hidden = true;
  const receipt = button('Check transaction');
  receipt.hidden = true;
  section.append(
    element('h2', 'Roster actions'), label('Wallet', chooser), connect, connection, destination,
    element('p', 'You pay gas in ETH on Base. Each action sends zero ETH to the roster.'),
    status, receipt, review,
  );

  const forms = [];
  let stockPicker;
  for (const [action, [title, fields]] of Object.entries(actions)) {
    const details = element('details');
    const form = element('form');
    const fieldset = element('fieldset');
    fieldset.disabled = true;
    const inputs = new Map();
    for (const [key, caption, options] of fields) {
      const input = element(options ? 'select' : 'input');
      input.name = key;
      input.required = true;
      if (Array.isArray(options)) {
        options.forEach((option, i) => appendOption(input, option, String(i)));
      } else if (options === 'stocks') {
        stockPicker = input;
      } else if (key === 'id' || key === 'duration') {
        input.inputMode = 'numeric';
      }
      inputs.set(key, input);
      fieldset.append(label(caption, input));
    }
    const submit = element('button', `Review · ${title}`);
    submit.type = 'submit';
    fieldset.append(submit);
    form.append(fieldset);
    form.addEventListener('submit', event => {
      event.preventDefault();
      if (fieldset.disabled) return;
      const values = Object.fromEntries([...inputs].map(([key, input]) => [key, input.value]));
      void session.prepare(action, values).then(ready => {
        if (ready && !confirm.disabled) confirm.focus();
      });
    });
    details.append(element('summary', title), form);
    section.append(details);
    forms.push({ fieldset, action });
  }
  root.append(section);

  function appendOption(select, text, value) {
    const option = element('option', text);
    option.value = value;
    select.append(option);
    return option;
  }

  const seen = new Map();
  const choices = new Map();
  const smartId = 'coinbase-smart';
  let smartProvider;
  let nextId = 0;
  let stockCount = 0;
  let lastWallet = null;
  const session = createWalletSession({
    binding, refreshSafe, getReceipt, pollInterval,
    onChange(state) {
      chooser.disabled = state.connecting;
      connect.disabled = state.connecting;
      connect.textContent = state.connecting ? 'Connecting…'
        : state.account && !state.onBase ? 'Switch to Base'
          : state.account && state.onBase ? 'Reconnect wallet' : 'Connect wallet';
      connection.textContent = state.account
        ? `${state.account} · ${state.onBase ? 'Base (8453)' : 'Switch to Base (8453)'}`
        : 'Wallet disconnected';
      destination.textContent = state.destination
        ? `SeasonRoster on Base (8453) · ${state.destination}`
        : 'Verified SeasonRoster deployment unavailable';
      status.textContent = state.message;
      status.dataset.phase = state.phase;
      receipt.hidden = !state.hash;
      receipt.disabled = state.checking;
      review.hidden = !state.review;
      confirm.disabled = state.busy || state.connecting || !state.destination;
      if (state.review) {
        const { action, to, from, fields } = state.review;
        reviewDetails.replaceChildren(
          element('h3', actions[action][0]),
          element('p', `Target ${to} · From ${from} · Base (8453) · You pay ETH gas.`),
        );
        for (const [caption, value] of fields) reviewDetails.append(element('p', `${caption} · ${value}`));
      } else {
        reviewDetails.replaceChildren();
      }
      for (const { fieldset, action } of forms) {
        fieldset.disabled = !state.destination || !state.account || !state.onBase ||
          state.busy || state.connecting || state.review !== null || (action === 'endorse' && !stockCount);
      }

      const wallet = { account: state.account, chainId: state.chain, onBase: state.onBase };
      if (lastWallet && (wallet.account !== lastWallet.account ||
          wallet.chainId !== lastWallet.chainId || wallet.onBase !== lastWallet.onBase)) {
        lastWallet = wallet;
        onWalletChange(wallet);
      } else {
        lastWallet = wallet;
      }
    },
  });

  function addProvider(provider, name) {
    if (!provider || typeof provider.request !== 'function') return;
    if (seen.has(provider)) {
      seen.get(provider).textContent = name;
      return;
    }
    const id = String(++nextId);
    const option = appendOption(chooser, name, id);
    seen.set(provider, option);
    choices.set(id, provider);
  }

  function announce(event) {
    const { provider, info } = event.detail ?? {};
    if (typeof info?.name === 'string') addProvider(provider, info.name.slice(0, 80));
  }

  // Legacy injection also covers mobile browsers embedded in wallets.
  const injected = walletWindow?.ethereum;
  if (Array.isArray(injected?.providers) && injected.providers.length) {
    injected.providers.forEach((provider, i) => addProvider(provider, `Injected wallet ${i + 1}`));
  } else {
    addProvider(injected, 'Browser wallet');
  }
  appendOption(chooser, 'Coinbase Smart Wallet', smartId);
  walletWindow?.addEventListener('eip6963:announceProvider', announce);
  if (walletWindow) walletWindow.dispatchEvent(new walletWindow.Event('eip6963:requestProvider'));

  chooser.addEventListener('change', () => {
    session.chooseProvider(choices.get(chooser.value) ?? smartProvider ?? null);
  });
  connect.addEventListener('click', () => {
    try {
      const provider = chooser.value === smartId ? (smartProvider ??= createSmartWallet()) : choices.get(chooser.value);
      if (!provider) throw new Error('The selected wallet is unavailable.');
      session.chooseProvider(provider);
      void session.connect();
    } catch {
      status.textContent = 'Could not initialize the wallet. Select another wallet or try again.';
    }
  });
  confirm.addEventListener('click', () => { void session.send(); });
  cancel.addEventListener('click', () => session.cancelReview());
  receipt.addEventListener('click', () => { void session.checkReceipt(); });

  function update({ snapshot = null, stockTokens = [] } = {}) {
    const previous = stockPicker.value;
    stockPicker.replaceChildren();
    stockCount = stockTokens.length;
    stockTokens.forEach((token, index) => appendOption(stockPicker, token, String(index)));
    if (previous !== '' && Number(previous) < stockCount) stockPicker.value = previous;
    session.setSnapshot(snapshot);
  }

  function destroy() {
    session.destroy();
    walletWindow?.removeEventListener('eip6963:announceProvider', announce);
    section.remove();
  }

  update();
  return { update, destroy, getState: session.getState };
}
