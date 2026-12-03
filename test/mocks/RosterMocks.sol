// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

contract MockStock {
    uint8 public decimals;
    mapping(address => uint256) private _balances;
    bool public failBalance;

    constructor(uint8 precision) {
        decimals = precision;
    }

    function setBalance(address wallet, uint256 amount) external {
        _balances[wallet] = amount;
    }

    function setFailBalance(bool fail) external {
        failBalance = fail;
    }

    function balanceOf(address wallet) external view returns (uint256) {
        require(!failBalance);
        return _balances[wallet];
    }
}

contract MockControl {
    address public owner;
    address public roleHolder;

    constructor(address controller) {
        owner = controller;
        roleHolder = controller;
    }

    function setController(address controller) external {
        owner = controller;
        roleHolder = controller;
    }

    function hasRole(bytes32 role, address wallet) external view returns (bool) {
        return role == bytes32(0) && wallet == roleHolder;
    }
}

contract MockReturn {
    uint256 private immutable _word;
    uint256 private immutable _size;
    bool private immutable _fail;

    constructor(uint256 word, uint256 size, bool fail) {
        _word = word;
        _size = size;
        _fail = fail;
    }

    fallback() external {
        uint256 word = _word;
        uint256 size = _size;
        bool fail = _fail;
        assembly ("memory-safe") {
            let output := mload(0x40)
            mstore(output, word)
            if fail { revert(output, size) }
            return(output, size)
        }
    }
}

contract MockGasLimit {
    fallback() external {
        assembly ("memory-safe") {
            // A successful proof would show that more than 30,000 gas was forwarded.
            if lt(gas(), 30001) { invalid() }
            mstore(0, 1)
            return(0, 32)
        }
    }
}
