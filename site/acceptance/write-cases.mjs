import { admin, nominee, targets } from './fixture.mjs';

const details = { name: 'Acceptance entry', repoURL: 'https://example.test/repo',
  demoXURL: 'https://example.test/demo', track: '1' };
const detailArgs = Object.values(details);
const entry = { id: '1' };
const target = { ...entry, target: targets[0] };
// Independent signatures and argument vectors. Do not derive expectations from wallet/actions.js.
export const writes = [
  ['Register entry', 'register(string,string,string,uint8)', details, detailArgs],
  ['Update entry', 'update(uint256,string,string,string,uint8)', { ...entry, ...details }, ['1', ...detailArgs]],
  ['Propose entry admin', 'proposeAdmin(uint256,address)', { ...entry, nominee }, ['1', nominee]],
  ['Accept entry administration', 'acceptAdmin(uint256)', entry, ['1'], nominee],
  ['Claim contract', 'claim(uint256,address,uint8)', { ...target, kind: '0' }, ['1', targets[0], '0']],
  ['Remove contract claim', 'unclaim(uint256,address)', target, ['1', targets[0]]],
  ['Endorse entry', 'endorse(uint256,uint256)', { ...entry, tokenIndex: '0' }, ['1', '0']],
  ['Remove endorsement', 'unendorse(uint256)', { id: '2' }, ['2']],
  ['Pause roster', 'pause(uint256)', { duration: '300' }, ['300']],
  ['Unpause roster', 'unpause()', {}, [], admin, true],
  ['Propose roster owner', 'proposeOwner(address)', { nominee }, [nominee]],
  ['Accept roster ownership', 'acceptOwner()', {}, [], nominee],
];

