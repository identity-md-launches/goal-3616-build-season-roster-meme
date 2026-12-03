// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Script} from "forge-std/Script.sol";
import {SeasonRoster} from "../src/SeasonRoster.sol";

contract Deploy is Script {
    error WrongChain(uint256 chainId);

    function run(address owner) external returns (SeasonRoster roster) {
        if (block.chainid != 8453) revert WrongChain(block.chainid);
        string memory json = vm.readFile("data/stocks.json");
        address[] memory stocks = vm.parseJsonAddressArray(json, ".addresses");
        vm.startBroadcast();
        roster = new SeasonRoster(owner, stocks);
        vm.stopBroadcast();
    }
}
