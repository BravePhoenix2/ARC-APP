import { savedImageScreening, screenImage, type ImageScreeningReport } from "@/lib/imageScreening";
import { AI_IMAGE_THRESHOLD } from "@/lib/aiArtworkPolicy";

export type ArtworkScreeningReport = ImageScreeningReport & {
  provider: {
    name: "sightengine";
    status: "COMPLETED" | "NOT_CONFIGURED" | "ERROR";
    score?: number;
  };
};

export function savedArtworkScreening(value: unknown): ArtworkScreeningReport | undefined {
  const local = savedImageScreening(value);
  if (!local) return;
  const provider = (value as ArtworkScreeningReport).provider;
  if (provider?.name !== "sightengine" || !["COMPLETED", "NOT_CONFIGURED", "ERROR"].includes(provider.status)) return;
  if (provider.status === "COMPLETED" && (typeof provider.score !== "number" || !Number.isFinite(provider.score) || provider.score < 0 || provider.score > 1)) return;
  return { ...local, provider: { name: "sightengine", status: provider.status, ...(provider.status === "COMPLETED" ? { score: provider.score } : {}) } };
}

/** Analyze uploads or send an external image URL to the provider, never fetch it on the app server. */
export async function screenArtwork(data: Uint8Array | string, mimeType: string, originalMetadata?: ImageScreeningReport): Promise<ArtworkScreeningReport> {
  // Public bytes have been stripped of metadata. Preserve the report captured
  // from the original upload so stripping cannot clear a generation flag.
  const local: ImageScreeningReport = originalMetadata ?? (typeof data === "string"
    ? { version: 1, status: "REVIEW_REQUIRED", signals: [], summary: "No generation metadata is available for this linked image. Human review required.", checkedAt: new Date().toISOString() }
    : screenImage(data, mimeType));
  const apiUser = process.env.SIGHTENGINE_API_USER;
  const apiSecret = process.env.SIGHTENGINE_API_SECRET;
  if (process.env.ARTIQ_AI_PIXEL_SCREENING !== "true" || !apiUser || !apiSecret) {
    return { ...local, provider: { name: "sightengine", status: "NOT_CONFIGURED" } };
  }
  try {
    const form = new FormData();
    if (typeof data === "string") {
      const url = new URL(data);
      if (url.protocol !== "https:" || url.username || url.password) throw new Error("INVALID_IMAGE_URL");
      form.set("url", url.href);
    } else form.set("media", new Blob([new Uint8Array(data)], { type: mimeType }), "artwork");
    form.set("models", "genai");
    form.set("api_user", apiUser);
    form.set("api_secret", apiSecret);
    const response = await fetch("https://api.sightengine.com/1.0/check.json", {
      method: "POST", body: form, cache: "no-store", redirect: "error", signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) throw new Error("SCREENING_UNAVAILABLE");
    const body = await response.json();
    const score: unknown = body?.type?.ai_generated;
    if (body?.status !== "success" || typeof score !== "number" || !Number.isFinite(score) || score < 0 || score > 1) throw new Error("INVALID_SCREENING_RESULT");
    const flagged = score >= AI_IMAGE_THRESHOLD;
    return {
      ...local,
      status: flagged || local.status === "FLAGGED" ? "FLAGGED" : "REVIEW_REQUIRED",
      signals: [...local.signals.filter((signal) => signal.code !== "PIXEL_MODEL_FLAG"), ...(flagged ? [{ code: "PIXEL_MODEL_FLAG", label: "Pixel model indicates probable AI-generated content." }] : [])],
      summary: flagged ? "Probable AI-generated content detected. NFTs receive an AI badge; ART BAZZAR submissions are declined. Detection can make mistakes." : local.summary,
      provider: { name: "sightengine", status: "COMPLETED", score },
    };
  } catch {
    // Do not expose provider responses, credentials, or a fabricated confidence.
    return { ...local, summary: local.status === "FLAGGED" ? local.summary : "Pixel screening was unavailable. Human review is required.", provider: { name: "sightengine", status: "ERROR" } };
  }
}
