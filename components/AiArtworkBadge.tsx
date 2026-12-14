import React from "react";
import { hasAiCreationMethod } from "@/lib/aiArtworkPolicy";

/** Place inside the artwork's positioned image container. */
export default function AiArtworkBadge({ creationMethod, className = "" }: { creationMethod?: string | null; className?: string }) {
  if (!hasAiCreationMethod(creationMethod)) return null;
  return <span aria-label="AI-generated or AI-assisted artwork" title="AI use was declared by the creator or indicated by automated image screening. Detection is not proof of authorship." className={`pointer-events-none absolute left-3 top-3 z-10 inline-flex items-center rounded-full border border-white/30 bg-[#362A67]/95 px-2.5 py-1 text-[10px] font-bold leading-none tracking-wider text-white shadow-sm backdrop-blur ${className}`}>AI</span>;
}
