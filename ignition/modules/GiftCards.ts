import { buildModule } from "@nomicfoundation/hardhat-ignition/modules";

export default buildModule("GiftCardsModule", (m) => {
  const giftCards = m.contract("GiftCards");
  return { giftCards };
});
