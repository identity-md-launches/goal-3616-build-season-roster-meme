// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

contract SeasonRoster {
    error ZeroAddress();
    error InvalidStockCount();
    error DuplicateStock(address stock);
    error InvalidStockDecimals(address stock);
    error InvalidEntry();
    error InvalidFields();
    error Unauthorized();
    error Paused();
    error NotPaused();
    error InvalidPauseDuration();
    error PauseBudgetExceeded();
    error InvalidProofKind();
    error InvalidProof();
    error TooManyTargets();
    error NotClaimed();
    error InvalidTokenIndex();
    error AlreadyEndorsed();
    error TooManyEndorsements();
    error IneligibleBalance();
    error NotEndorsed();
    error InvalidPageLimit();

    event OwnerProposed(address indexed owner, address indexed nominee);
    event OwnerTransferred(address indexed previousOwner, address indexed newOwner);
    event EntryRegistered(
        uint256 indexed id, address indexed admin, string name, string repoURL, string demoXURL, uint8 track
    );
    event EntryUpdated(uint256 indexed id, string name, string repoURL, string demoXURL, uint8 track);
    event AdminProposed(uint256 indexed id, address indexed admin, address indexed nominee);
    event AdminTransferred(uint256 indexed id, address indexed previousAdmin, address indexed newAdmin);
    event Claimed(uint256 indexed id, address indexed target, uint8 kind, uint256 claimBlock);
    event Unclaimed(uint256 indexed id, address indexed target);
    event Endorsed(uint256 indexed id, address indexed wallet, uint256 tokenIndex);
    event Unendorsed(uint256 indexed id, address indexed wallet, uint256 tokenIndex);
    event PauseStarted(uint256 until, uint256 budgetUsed);
    event PauseEnded();

    uint256 private constant PAUSE_BUDGET = 7 days;

    struct Entry {
        string name;
        string repoURL;
        string demoXURL;
        uint8 track;
        address admin;
        address pendingAdmin;
    }

    struct Claim {
        uint256 id;
        uint256 claimBlock;
        uint8 kind;
        uint8 index;
    }

    struct Endorsement {
        uint256 id;
        uint256 tokenIndex;
    }

    address public owner;
    address public pendingOwner;
    uint256 public entryCount;
    uint256 public pausedUntil;
    uint256 public pauseBudgetUsed;

    // 500 addresses at 20 bytes each, packed across storage word boundaries.
    bytes32[313] private _packedStocks;
    uint256 private immutable _stockCount;
    mapping(uint256 => Entry) private _entries;
    mapping(uint256 => address[]) private _targets;
    mapping(address => Claim) private _claims;
    mapping(address => Endorsement[]) private _endorsements;
    mapping(uint256 => address[]) private _endorsers;
    // One-based positions in the entry's endorser list.
    mapping(uint256 => mapping(address => uint256)) private _endorserPositions;

    constructor(address initialOwner, address[] memory stocks) {
        if (initialOwner == address(0)) revert ZeroAddress();
        uint256 count = stocks.length;
        if (count == 0 || count > 500) revert InvalidStockCount();
        _requireUniqueStocks(stocks);

        uint256 byteCount = count * 20;
        // The last 20-byte address is written with a full memory word.
        bytes memory packed = new bytes(byteCount + 12);
        for (uint256 i; i < count; ++i) {
            address stock = stocks[i];
            if (stock == address(0)) revert ZeroAddress();
            _requireStockDecimals(stock);
            assembly ("memory-safe") {
                mstore(add(add(packed, 0x20), mul(i, 20)), shl(96, stock))
            }
        }
        uint256 words = (byteCount + 31) / 32;
        for (uint256 i; i < words; ++i) {
            bytes32 word;
            assembly ("memory-safe") {
                word := mload(add(add(packed, 0x20), mul(i, 32)))
            }
            _packedStocks[i] = word;
        }
        _stockCount = count;
        owner = initialOwner;
        emit OwnerTransferred(address(0), initialOwner);
    }

    modifier onlyOwner() {
        if (msg.sender != owner) revert Unauthorized();
        _;
    }

    modifier whenOpen() {
        if (block.timestamp < pausedUntil) revert Paused();
        _;
    }

    modifier onlyAdmin(uint256 id) {
        if (_getEntry(id).admin != msg.sender) revert Unauthorized();
        _;
    }

    function register(string calldata name, string calldata repoURL, string calldata demoXURL, uint8 track)
        external
        whenOpen
        returns (uint256 id)
    {
        _validateFields(name, repoURL, demoXURL, track);
        id = ++entryCount;
        _entries[id] = Entry(name, repoURL, demoXURL, track, msg.sender, address(0));
        emit EntryRegistered(id, msg.sender, name, repoURL, demoXURL, track);
    }

    function update(uint256 id, string calldata name, string calldata repoURL, string calldata demoXURL, uint8 track)
        external
        onlyAdmin(id)
    {
        _validateFields(name, repoURL, demoXURL, track);
        Entry storage item = _entries[id];
        item.name = name;
        item.repoURL = repoURL;
        item.demoXURL = demoXURL;
        item.track = track;
        emit EntryUpdated(id, name, repoURL, demoXURL, track);
    }

    function proposeAdmin(uint256 id, address nominee) external onlyAdmin(id) {
        if (nominee == address(0)) revert ZeroAddress();
        _entries[id].pendingAdmin = nominee;
        emit AdminProposed(id, msg.sender, nominee);
    }

    function acceptAdmin(uint256 id) external {
        Entry storage item = _getEntry(id);
        if (msg.sender != item.pendingAdmin) revert Unauthorized();
        address previous = item.admin;
        item.admin = msg.sender;
        delete item.pendingAdmin;
        emit AdminTransferred(id, previous, msg.sender);
    }

    function claim(uint256 id, address target, uint8 kind) external whenOpen onlyAdmin(id) {
        if (kind > 1) revert InvalidProofKind();
        if (target.code.length == 0) revert InvalidProof();
        bytes memory input = kind == 0
            ? abi.encodeWithSignature("owner()")
            : abi.encodeWithSignature("hasRole(bytes32,address)", bytes32(0), msg.sender);
        (bool ok, uint256 result) = _readWord(target, input, 30_000);
        if (!ok || result != (kind == 0 ? uint256(uint160(msg.sender)) : 1)) revert InvalidProof();

        Claim storage existing = _claims[target];
        uint8 index = existing.index;
        if (existing.id != id) {
            uint256 length = _targets[id].length;
            if (length == 20) revert TooManyTargets();
            if (existing.id != 0) _removeClaim(existing.id, target);
            index = uint8(length);
            _targets[id].push(target);
        }
        _claims[target] = Claim(id, block.number, kind, index);
        emit Claimed(id, target, kind, block.number);
    }

    function unclaim(uint256 id, address target) external onlyAdmin(id) {
        if (_claims[target].id != id) revert NotClaimed();
        _removeClaim(id, target);
    }

    function endorse(uint256 id, uint256 tokenIndex) external whenOpen {
        _getEntry(id);
        if (tokenIndex >= _stockCount) revert InvalidTokenIndex();
        if (_endorserPositions[id][msg.sender] != 0) revert AlreadyEndorsed();
        if (_endorsements[msg.sender].length == 3) revert TooManyEndorsements();
        address stock = _stockAt(tokenIndex);
        (bool ok, uint256 balance) =
            _readWord(stock, abi.encodeWithSignature("balanceOf(address)", msg.sender), gasleft());
        if (!ok || balance == 0) revert IneligibleBalance();

        _endorsements[msg.sender].push(Endorsement(id, tokenIndex));
        _endorsers[id].push(msg.sender);
        _endorserPositions[id][msg.sender] = _endorsers[id].length;
        emit Endorsed(id, msg.sender, tokenIndex);
    }

    function unendorse(uint256 id) external {
        uint256 position = _endorserPositions[id][msg.sender];
        if (position == 0) revert NotEndorsed();
        address[] storage wallets = _endorsers[id];
        if (position != wallets.length) {
            address last = wallets[wallets.length - 1];
            wallets[position - 1] = last;
            _endorserPositions[id][last] = position;
        }
        wallets.pop();
        delete _endorserPositions[id][msg.sender];

        Endorsement[] storage items = _endorsements[msg.sender];
        uint256 index = _endorsementIndex(msg.sender, id);
        uint256 tokenIndex = items[index].tokenIndex;
        items[index] = items[items.length - 1];
        items.pop();
        emit Unendorsed(id, msg.sender, tokenIndex);
    }

    function pause(uint256 duration) external onlyOwner whenOpen {
        if (duration == 0 || duration > PAUSE_BUDGET) revert InvalidPauseDuration();
        uint256 used = pauseBudgetUsed + duration;
        if (used > PAUSE_BUDGET) revert PauseBudgetExceeded();
        pauseBudgetUsed = used;
        pausedUntil = block.timestamp + duration;
        emit PauseStarted(pausedUntil, used);
    }

    function unpause() external onlyOwner {
        if (block.timestamp >= pausedUntil) revert NotPaused();
        delete pausedUntil;
        emit PauseEnded();
    }

    function proposeOwner(address nominee) external onlyOwner {
        if (nominee == address(0)) revert ZeroAddress();
        pendingOwner = nominee;
        emit OwnerProposed(msg.sender, nominee);
    }

    function acceptOwner() external {
        if (msg.sender != pendingOwner) revert Unauthorized();
        address previous = owner;
        owner = msg.sender;
        delete pendingOwner;
        emit OwnerTransferred(previous, msg.sender);
    }

    function entry(uint256 id) external view returns (Entry memory) {
        return _getEntry(id);
    }

    function contractsOf(uint256 id)
        external
        view
        returns (address[] memory targets, uint8[] memory kinds, uint256[] memory blocks)
    {
        _getEntry(id);
        targets = _targets[id];
        kinds = new uint8[](targets.length);
        blocks = new uint256[](targets.length);
        for (uint256 i; i < targets.length; ++i) {
            Claim storage proof = _claims[targets[i]];
            kinds[i] = proof.kind;
            blocks[i] = proof.claimBlock;
        }
    }

    function entryOf(address target) external view returns (uint256 id, uint8 kind, uint256 claimBlock) {
        Claim storage proof = _claims[target];
        return (proof.id, proof.kind, proof.claimBlock);
    }

    function endorsementsOf(address wallet)
        external
        view
        returns (uint256[] memory ids, uint256[] memory tokenIndexes)
    {
        Endorsement[] storage items = _endorsements[wallet];
        ids = new uint256[](items.length);
        tokenIndexes = new uint256[](items.length);
        for (uint256 i; i < items.length; ++i) {
            ids[i] = items[i].id;
            tokenIndexes[i] = items[i].tokenIndex;
        }
    }

    function endorsersOf(uint256 id, uint256 offset, uint256 limit)
        external
        view
        returns (address[] memory wallets, uint256[] memory tokenIndexes)
    {
        _getEntry(id);
        if (limit > 200) revert InvalidPageLimit();
        address[] storage list = _endorsers[id];
        uint256 remaining = offset < list.length ? list.length - offset : 0;
        uint256 count = remaining < limit ? remaining : limit;
        wallets = new address[](count);
        tokenIndexes = new uint256[](count);
        for (uint256 i; i < count; ++i) {
            address wallet = list[offset + i];
            wallets[i] = wallet;
            tokenIndexes[i] = _endorsements[wallet][_endorsementIndex(wallet, id)].tokenIndex;
        }
    }

    function stockTokens() external view returns (address[] memory tokens) {
        uint256 count = _stockCount;
        tokens = new address[](count);
        uint256 words = (count * 20 + 31) / 32;
        bytes memory packed = new bytes(words * 32 + 12);
        for (uint256 i; i < words; ++i) {
            bytes32 word = _packedStocks[i];
            assembly ("memory-safe") {
                mstore(add(add(packed, 0x20), mul(i, 32)), word)
            }
        }
        assembly ("memory-safe") {
            for { let i := 0 } lt(i, count) { i := add(i, 1) } {
                let stock := shr(96, mload(add(add(packed, 0x20), mul(i, 20))))
                mstore(add(add(tokens, 0x20), mul(i, 0x20)), stock)
            }
        }
    }

    function _stockAt(uint256 index) private view returns (address) {
        uint256 offset = index * 20;
        uint256 slot = offset / 32;
        uint256 shift = (offset % 32) * 8;
        uint256 word = uint256(_packedStocks[slot]) << shift;
        if (shift > 96) word |= uint256(_packedStocks[slot + 1]) >> (256 - shift);
        return address(uint160(word >> 96));
    }

    function _requireUniqueStocks(address[] memory stocks) private pure {
        uint256 count = stocks.length;
        address[] memory sorted = new address[](count);
        for (uint256 i; i < count; ++i) {
            sorted[i] = stocks[i];
        }
        address[] memory buffer = new address[](count);
        // Bottom-up merge sort bounds validation to O(n log n) for any input order.
        for (uint256 width = 1; width < count; width *= 2) {
            for (uint256 start; start < count; start += 2 * width) {
                uint256 middle = start + width < count ? start + width : count;
                uint256 end = middle + width < count ? middle + width : count;
                uint256 left = start;
                uint256 right = middle;
                for (uint256 i = start; i < end; ++i) {
                    if (right == end || (left < middle && sorted[left] <= sorted[right])) {
                        buffer[i] = sorted[left++];
                    } else {
                        buffer[i] = sorted[right++];
                    }
                }
            }
            (sorted, buffer) = (buffer, sorted);
        }
        for (uint256 i = 1; i < count; ++i) {
            if (sorted[i] == sorted[i - 1]) revert DuplicateStock(sorted[i]);
        }
    }

    function _getEntry(uint256 id) private view returns (Entry storage) {
        if (id == 0 || id > entryCount) revert InvalidEntry();
        return _entries[id];
    }

    function _validateFields(string calldata name, string calldata repoURL, string calldata demoXURL, uint8 track)
        private
        pure
    {
        if (
            bytes(name).length == 0 || bytes(name).length > 64 || bytes(repoURL).length == 0
                || bytes(repoURL).length > 200 || bytes(demoXURL).length == 0 || bytes(demoXURL).length > 200
                || track > 2
        ) revert InvalidFields();
    }

    function _removeClaim(uint256 id, address target) private {
        address[] storage targets = _targets[id];
        uint256 index = _claims[target].index;
        if (index != targets.length - 1) {
            address last = targets[targets.length - 1];
            targets[index] = last;
            _claims[last].index = uint8(index);
        }
        targets.pop();
        delete _claims[target];
        emit Unclaimed(id, target);
    }

    function _endorsementIndex(address wallet, uint256 id) private view returns (uint256 index) {
        Endorsement[] storage items = _endorsements[wallet];
        // Callers already found the wallet in the corresponding entry's endorser list.
        while (items[index].id != id) ++index;
    }

    function _requireStockDecimals(address stock) private view {
        if (stock.code.length == 0) revert InvalidStockDecimals(stock);
        (bool ok, uint256 decimals) = _readWord(stock, abi.encodeWithSignature("decimals()"), gasleft());
        if (!ok || decimals != 8) revert InvalidStockDecimals(stock);
    }

    function _readWord(address target, bytes memory input, uint256 gasLimit)
        private
        view
        returns (bool ok, uint256 result)
    {
        assembly ("memory-safe") {
            ok := staticcall(gasLimit, target, add(input, 0x20), mload(input), 0, 0x20)
            ok := and(ok, iszero(lt(returndatasize(), 0x20)))
            result := mload(0)
        }
    }
}
