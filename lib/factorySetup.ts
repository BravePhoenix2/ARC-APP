import { encodeAbiParameters, type Hash } from "viem";
import { prisma } from "@/lib/prisma";
import { deploymentClient } from "@/lib/deploymentVerification";
import { getCollectionCreationFeeRecipient } from "@/lib/collectionCreationPayment";
import { readMintSurchargeBps, readPlatformFeeTerms } from "@/lib/platformFeeRead";
import { protocol } from "@/lib/protocol";
import { arcChain } from "@/lib/arcConfig";
import { InputValidationError } from "@/lib/inputValidation";
import artifacts from "@/lib/contracts/studio-deployments.json";

/** Bind an exact, wallet-deployed build to an undeployed collection, preserving treasury terms. */
export async function attachCollectionFactory(itemId: string, userId: string, wallet: string, hash: Hash) {
  const item = await prisma.item.findFirst({ where: { id: itemId, creatorId: userId, itemType: "NFT" } });
  if (!item) throw new InputValidationError("Collection not found for this creator.", 404);
  if (item.contractAddress) throw new InputValidationError("This collection has already been created.", 409);
  if (!protocol.factory || await deploymentClient.getChainId() !== arcChain.id) throw new InputValidationError("Factory setup requires Arc Testnet.", 503);
  const [terms, surcharge, receipt, transaction] = await Promise.all([
    readPlatformFeeTerms(deploymentClient, protocol.factory),
    readMintSurchargeBps(deploymentClient, protocol.factory),
    deploymentClient.getTransactionReceipt({ hash }), deploymentClient.getTransaction({ hash }),
  ]);
  const recipient = getCollectionCreationFeeRecipient();
  const args = encodeAbiParameters([{ type: "address" }, { type: "uint256" }, { type: "uint256" }], [recipient, terms.bps, surcharge]);
  const expected = artifacts.ArticStudioFactory.bytecode + args.slice(2);
  if (receipt.status !== "success" || !receipt.contractAddress || receipt.to !== null || transaction.to !== null ||
      receipt.from.toLowerCase() !== wallet.toLowerCase() || transaction.from.toLowerCase() !== wallet.toLowerCase() ||
      transaction.value !== BigInt(0) || transaction.input.toLowerCase() !== expected.toLowerCase()) {
    throw new InputValidationError("Use your successful setup transaction for the current collection controls and platform fee terms.");
  }
  if (item.deploymentFactory?.toLowerCase() === receipt.contractAddress.toLowerCase()) return receipt.contractAddress;
  const result = await prisma.item.updateMany({
    where: { id: itemId, creatorId: userId, contractAddress: null, updatedAt: item.updatedAt },
    data: { deploymentFactory: receipt.contractAddress, updatedAt: new Date(Math.max(Date.now(), item.updatedAt.getTime() + 1)) },
  });
  if (result.count !== 1) throw new InputValidationError("Collection settings changed. Refresh and verify the setup transaction again.", 409);
  return receipt.contractAddress;
}
