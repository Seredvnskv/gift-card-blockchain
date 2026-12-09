// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

/// @notice One-use gift cards with ownership and history stored on-chain.
/// @dev Issuance is public for the course demonstration; no payments are handled.
contract GiftCards {
    enum Status { ACTIVE, REDEEMED }

    struct Card {
        bytes32 uuid;
        address owner;
        Status status;
        uint256 value;
    }

    mapping(bytes32 => Card) private cards;

    /// @notice Block in which the contract was deployed: history events are searched from here.
    uint256 public immutable deploymentBlock = block.number;

    error InvalidUuid();
    error InvalidRecipient();
    error CardAlreadyExists(bytes32 uuid);
    error CardNotFound(bytes32 uuid);
    error NotCardOwner(address caller, address owner);
    error CardAlreadyRedeemed(bytes32 uuid);
    error InvalidValue();

    // The operation ID is supplied by the blockchain: transaction hash + log index.
    event Issued(bytes32 indexed uuid, address indexed issuer, address indexed recipient, uint256 value);
    event Transferred(bytes32 indexed uuid, address indexed from, address indexed to);
    event Redeemed(bytes32 indexed uuid, address indexed owner);

    /// @param value Positive informational denomination in PLN.
    function issue(bytes32 uuid, address recipient, uint256 value) external {
        if (uuid == bytes32(0)) revert InvalidUuid();
        if (recipient == address(0)) revert InvalidRecipient();
        if (cards[uuid].owner != address(0)) revert CardAlreadyExists(uuid);
        if (value <= 0) revert InvalidValue();

        cards[uuid] = Card(uuid, recipient, Status.ACTIVE, value);
        emit Issued(uuid, msg.sender, recipient, value);
    }

    function transfer(bytes32 uuid, address recipient) external {
        Card storage card = activeOwnedCard(uuid);
        if (recipient == address(0)) revert InvalidRecipient();

        address previousOwner = card.owner;
        card.owner = recipient;
        emit Transferred(uuid, previousOwner, recipient);
    }

    function redeem(bytes32 uuid) external {
        Card storage card = activeOwnedCard(uuid);
        card.status = Status.REDEEMED;
        emit Redeemed(uuid, card.owner);
    }

    function getCard(bytes32 uuid) external view returns (Card memory) {
        return existingCard(uuid);
    }

    function existingCard(bytes32 uuid) private view returns (Card storage card) {
        card = cards[uuid];
        if (card.owner == address(0)) revert CardNotFound(uuid);
    }

    function activeOwnedCard(bytes32 uuid) private view returns (Card storage card) {
        card = existingCard(uuid);
        if (msg.sender != card.owner) revert NotCardOwner(msg.sender, card.owner);
        if (card.status == Status.REDEEMED) revert CardAlreadyRedeemed(uuid);
    }
}
