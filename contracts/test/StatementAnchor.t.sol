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

    event StatementRetracted(address indexed wallet, bytes32 indexed root, address indexed anchorer, string reason);

    function test_anchorerCanRetractAndTheRecordStays() public {
        vm.prank(accountant);
        c.anchor(wallet, root, 1, 2, 3);
        vm.warp(1_800_000_500);
        vm.prank(accountant);
        vm.expectEmit(true, true, true, true);
        emit StatementRetracted(wallet, root, accountant, "wrong invoice file");
        c.retract(wallet, root, "wrong invoice file");

        (bool found, StatementAnchor.Anchor memory a) = c.find(wallet, root);
        assertTrue(found);
        assertEq(a.anchoredAt, 1_800_000_000); // the original record is not erased
        assertEq(a.retractedAt, 1_800_000_500);
    }

    function test_onlyTheAnchorerCanRetract() public {
        vm.prank(accountant);
        c.anchor(wallet, root, 1, 2, 3);
        vm.prank(address(0xBAD));
        vm.expectRevert(StatementAnchor.NotAnchorer.selector);
        c.retract(wallet, root, "hijack");
        (, StatementAnchor.Anchor memory a) = c.find(wallet, root);
        assertEq(a.retractedAt, 0);
    }

    function test_cannotRetractWhatWasNeverAnchoredOrRetractTwice() public {
        vm.expectRevert(StatementAnchor.NotAnchored.selector);
        c.retract(wallet, root, "x");
        c.anchor(wallet, root, 1, 2, 3);
        c.retract(wallet, root, "first");
        vm.expectRevert(StatementAnchor.AlreadyRetracted.selector);
        c.retract(wallet, root, "second");
    }

    function test_retractedStatementCannotBeAnchoredAgain() public {
        c.anchor(wallet, root, 1, 2, 3);
        c.retract(wallet, root, "oops");
        vm.expectRevert(StatementAnchor.AlreadyAnchored.selector);
        c.anchor(wallet, root, 1, 2, 3);
    }

    function test_reasonIsCappedSoGasStaysBounded() public {
        c.anchor(wallet, root, 1, 2, 3);
        bytes memory long = new bytes(281);
        vm.expectRevert(StatementAnchor.ReasonTooLong.selector);
        c.retract(wallet, root, string(long));
        c.retract(wallet, root, string(new bytes(280))); // exactly at the cap is fine
    }
}
