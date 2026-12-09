// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title StatementAnchor
/// @notice Writes the Merkle root of an exported Tally statement on chain, once, so an auditor can later prove
///         that no line of the statement was edited. The contract stores facts and judges nothing: who anchored,
///         when, which block range and how many lines. A verifier decides whether that anchorer is the right one.
///         The anchorer can later RETRACT a statement they found wrong. Nothing is erased: the anchor stays on record,
///         marked retracted with a time, and the reason is written to the event log.
contract StatementAnchor {
    struct Anchor {
        address anchorer;
        uint64 anchoredAt;
        uint64 fromBlock;
        uint64 toBlock;
        uint32 lineCount;
        uint64 retractedAt; // 0 while the statement stands
    }

    /// @dev key = keccak256(wallet, root). The first anchor of a pair is final: it cannot be replaced or removed.
    mapping(bytes32 => Anchor) private _anchors;
    mapping(address => uint256) public anchoredCount;

    event StatementAnchored(
        address indexed wallet, bytes32 indexed root, address indexed anchorer, uint64 fromBlock, uint64 toBlock, uint32 lineCount
    );

    error EmptyRoot();
    error BadRange();
    error AlreadyAnchored();
    error NotAnchored();
    error NotAnchorer();
    error AlreadyRetracted();
    error ReasonTooLong();

    event StatementRetracted(address indexed wallet, bytes32 indexed root, address indexed anchorer, string reason);

    uint256 public constant MAX_REASON_BYTES = 280;

    function anchor(address wallet, bytes32 root, uint64 fromBlock, uint64 toBlock, uint32 lineCount) external {
        if (root == bytes32(0)) revert EmptyRoot();
        if (fromBlock > toBlock) revert BadRange();
        bytes32 key = keccak256(abi.encode(wallet, root));
        if (_anchors[key].anchoredAt != 0) revert AlreadyAnchored();
        _anchors[key] = Anchor(msg.sender, uint64(block.timestamp), fromBlock, toBlock, lineCount, 0);
        anchoredCount[wallet] += 1;
        emit StatementAnchored(wallet, root, msg.sender, fromBlock, toBlock, lineCount);
    }

    /// @notice Withdraw a statement you anchored and now believe is wrong. Only the original anchorer can do it, once.
    ///         The record is kept (anchoredAt stays) and `retractedAt` is set, so a verifier sees both facts.
    function retract(address wallet, bytes32 root, string calldata reason) external {
        if (bytes(reason).length > MAX_REASON_BYTES) revert ReasonTooLong();
        Anchor storage a = _anchors[keccak256(abi.encode(wallet, root))];
        if (a.anchoredAt == 0) revert NotAnchored();
        if (msg.sender != a.anchorer) revert NotAnchorer();
        if (a.retractedAt != 0) revert AlreadyRetracted();
        a.retractedAt = uint64(block.timestamp);
        emit StatementRetracted(wallet, root, msg.sender, reason);
    }

    /// @return found false when this wallet and root were never anchored.
    function find(address wallet, bytes32 root) external view returns (bool found, Anchor memory a) {
        a = _anchors[keccak256(abi.encode(wallet, root))];
        found = a.anchoredAt != 0;
    }
}
