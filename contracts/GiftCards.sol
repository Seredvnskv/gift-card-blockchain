// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

contract GiftCards {
    enum Status { ACTIVE, REDEEMED }

    struct GiftCard {
        address owner;
        uint256 amountPln;
        Status status;
        bool exists;
    }

    mapping(bytes16 => GiftCard) private cards;

    function issue(bytes16 uuid, address owner, uint256 amountPln) external {
        require(uuid != bytes16(0), "Zero UUID");
        require(!cards[uuid].exists, "UUID already exists");
        require(owner != address(0), "Zero owner");
        require(amountPln > 0, "Zero amount");
        cards[uuid] = GiftCard(owner, amountPln, Status.ACTIVE, true);
    }

    function getGiftCard(bytes16 uuid) external view returns (
        address owner, uint256 amountPln, Status status
    ) {
        GiftCard storage card = cards[uuid];
        require(card.exists, "Card not found");
        return (card.owner, card.amountPln, card.status);
    }

    function transfer(bytes16 uuid, address recipient) external {
        GiftCard storage card = cards[uuid];
        require(card.exists, "Card not found");
        require(card.status == Status.ACTIVE, "Card already redeemed");
        require(msg.sender == card.owner, "Not owner");
        require(recipient != address(0), "Zero recipient");
        card.owner = recipient;
    }

    function redeem(bytes16 uuid) external {
        GiftCard storage card = cards[uuid];
        require(card.exists, "Card not found");
        require(card.status == Status.ACTIVE, "Card already redeemed");
        require(msg.sender == card.owner, "Not owner");
        card.status = Status.REDEEMED;
    }
}
