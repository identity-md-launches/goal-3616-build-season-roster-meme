import { stockCodec } from '../binding/index.js';

const MAX_UINT = (1n << 256n) - 1n;
const PAUSE_BUDGET = 604800n;

const entryId = ['id', 'Entry ID'];
const nominee = ['nominee', 'Nominee address'];
const target = ['target', 'Claim target address'];
const details = [
  ['name', 'Name (1–64 UTF-8 bytes)'],
  ['repoURL', 'Repository URL (1–200 UTF-8 bytes)'],
  ['demoXURL', 'Demo X URL (1–200 UTF-8 bytes)'],
  ['track', 'Track', ['Community', 'Agentic', 'Programmable']],
];

export const actions = {
  register: ['Register entry', details],
  update: ['Update entry', [entryId, ...details]],
  proposeAdmin: ['Propose entry admin', [entryId, nominee]],
  acceptAdmin: ['Accept entry administration', [entryId]],
  claim: ['Claim contract', [entryId, target, ['kind', 'Control proof', ['owner()', 'Default admin role']]]],
  unclaim: ['Remove contract claim', [entryId, target]],
  endorse: ['Endorse entry', [entryId, ['tokenIndex', 'Listed stock', 'stocks']]],
  unendorse: ['Remove endorsement', [entryId]],
  pause: ['Pause roster', [['duration', 'Pause duration in seconds']]],
  unpause: ['Unpause roster', []],
  proposeOwner: ['Propose roster owner', [nominee]],
  acceptOwner: ['Accept roster ownership', []],
};

export function address(value) {
  return typeof value === 'string' && /^0x[0-9a-f]{40}$/i.test(value) &&
    !/^0x0{40}$/i.test(value) ? value.toLowerCase() : null;
}

function requiredAddress(value, label) {
  const normalized = address(value);
  if (!normalized) throw new Error(`${label} must be a nonzero Ethereum address.`);
  return normalized;
}

function integer(value, label, min = 0n, max = MAX_UINT) {
  if (!/^[0-9]{1,78}$/.test(value)) throw new Error(`Enter a whole number for ${label}.`);
  const number = BigInt(value);
  if (number < min || number > max) throw new Error(`${label} is out of range.`);
  return number;
}

function boundedText(value, label, max) {
  const size = typeof value === 'string' ? new TextEncoder().encode(value).length : 0;
  if (size < 1 || size > max) throw new Error(`${label} must be 1–${max} UTF-8 bytes.`);
  return value;
}

function entryDetails(fields) {
  return [
    boundedText(fields.name, 'Name', 64),
    boundedText(fields.repoURL, 'Repository URL', 200),
    boundedText(fields.demoXURL, 'Demo X URL', 200),
    integer(fields.track, 'Track', 0n, 2n),
  ];
}

export async function prepareAction(binding, snapshot, account, action, fields) {
  const read = async (name, args) => (await binding.read(snapshot, name, args))[0];
  const requireRole = (role, message) => {
    if (address(role) !== account) throw new Error(message);
  };
  const needsEntry = actions[action][1].some(([name]) => name === 'id');
  const id = needsEntry ? integer(fields.id, 'Entry ID', 1n) : undefined;
  if (needsEntry && id > await read('entryCount')) throw new Error('That entry does not exist.');

  if (['register', 'claim', 'endorse', 'pause', 'unpause'].includes(action)) {
    const paused = await read('pausedUntil') > snapshot.timestamp;
    if (paused && action !== 'unpause') throw new Error('The roster is paused.');
    if (!paused && action === 'unpause') throw new Error('The roster is already open.');
  }
  if (['update', 'proposeAdmin', 'claim', 'unclaim'].includes(action)) {
    requireRole((await read('entry', [id])).admin, 'Only the entry admin can submit this action.');
  }
  if (['pause', 'unpause', 'proposeOwner'].includes(action)) {
    requireRole(await read('owner'), 'Only the roster owner can submit this action.');
  }

  switch (action) {
    case 'register':
      return entryDetails(fields);
    case 'update':
      return [id, ...entryDetails(fields)];
    case 'proposeAdmin':
      return [id, requiredAddress(fields.nominee, 'Nominee')];
    case 'acceptAdmin':
      requireRole((await read('entry', [id])).pendingAdmin, 'Only the nominated entry admin can accept.');
      return [id];
    case 'claim': {
      const contract = requiredAddress(fields.target, 'Claim target');
      const kind = integer(fields.kind, 'Control proof', 0n, 1n);
      const targets = await read('contractsOf', [id]);
      if (targets.length >= 20 && !targets.some(item => address(item) === contract)) {
        throw new Error('This entry already has 20 contract claims.');
      }
      return [id, contract, kind];
    }
    case 'unclaim': {
      const contract = requiredAddress(fields.target, 'Claim target');
      if (await read('entryOf', [contract]) !== id) throw new Error('This target is not claimed by that entry.');
      return [id, contract];
    }
    case 'endorse': {
      const stocks = await read('stockTokens');
      const tokenIndex = integer(fields.tokenIndex, 'Listed stock index', 0n, BigInt(stocks.length) - 1n);
      const ids = await read('endorsementsOf', [account]);
      if (ids.includes(id)) throw new Error('This wallet already endorses that entry.');
      if (ids.length >= 3) throw new Error('This wallet already endorses three entries.');
      const [balance] = await binding.readContract(snapshot, {
        address: stocks[Number(tokenIndex)], codec: stockCodec,
        functionName: 'balanceOf', args: [account], from: account,
      });
      if (balance <= 0n) throw new Error('A positive raw balance of that stock is required.');
      return [id, tokenIndex];
    }
    case 'unendorse':
      if (!(await read('endorsementsOf', [account])).includes(id)) {
        throw new Error('This wallet has no endorsement for that entry.');
      }
      return [id];
    case 'pause': {
      const duration = integer(fields.duration, 'Pause duration', 1n, PAUSE_BUDGET);
      const remaining = PAUSE_BUDGET - await read('pauseBudgetUsed');
      if (duration > remaining) throw new Error(`Only ${remaining} seconds of lifetime pause budget remain.`);
      return [duration];
    }
    case 'proposeOwner':
      return [requiredAddress(fields.nominee, 'Nominee')];
    case 'acceptOwner':
      requireRole(await read('pendingOwner'), 'Only the nominated roster owner can accept.');
      return [];
    case 'unpause':
      return [];
  }
}
