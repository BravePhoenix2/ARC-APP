/** Shared policy; only server-stored reports are used for publication decisions. */
export const AI_IMAGE_THRESHOLD = 0.8;
const generationSignals = new Set(["AI_SOURCE_TYPE_METADATA", "C2PA_GENERATION_METADATA", "DIFFUSION_PARAMETERS", "COMFYUI_WORKFLOW", "PIXEL_MODEL_FLAG"]);

export function hasAiCreationMethod(method: string | null | undefined) {
  return method === "AI_GENERATED" || method === "AI_ASSISTED";
}

export function hasAiImageSignals(value: unknown): boolean {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const report = value as { signals?: unknown; provider?: { name?: unknown; status?: unknown; score?: unknown } };
  if (Array.isArray(report.signals) && report.signals.some((signal) => signal && typeof signal === "object" && generationSignals.has(signal.code))) return true;
  const provider = report.provider;
  return provider?.name === "sightengine" && provider.status === "COMPLETED" && typeof provider.score === "number"
    && Number.isFinite(provider.score) && provider.score >= AI_IMAGE_THRESHOLD && provider.score <= 1;
}

export const artAiRejectionNote = "Automatically declined: image screening detected probable AI-generated content. ART BAZZAR accepts artwork made without generative AI. You can publish this work as an NFT with an AI badge. Detection can make mistakes; contact support with your creation evidence if you believe this result is incorrect.";
