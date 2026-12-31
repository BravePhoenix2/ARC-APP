// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC165} from "@openzeppelin/contracts/utils/introspection/IERC165.sol";
import {IERC721} from "@openzeppelin/contracts/token/ERC721/IERC721.sol";
import {IERC1155} from "@openzeppelin/contracts/token/ERC1155/IERC1155.sol";
import {IERC2981} from "@openzeppelin/contracts/interfaces/IERC2981.sol";
import {ArticPlatformFees} from "./ArticPlatformFees.sol";

interface IArticTradingCollection {
    function mintClosed() external view returns (bool);
    function totalMinted() external view returns (uint256);
    function maxSupply() external view returns (uint256);
}
interface IArticTradingLock {
    function locked(uint256 tokenId) external view returns (bool);
}

/// @notice Native-USDC resale listings and funded offers after a collection's mint ends.
/// Tokens remain in the seller's wallet until a sale; offer payments are escrowed.
contract ArticNftMarket is ArticPlatformFees {
    struct Listing {
        uint256 id;
        address nft;
        uint256 tokenId;
        address seller;
        uint256 quantity;
        uint256 unitPrice;
        bool active;
    }
    struct Offer {
        uint256 id;
        address nft;
        uint256 tokenId;
        address buyer;
        uint256 quantity;
        uint256 unitPrice;
        uint64 expiresAt;
        bool active;
    }
    struct Sale {
        uint256 tokenId;
        address seller;
        address buyer;
        uint256 quantity;
        uint256 unitPrice;
        uint64 soldAt;
    }
    uint256 public nextListingId = 1;
    uint256 public nextOfferId = 1;
    mapping(uint256 => Listing) public listings;
    mapping(uint256 => Offer) public offers;
    mapping(address => uint256[]) private _listingIds;
    mapping(address => uint256[]) private _offerIds;
    mapping(address => Sale[]) private _sales;
    mapping(address => mapping(uint256 => mapping(address => uint256))) public sellerListing;
    mapping(address => uint256) public pendingReturns;
    mapping(address => uint256) public totalVolume;

    event NftListed(uint256 indexed listingId, address indexed nft, uint256 indexed tokenId, address seller, uint256 quantity, uint256 unitPrice);
    event ListingCancelled(uint256 indexed listingId);
    event ListingPriceUpdated(uint256 indexed listingId, uint256 unitPrice);
    event OfferMade(uint256 indexed offerId, address indexed nft, uint256 indexed tokenId, address buyer, uint256 quantity, uint256 unitPrice, uint64 expiresAt);
    event OfferCancelled(uint256 indexed offerId);
    event NftSold(address indexed nft, uint256 indexed tokenId, address indexed buyer, address seller, uint256 quantity, uint256 unitPrice);
    event Withdrawal(address indexed account, address indexed receiver, uint256 amount);
    error TradingNotOpen();
    error UnsupportedNFT();
    error InvalidAmount();
    error NotOwner();
    error NotApproved();
    error Unavailable();
    error IncorrectPayment();
    error SelfTrade();
    error PayoutFailed();

    constructor(address recipient, uint256 feeBps) ArticPlatformFees(recipient, feeBps) {}

    function tradingOpen(address nft) public view returns (bool) {
        if (nft.code.length == 0) return false;
        try IArticTradingCollection(nft).mintClosed() returns (bool closed) { if (closed) return true; } catch {}
        try IArticTradingCollection(nft).totalMinted() returns (uint256 count) {
            try IArticTradingCollection(nft).maxSupply() returns (uint256 supply) { return supply > 0 && count >= supply; } catch {}
        } catch {}
        return false;
    }

    function listNft(address nft, uint256 tokenId, uint256 quantity, uint256 unitPrice) external nonReentrant returns (uint256 id) {
        _open(nft);
        if (unitPrice == 0 || quantity == 0) revert InvalidAmount();
        _seller(nft, tokenId, msg.sender, quantity);
        if (sellerListing[nft][tokenId][msg.sender] != 0) revert Unavailable();
        id = nextListingId++;
        listings[id] = Listing(id, nft, tokenId, msg.sender, quantity, unitPrice, true);
        sellerListing[nft][tokenId][msg.sender] = id;
        _listingIds[nft].push(id);
        emit NftListed(id, nft, tokenId, msg.sender, quantity, unitPrice);
    }

    function updateListing(uint256 id, uint256 unitPrice) external nonReentrant {
        Listing storage listing = listings[id];
        if (!listing.active) revert Unavailable();
        if (listing.seller != msg.sender) revert NotOwner();
        if (unitPrice == 0) revert InvalidAmount();
        _seller(listing.nft, listing.tokenId, msg.sender, listing.quantity);
        listing.unitPrice = unitPrice;
        emit ListingPriceUpdated(id, unitPrice);
    }

    function cancelListing(uint256 id) external nonReentrant {
        Listing storage listing = listings[id];
        if (!listing.active) revert Unavailable();
        if (listing.seller != msg.sender) revert NotOwner();
        _delist(id);
    }

    function buyNft(uint256 id) external payable nonReentrant {
        Listing memory listing = listings[id];
        if (!listing.active) revert Unavailable();
        _open(listing.nft);
        if (listing.seller == msg.sender) revert SelfTrade();
        if (msg.value != listing.unitPrice * listing.quantity) revert IncorrectPayment();
        _seller(listing.nft, listing.tokenId, listing.seller, listing.quantity);
        _delist(id);
        _sell(listing.nft, listing.tokenId, listing.seller, msg.sender, listing.quantity, listing.unitPrice);
    }

    function makeOffer(address nft, uint256 tokenId, uint256 quantity, uint256 unitPrice, uint64 expiresAt) external payable nonReentrant returns (uint256 id) {
        _open(nft);
        bool edition = _edition(nft);
        if (!edition) _transferable(nft, tokenId);
        if (quantity == 0 || unitPrice == 0 || (!edition && quantity != 1) || expiresAt <= block.timestamp || expiresAt > block.timestamp + 30 days) revert InvalidAmount();
        if (msg.value != quantity * unitPrice) revert IncorrectPayment();
        if (!edition && IERC721(nft).ownerOf(tokenId) == msg.sender) revert SelfTrade();
        id = nextOfferId++;
        offers[id] = Offer(id, nft, tokenId, msg.sender, quantity, unitPrice, expiresAt, true);
        _offerIds[nft].push(id);
        emit OfferMade(id, nft, tokenId, msg.sender, quantity, unitPrice, expiresAt);
    }

    function cancelOffer(uint256 id) external nonReentrant {
        Offer storage offer = offers[id];
        if (!offer.active) revert Unavailable();
        if (offer.buyer != msg.sender && block.timestamp < offer.expiresAt) revert NotOwner();
        offer.active = false;
        pendingReturns[offer.buyer] += offer.quantity * offer.unitPrice;
        emit OfferCancelled(id);
    }

    function acceptOffer(uint256 id) external nonReentrant {
        Offer memory offer = offers[id];
        if (!offer.active || block.timestamp >= offer.expiresAt) revert Unavailable();
        if (offer.buyer == msg.sender) revert SelfTrade();
        _open(offer.nft);
        _seller(offer.nft, offer.tokenId, msg.sender, offer.quantity);
        offers[id].active = false;
        uint256 listingId = sellerListing[offer.nft][offer.tokenId][msg.sender];
        if (listingId != 0) _delist(listingId);
        _sell(offer.nft, offer.tokenId, msg.sender, offer.buyer, offer.quantity, offer.unitPrice);
    }

    function withdraw(address payable receiver) external nonReentrant {
        if (receiver == address(0)) revert PayoutFailed();
        uint256 amount = pendingReturns[msg.sender];
        if (amount == 0) revert InvalidAmount();
        pendingReturns[msg.sender] = 0;
        (bool success,) = receiver.call{value: amount}("");
        if (!success) revert PayoutFailed();
        emit Withdrawal(msg.sender, receiver, amount);
    }

    function collectionCounts(address nft) external view returns (uint256 listingCount, uint256 offerCount, uint256 saleCount) {
        return (_listingIds[nft].length, _offerIds[nft].length, _sales[nft].length);
    }
    function canSell(address nft, uint256 tokenId, address seller, uint256 quantity) external view returns (bool) {
        if (quantity == 0) return false;
        _seller(nft, tokenId, seller, quantity);
        return true;
    }
    function listingAvailable(uint256 id) external view returns (bool) {
        Listing memory listing = listings[id];
        if (!listing.active || !tradingOpen(listing.nft)) return false;
        try this.canSell(listing.nft, listing.tokenId, listing.seller, listing.quantity) returns (bool ready) { return ready; } catch { return false; }
    }
    function collectionListings(address nft, uint256 offset, uint256 limit) external view returns (Listing[] memory rows) {
        uint256 count = _page(_listingIds[nft].length, offset, limit);
        rows = new Listing[](count);
        for (uint256 i; i < count; i++) rows[i] = listings[_listingIds[nft][offset + i]];
    }
    function collectionOffers(address nft, uint256 offset, uint256 limit) external view returns (Offer[] memory rows) {
        uint256 count = _page(_offerIds[nft].length, offset, limit);
        rows = new Offer[](count);
        for (uint256 i; i < count; i++) rows[i] = offers[_offerIds[nft][offset + i]];
    }
    function collectionSales(address nft, uint256 offset, uint256 limit) external view returns (Sale[] memory rows) {
        uint256 count = _page(_sales[nft].length, offset, limit);
        rows = new Sale[](count);
        for (uint256 i; i < count; i++) rows[i] = _sales[nft][offset + i];
    }
    function _page(uint256 length, uint256 offset, uint256 limit) private pure returns (uint256) {
        if (offset >= length) return 0;
        if (limit > 100) limit = 100;
        return limit < length - offset ? limit : length - offset;
    }
    function _open(address nft) private view { if (!tradingOpen(nft)) revert TradingNotOpen(); }
    function _edition(address nft) private view returns (bool) {
        if (IERC165(nft).supportsInterface(type(IERC1155).interfaceId)) return true;
        if (!IERC165(nft).supportsInterface(type(IERC721).interfaceId)) revert UnsupportedNFT();
        return false;
    }
    function _seller(address nft, uint256 tokenId, address seller, uint256 quantity) private view {
        if (_edition(nft)) {
            if (IERC1155(nft).balanceOf(seller, tokenId) < quantity) revert NotOwner();
            if (!IERC1155(nft).isApprovedForAll(seller, address(this))) revert NotApproved();
        } else {
            _transferable(nft, tokenId);
            if (quantity != 1 || IERC721(nft).ownerOf(tokenId) != seller) revert NotOwner();
            if (IERC721(nft).getApproved(tokenId) != address(this) && !IERC721(nft).isApprovedForAll(seller, address(this))) revert NotApproved();
        }
    }
    function _transferable(address nft, uint256 tokenId) private view {
        if (IERC165(nft).supportsInterface(0xb45a3c0e)) {
            try IArticTradingLock(nft).locked(tokenId) returns (bool locked) {
                if (locked) revert UnsupportedNFT();
            } catch { revert UnsupportedNFT(); }
        }
    }
    function _delist(uint256 id) private {
        Listing storage listing = listings[id];
        listing.active = false;
        delete sellerListing[listing.nft][listing.tokenId][listing.seller];
        emit ListingCancelled(id);
    }
    function _sell(address nft, uint256 tokenId, address seller, address buyer, uint256 quantity, uint256 unitPrice) private {
        uint256 gross = quantity * unitPrice;
        uint256 fee = _platformFee(gross);
        uint256 net = gross - fee;
        try IERC2981(nft).royaltyInfo{gas: 30_000}(tokenId, gross) returns (address recipient, uint256 royalty) {
            if (recipient != address(0) && royalty <= net) { pendingReturns[recipient] += royalty; net -= royalty; }
        } catch {}
        pendingReturns[seller] += net;
        _accruePlatformFee(fee);
        totalVolume[nft] += gross;
        _sales[nft].push(Sale(tokenId, seller, buyer, quantity, unitPrice, uint64(block.timestamp)));
        if (_edition(nft)) IERC1155(nft).safeTransferFrom(seller, buyer, tokenId, quantity, "");
        else IERC721(nft).safeTransferFrom(seller, buyer, tokenId);
        emit NftSold(nft, tokenId, buyer, seller, quantity, unitPrice);
    }
}
