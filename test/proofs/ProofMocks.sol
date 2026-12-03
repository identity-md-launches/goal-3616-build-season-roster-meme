// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {SeasonRoster} from "../../src/SeasonRoster.sol";

/// Spends at least `burn` gas of its own frame, then returns `word` as one 32-byte word.
contract ProofGasBurner {
    uint256 private immutable _word;
    uint256 private immutable _burn;

    constructor(uint256 word, uint256 burn) {
        _word = word;
        _burn = burn;
    }

    fallback() external {
        uint256 word = _word;
        uint256 burn = _burn;
        assembly ("memory-safe") {
            let start := gas()
            for {} lt(sub(start, gas()), burn) {} {}
            mstore(0, word)
            return(0, 32)
        }
    }
}

/// Returns `size` bytes whose first word is `word` (the rest is zero memory).
contract ProofBigReturn {
    uint256 private immutable _word;
    uint256 private immutable _size;

    constructor(uint256 word, uint256 size) {
        _word = word;
        _size = size;
    }

    fallback() external {
        uint256 word = _word;
        uint256 size = _size;
        assembly ("memory-safe") {
            mstore(0, word)
            return(0, size)
        }
    }
}

/// Answers owner() with `controller` and hasRole(0, controller) with true only for the exact
/// calldata the roster is specified to send; any other calldata gets a zero word.
contract ProofExactCalldata {
    address private immutable _controller;

    constructor(address controller) {
        _controller = controller;
    }

    fallback() external {
        bytes memory ownerCall = abi.encodeWithSignature("owner()");
        bytes memory roleCall = abi.encodeWithSignature("hasRole(bytes32,address)", bytes32(0), _controller);
        uint256 word;
        if (keccak256(msg.data) == keccak256(ownerCall)) word = uint256(uint160(_controller));
        else if (keccak256(msg.data) == keccak256(roleCall)) word = 1;
        assembly ("memory-safe") {
            mstore(0, word)
            return(0, 32)
        }
    }
}

/// Grants a non-default role only; hasRole(bytes32(0), x) is always false.
contract ProofOtherRole {
    bytes32 public constant OTHER_ROLE = keccak256("OTHER_ROLE");
    address private immutable _holder;

    constructor(address holder) {
        _holder = holder;
    }

    function hasRole(bytes32 role, address wallet) external view returns (bool) {
        return role == OTHER_ROLE && wallet == _holder;
    }

    function owner() external pure returns (address) {
        return address(0);
    }
}

/// owner() and hasRole() write storage before answering with the controller.
contract ProofWriter {
    address private immutable _controller;
    uint256 public writes;

    constructor(address controller) {
        _controller = controller;
    }

    function owner() external returns (address) {
        ++writes;
        return _controller;
    }

    function hasRole(bytes32, address) external returns (bool) {
        ++writes;
        return true;
    }
}

/// owner() calls back into the roster (a write) before answering with the controller.
/// With `swallow` the failed callback is caught and the answer is still returned.
contract ProofCallback {
    SeasonRoster private immutable _roster;
    address private immutable _controller;
    bool private immutable _swallow;
    uint8 private immutable _mode;

    constructor(SeasonRoster roster, address controller, bool swallow, uint8 mode) {
        _roster = roster;
        _controller = controller;
        _swallow = swallow;
        _mode = mode;
    }

    function owner() external returns (address) {
        if (_mode == 0) {
            if (_swallow) {
                try _roster.register("cb", "cb", "cb", 0) {} catch {}
            } else {
                _roster.register("cb", "cb", "cb", 0);
            }
        } else if (_mode == 1) {
            if (_swallow) {
                try _roster.unclaim(1, address(this)) {} catch {}
            } else {
                _roster.unclaim(1, address(this));
            }
        } else {
            // A read-only callback is harmless: the view answers inside the static frame.
            _roster.entryCount();
        }
        return _controller;
    }
}
