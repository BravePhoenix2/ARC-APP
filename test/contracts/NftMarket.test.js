import { expect } from "chai";
import hre from "hardhat";

const { ethers, networkHelpers } = await hre.network.create();
const { time } = networkHelpers;
const usdc = ethers.parseEther;
async function fixture(edition = false, soulbound = false, supply = 5) {
  const [creator, seller, buyer, other, treasury] = await ethers.getSigners();
  const factory = await ethers.deployContract("ArticStudioFactory", [treasury.address, 250, 200]);
  const market = await ethers.getContractAt("ArticNftMarket", await factory.nftMarket());
  const args = ["Resale", "RSL", "ipfs://resale", usdc("10"), 0, supply, supply, 500];
  const receipt = await (await (edition ? factory.createEdition(...args) : factory.create721(...args, soulbound))).wait();
  const address = receipt.logs.map((log) => { try { return factory.interface.parseLog(log); } catch { return null; } }).find((log) => log?.name === "CollectionCreated").args.collection;
  const nft = await ethers.getContractAt(edition ? "ArticEdition" : "ArticStudioCollection", address);
  await nft.connect(seller).mint(2, { value: usdc("20.4") });
  if (!soulbound) await nft.connect(seller).setApprovalForAll(await market.getAddress(), true);
  return { creator, seller, buyer, other, treasury, factory, market, nft, address };
}

