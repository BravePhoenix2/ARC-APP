import { protectAccount, withAbuseProtection } from "@/lib/abuseProtection";
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { sameOrigin } from "@/lib/walletAuth";
import { getCreatorSession } from "@/lib/creatorSession";
import { parseSubmission, SubmissionValidationError } from "@/lib/submissionValidation";
import { savedArtworkScreening, screenArtwork, type ArtworkScreeningReport } from "@/lib/artworkScreening";
import { savedImageScreening } from "@/lib/imageScreening";
import { artAiRejectionNote, hasAiImageSignals } from "@/lib/aiArtworkPolicy";
import { loadUploadBytes } from "@/lib/uploadStorage";
import type { Prisma } from "@/lib/generated/prisma/client";
import { limitedJson } from "@/lib/requestBody";
import { publishSubmission } from "@/lib/publishSubmission";

export const dynamic = "force-dynamic";
const privateHeaders = { "Cache-Control": "private, no-store" };

async function handleGET(request: NextRequest) {
  const session = await getCreatorSession(request);
  if (!session) return NextResponse.json({ error: "Sign in with email or your wallet." }, { status: 401, headers: privateHeaders });
  const submissions = await prisma.submission.findMany({
    where: { creatorId: session.userId },
    orderBy: { createdAt: "desc" },
    take: 100,
  });
  return NextResponse.json({ submissions }, { headers: privateHeaders });
}

async function handlePOST(request: NextRequest) {
  if (!sameOrigin(request)) return NextResponse.json({ error: "Invalid request origin." }, { status: 403 });
  const session = await getCreatorSession(request);
  if (!session) return NextResponse.json({ error: "Sign in with email or your wallet before submitting." }, { status: 401 });
  const limited = await protectAccount("submission", session.userId, "submissions", request);
  if (limited) return limited;
  try {
    const input = parseSubmission(await limitedJson(request, 65_536));
    const { images, ...details } = input;
    // Only original art waits for human review. NFT setup is published directly
    // and its on-chain collection is created by the separate paid deployment.
    if (input.itemType === "WEB2_ART") {
      const pending = await prisma.submission.count({ where: { creatorId: session.userId, itemType: "WEB2_ART", status: "PENDING" } });
      if (pending >= 20) return NextResponse.json({ error: "You already have 20 applications awaiting review." }, { status: 429 });
    }
    const reports: ArtworkScreeningReport[] = [];
    const pixelRequired = process.env.ARTIQ_AI_PIXEL_SCREENING === "true";
    if (input.imageUrl.startsWith("/api/uploads/")) {
      const ids = (images.length ? images.map((image) => image.imageUrl) : [input.imageUrl]).map((url) => url.split("/").pop()!);
      const uploads = await prisma.uploadedImage.findMany({ where: { id: { in: ids }, OR: [{ ownerUserId: session.userId }, ...(session.walletAddress ? [{ ownerWallet: session.walletAddress }] : [])] }, select: { id: true, mimeType: true, screening: true } });
      if (uploads.length !== ids.length) return NextResponse.json({ error: images.length ? "Every series image must be uploaded by your account." : "Upload your artwork image again." }, { status: 400 });
      const pending = uploads.filter((image) => savedArtworkScreening(image.screening)?.provider.status !== "COMPLETED");
      // New folders are screened during upload. Bound retries for old/failed
      // scans instead of starting 100 external requests inside one submission.
      if (pixelRequired && pending.length > 2) return NextResponse.json({ error: "Some series images still need AI screening. Upload those images again before publishing.", code: "AI_SCREENING_REQUIRED" }, { status: 503, headers: privateHeaders });
      for (const image of uploads) {
        const cached = savedArtworkScreening(image.screening);
        const stored = cached?.provider.status === "COMPLETED" || (cached && !pixelRequired) ? null
          : await prisma.uploadedImage.findUniqueOrThrow({ where: { id: image.id } });
        const report = stored ? await screenArtwork(await loadUploadBytes(stored), image.mimeType, savedImageScreening(image.screening)) : cached!;
        if (report !== cached) await prisma.uploadedImage.update({ where: { id: image.id }, data: { screening: report } });
        reports.push(report);
      }
    } else reports.push(await screenArtwork(input.imageUrl, "image/jpeg"));
    const detectedAi = reports.some(hasAiImageSignals);
    const screening = reports.find(hasAiImageSignals) ?? reports[0];
    // A provider outage is never a clean result. ART BAZZAR may save a private
    // pending application; approval is blocked until screening is complete.
    if (input.itemType === "NFT" && pixelRequired && reports.some((report) => report.provider.status !== "COMPLETED")) {
      return NextResponse.json({ error: "AI screening is temporarily unavailable. Your images are saved; retry before publishing this collection.", code: "AI_SCREENING_UNAVAILABLE" }, { status: 503, headers: privateHeaders });
    }
    const declined = input.itemType === "WEB2_ART" && detectedAi;
    const creationMethod = detectedAi && input.itemType === "NFT" ? "AI_GENERATED" : details.creationMethod;
    const submission = await prisma.$transaction(async (tx) => {
      if (input.itemType === "WEB2_ART") {
        const pending = await tx.submission.count({ where: { creatorId: session.userId, itemType: "WEB2_ART", status: "PENDING" } });
        if (pending >= 20) throw new Error("PENDING_LIMIT");
      }
      const application = await tx.submission.create({
        data: { ...details, creationMethod, imageCount: images.length || 1, ...(images.length ? { collectionImages: { create: images.map((image, index) => ({ ...image, position: index + 1 })) } } : {}), ...(screening ? { screening: screening as Prisma.InputJsonValue } : {}), creatorId: session.userId, status: input.itemType === "NFT" ? "APPROVED" : declined ? "REJECTED" : "PENDING", ...(declined ? { reviewNote: artAiRejectionNote, reviewedBy: "system:ai-screening", reviewedAt: new Date() } : {}) },
        include: { collectionImages: { orderBy: { position: "asc" } } },
      });
      if (input.itemType === "NFT") await publishSubmission(tx, application);
      return tx.submission.findUniqueOrThrow({ where: { id: application.id } });
    });
    return NextResponse.json({ submission }, { status: 201, headers: privateHeaders });
  } catch (error) {
    if (error instanceof SubmissionValidationError) return NextResponse.json({ error: error.message }, { status: 400 });
    if (error instanceof SyntaxError) return NextResponse.json({ error: "Send valid application JSON and try again." }, { status: 400 });
    if (error instanceof Error && error.message === "BODY_TOO_LARGE") return NextResponse.json({ error: "Application is too large." }, { status: 413 });
    if (error instanceof Error && error.message === "PENDING_LIMIT") return NextResponse.json({ error: "You already have 20 applications awaiting review." }, { status: 429 });
    console.error("Application submission failed", error);
    return NextResponse.json({ error: "Couldn't save your application. Please try again." }, { status: 500 });
  }
}

export const GET = withAbuseProtection("GET submissions", "read", handleGET);
export const POST = withAbuseProtection("POST submissions", "submission", handlePOST);
