// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {StatementAnchor} from "../StatementAnchor.sol";

contract StatementAnchorTest is Test {
    StatementAnchor internal c;
    address internal wallet = address(0xA11CE);
    address internal accountant = address(0xB0B);
    bytes32 internal root = keccak256("statement");

    event StatementAnchored(
        address indexed wallet, bytes32 indexed root, address indexed anchorer, uint64 fromBlock, uint64 toBlock, uint32 lineCount
    );

    function setUp() public {
        c = new StatementAnchor();
        vm.warp(1_800_000_000);
    }

    function test_anchorsAndFinds() public {
        vm.prank(accountant);
        vm.expectEmit(true, true, true, true);
        emit StatementAnchored(wallet, root, accountant, 100, 200, 7);
        c.anchor(wallet, root, 100, 200, 7);

        (bool found, StatementAnchor.Anchor memory a) = c.find(wallet, root);
        assertTrue(found);
        assertEq(a.anchorer, accountant);
        assertEq(a.anchoredAt, 1_800_000_000);
        assertEq(a.fromBlock, 100);
        assertEq(a.toBlock, 200);
        assertEq(a.lineCount, 7);
        assertEq(c.anchoredCount(wallet), 1);
    }

    function test_unknownRootIsNotFound() public view {
        (bool found,) = c.find(wallet, root);
        assertFalse(found);
    }

    function test_firstAnchorIsFinal() public {
        c.anchor(wallet, root, 1, 2, 3);
        vm.prank(accountant);
        vm.expectRevert(StatementAnchor.AlreadyAnchored.selector);
        c.anchor(wallet, root, 9, 9, 9);
        (, StatementAnchor.Anchor memory a) = c.find(wallet, root);
        assertEq(a.anchorer, address(this)); // the first anchorer stays on record
    }

    function test_sameRootForAnotherWalletIsSeparate() public {
        c.anchor(wallet, root, 1, 2, 3);
        c.anchor(address(0xBEEF), root, 1, 2, 3);
        assertEq(c.anchoredCount(wallet), 1);
        assertEq(c.anchoredCount(address(0xBEEF)), 1);
    }

    function test_rejectsEmptyRootAndBadRange() public {
        vm.expectRevert(StatementAnchor.EmptyRoot.selector);
        c.anchor(wallet, bytes32(0), 1, 2, 3);
        vm.expectRevert(StatementAnchor.BadRange.selector);
        c.anchor(wallet, root, 5, 4, 3);
    }
}
