// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {SeasonRoster} from "./SeasonRoster.sol";
import {Stocks8453} from "./Stocks8453.sol";

contract SeasonRoster8453 is SeasonRoster {
    constructor(address initialOwner) SeasonRoster(initialOwner, Stocks8453.list()) {}
}