describe("NFT resale listings and funded offers", function () {
  for (const edition of [false, true]) {
    const standard = edition ? "ERC-1155" : "ERC-721";
    it(`${standard}: opens only after sellout or permanent creator closure, even with unsold supply`, async function () {
      const { nft, market, seller, buyer, other, address } = await fixture(edition);
      expect(await market.tradingOpen(address)).to.equal(false);
      await expect(market.connect(seller).listNft(address, 1, 1, usdc("100"))).to.be.revertedWithCustomError(market, "TradingNotOpen");
      await expect(market.connect(buyer).makeOffer(address, 1, 1, usdc("100"), await time.latest() + 3600, { value: usdc("100") })).to.be.revertedWithCustomError(market, "TradingNotOpen");
      await expect(nft.connect(other).closeMinting()).to.be.revertedWithCustomError(nft, "OwnableUnauthorizedAccount");
      await nft.closeMinting();
      expect(await nft.totalMinted()).to.equal(2);
      expect(await nft.maxSupply()).to.equal(5);
      expect(await market.tradingOpen(address)).to.equal(true);
      await expect(nft.connect(other).mint(1, { value: usdc("10.2") })).to.be.revertedWithCustomError(nft, "MintingIsClosed");
      await expect(market.connect(seller).listNft(address, 1, 1, usdc("100"))).to.emit(market, "NftListed");
      const soldOut = await fixture(edition, false, 2);
      expect(await soldOut.market.tradingOpen(soldOut.address)).to.equal(true);
    });

    it(`${standard}: sells at the holder's updated ask and credits exact fees and royalties`, async function () {
      const { nft, market, seller, buyer, creator, address } = await fixture(edition);
      await nft.closeMinting();
      await market.connect(seller).listNft(address, 1, 1, usdc("80"));
      await market.connect(seller).updateListing(1, usdc("100"));
      await expect(market.connect(buyer).buyNft(1, { value: usdc("80") })).to.be.revertedWithCustomError(market, "IncorrectPayment");
      await expect(market.connect(seller).buyNft(1, { value: usdc("100") })).to.be.revertedWithCustomError(market, "SelfTrade");
      await market.connect(buyer).buyNft(1, { value: usdc("100") });
      expect((await market.listings(1)).active).to.equal(false);
      expect(await market.pendingReturns(seller.address)).to.equal(usdc("92.5"));
      expect(await market.pendingReturns(creator.address)).to.equal(usdc("5"));
      expect(await market.pendingPlatformFees()).to.equal(usdc("2.5"));
      expect(await market.totalVolume(address)).to.equal(usdc("100"));
      expect(await market.sellerListing(address, 1, seller.address)).to.equal(0);
      const sales = await market.collectionSales(address, 0, 100);
      expect(sales.length).to.equal(1); expect(sales[0].unitPrice).to.equal(usdc("100"));
      if (edition) expect(await nft.balanceOf(buyer.address, 1)).to.equal(1);
      else expect(await nft.ownerOf(1)).to.equal(buyer.address);
      await expect(market.connect(seller).withdraw(seller.address)).to.changeEtherBalance(ethers, seller, usdc("92.5"));
      expect(await market.pendingReturns(seller.address)).to.equal(0);
      await expect(market.connect(seller).withdraw(seller.address)).to.be.revertedWithCustomError(market, "InvalidAmount");
    });

    it(`${standard}: escrows offers and permits only a current approved holder to accept`, async function () {
      const { nft, market, seller, buyer, other, address } = await fixture(edition);
      await nft.closeMinting();
      await market.connect(seller).listNft(address, 1, 1, usdc("120"));
      await market.connect(buyer).makeOffer(address, 1, 1, usdc("90"), await time.latest() + 3600, { value: usdc("90") });
      expect(await ethers.provider.getBalance(await market.getAddress())).to.equal(usdc("90"));
      await expect(market.connect(other).acceptOffer(1)).to.be.revertedWithCustomError(market, "NotOwner");
      await expect(market.connect(buyer).acceptOffer(1)).to.be.revertedWithCustomError(market, "SelfTrade");
      await nft.connect(seller).setApprovalForAll(await market.getAddress(), false);
      expect(await market.listingAvailable(1)).to.equal(false);
      await expect(market.connect(seller).acceptOffer(1)).to.be.revertedWithCustomError(market, "NotApproved");
      expect((await market.offers(1)).active).to.equal(true);
      await nft.connect(seller).setApprovalForAll(await market.getAddress(), true);
      await market.connect(seller).acceptOffer(1);
      expect((await market.offers(1)).active).to.equal(false);
      expect((await market.listings(1)).active).to.equal(false);
      expect(await market.pendingReturns(seller.address)).to.equal(usdc("83.25"));
      await expect(market.connect(seller).acceptOffer(1)).to.be.revertedWithCustomError(market, "Unavailable");
      await expect(market.connect(buyer).cancelOffer(1)).to.be.revertedWithCustomError(market, "Unavailable");
    });

    it(`${standard}: cancellation and expired offers return the full escrow without platform fees`, async function () {
      const { nft, market, buyer, other, address } = await fixture(edition);
      await nft.closeMinting();
      const deadline = await time.latest() + 3600;
      await market.connect(buyer).makeOffer(address, 1, 1, usdc("30"), deadline, { value: usdc("30") });
      await expect(market.connect(other).cancelOffer(1)).to.be.revertedWithCustomError(market, "NotOwner");
      await market.connect(buyer).cancelOffer(1);
      expect(await market.pendingReturns(buyer.address)).to.equal(usdc("30"));
      await market.connect(buyer).makeOffer(address, 1, 1, usdc("40"), deadline, { value: usdc("40") });
      await time.increaseTo(deadline);
      await expect(market.acceptOffer(2)).to.be.revertedWithCustomError(market, "Unavailable");
      await market.connect(other).cancelOffer(2);
      expect(await market.pendingReturns(buyer.address)).to.equal(usdc("70"));
      expect(await market.pendingPlatformFees()).to.equal(0);
      await expect(market.connect(buyer).withdraw(buyer.address)).to.changeEtherBalance(ethers, buyer, usdc("70"));
    });

    it(`${standard}: validates quantities, ownership, prices, expiry and duplicate listings`, async function () {
      const { nft, market, seller, buyer, other, address } = await fixture(edition);
      await nft.closeMinting();
      await expect(market.connect(other).listNft(address, 1, 1, 1)).to.be.revertedWithCustomError(market, "NotOwner");
      await expect(market.connect(seller).listNft(address, 1, 0, 1)).to.be.revertedWithCustomError(market, "InvalidAmount");
      await expect(market.connect(seller).listNft(address, 1, 1, 0)).to.be.revertedWithCustomError(market, "InvalidAmount");
      await market.connect(seller).listNft(address, 1, 1, 1);
      await expect(market.connect(seller).listNft(address, 1, 1, 1)).to.be.revertedWithCustomError(market, "Unavailable");
      await expect(market.connect(other).updateListing(1, 2)).to.be.revertedWithCustomError(market, "NotOwner");
      await market.connect(seller).cancelListing(1);
      await market.connect(seller).listNft(address, 1, 1, 2);
      expect((await market.collectionCounts(address)).listingCount).to.equal(2);
      expect((await market.collectionListings(address, 1, 100)).length).to.equal(1);
      expect((await market.collectionListings(address, 5, 100)).length).to.equal(0);
      await expect(market.connect(buyer).makeOffer(address, 1, 1, 1, await time.latest() - 1, { value: 1 })).to.be.revertedWithCustomError(market, "InvalidAmount");
      await expect(market.connect(buyer).makeOffer(address, 1, 1, 1, await time.latest() + 40 * 86400, { value: 1 })).to.be.revertedWithCustomError(market, "InvalidAmount");
      await expect(market.connect(buyer).makeOffer(address, 1, 1, 1, await time.latest() + 100, { value: 2 })).to.be.revertedWithCustomError(market, "IncorrectPayment");
    });
  }
  it("rejects soulbound trading after mint closure", async function () {
    const { nft, market, seller, buyer, address } = await fixture(false, true);
    await nft.closeMinting();
    await expect(market.connect(seller).listNft(address, 1, 1, 1)).to.be.revertedWithCustomError(market, "UnsupportedNFT");
    await expect(market.connect(buyer).makeOffer(address, 1, 1, 1, await time.latest() + 100, { value: 1 })).to.be.revertedWithCustomError(market, "UnsupportedNFT");
  });
});
