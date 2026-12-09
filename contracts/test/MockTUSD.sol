// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @dev Test helper only: a minimal ERC-20 used to rehearse scripts on a local chain. Not deployed anywhere real.
contract MockTUSD {
    mapping(address => uint256) public balanceOf;
    event Transfer(address indexed from, address indexed to, uint256 value);

    function mint(address to, uint256 v) external { balanceOf[to] += v; emit Transfer(address(0), to, v); }

    function transfer(address to, uint256 v) external returns (bool) {
        balanceOf[msg.sender] -= v; balanceOf[to] += v; emit Transfer(msg.sender, to, v); return true;
    }
}
