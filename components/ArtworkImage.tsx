"use client";

import Image, { type ImageProps } from "next/image";
import { useImageRetry } from "@/hooks/useImageRetry";

type Props = Omit<ImageProps, "src"> & { src: string };

/** Artwork APIs need the browser's request context; do not route them through /_next/image. */
export default function ArtworkImage({ src, alt, onError, onLoad, ...props }: Props) {
  const image = useImageRetry(src);
  if (image.failed) return <span role={alt ? "img" : undefined} aria-label={alt ? `${alt}: image temporarily unavailable` : undefined} className={`${props.fill ? "absolute inset-0" : "inline-flex h-full w-full"} flex items-center justify-center bg-[var(--chip-bg)] p-3 text-center text-xs text-[var(--muted-text)]`}>{image.retrying ? "Loading artwork…" : "Image temporarily unavailable"}</span>;
  return <Image {...props} key={image.imageKey} src={image.src} alt={alt} unoptimized onError={(event) => { image.onError(); onError?.(event); }} onLoad={(event) => { image.onLoad(); onLoad?.(event); }} />;
}
