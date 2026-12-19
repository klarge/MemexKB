export const ALLOWED_ARTICLE_IMAGE_MIME_TYPES = new Set([
  "image/jpeg",
  "image/png",
  "image/gif",
  "image/webp",
]);

export const MAX_ARTICLE_IMAGE_BYTES = 10 * 1024 * 1024;

const MIME_EXTENSIONS: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/gif": "gif",
  "image/webp": "webp",
};

export function validateArticleImageFile(file: File): string | null {
  if (!ALLOWED_ARTICLE_IMAGE_MIME_TYPES.has(file.type)) {
    return "Choose a JPEG, PNG, GIF, or WebP image.";
  }
  if (file.size > MAX_ARTICLE_IMAGE_BYTES) {
    return "Image must be 10 MB or smaller.";
  }
  return null;
}

export async function uploadArticleImage(file: File): Promise<string> {
  const validationError = validateArticleImageFile(file);
  if (validationError) throw new Error(validationError);

  const form = new FormData();
  form.append("file", file);
  const response = await fetch("/api/articles/images", {
    method: "POST",
    credentials: "include",
    body: form,
  });
  const result = await response.json().catch(() => null) as { url?: string; error?: string } | null;
  if (!response.ok || typeof result?.url !== "string" || !result.url) {
    throw new Error(result?.error || "Could not upload image.");
  }
  return result.url;
}

/**
 * Decodes a base64 `data:image/...` URI into a File suitable for multipart upload.
 * Uses linear-time string parsing rather than complex regexes to avoid backtracking.
 */
export function dataImageUriToFile(dataUri: string, index: number): File | null {
  if (!dataUri.startsWith("data:")) return null;
  const commaIndex = dataUri.indexOf(",");
  if (commaIndex === -1) return null;

  const header = dataUri.slice(5, commaIndex).toLowerCase();
  if (!header.endsWith(";base64")) return null;

  let mime = header.slice(0, -";base64".length).trim();
  if (mime === "image/jpg") mime = "image/jpeg";
  if (!ALLOWED_ARTICLE_IMAGE_MIME_TYPES.has(mime)) return null;

  const base64 = dataUri.slice(commaIndex + 1).replace(/\s+/g, "");
  if (!base64) return null;

  let binary: string;
  try {
    binary = atob(base64);
  } catch {
    return null;
  }

  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  const ext = MIME_EXTENSIONS[mime] ?? "png";
  return new File([bytes], `pasted-image-${index + 1}.${ext}`, { type: mime });
}

/**
 * Finds all distinct `data:image/...` values inside `src="..."` or `data-image="..."`
 * attributes using linear-time scanning.
 */
export function extractInlineDataImageUris(html: string): string[] {
  if (!html.includes("data:image/")) return [];
  const found = new Set<string>();
  const prefixes = ['src="data:image/', "src='data:image/", 'data-image="data:image/', "data-image='data:image/"];

  for (const prefix of prefixes) {
    const quote = prefix.includes('"') ? '"' : "'";
    const valueOffset = prefix.indexOf(quote) + 1;
    let searchFrom = 0;
    while (searchFrom < html.length) {
      const matchIndex = html.indexOf(prefix, searchFrom);
      if (matchIndex === -1) break;
      const valueStart = matchIndex + valueOffset;
      const valueEnd = html.indexOf(quote, valueStart);
      if (valueEnd === -1) break;
      found.add(html.slice(valueStart, valueEnd));
      searchFrom = valueEnd + 1;
    }
  }

  return Array.from(found);
}

/**
 * Uploads any inline `data:image/...` URIs present in article HTML to `/api/articles/images`
 * and returns both the rewritten HTML and the URI -> URL map so live editor nodes can be
 * updated without resetting the cursor.
 */
export async function uploadInlineDataImages(
  html: string,
  uploader: (file: File) => Promise<string> = uploadArticleImage,
): Promise<{ html: string; replacements: Map<string, string> }> {
  const uris = extractInlineDataImageUris(html);
  const replacements = new Map<string, string>();
  if (uris.length === 0) return { html, replacements };

  let nextHtml = html;
  for (let i = 0; i < uris.length; i++) {
    const uri = uris[i];
    const file = dataImageUriToFile(uri, i);
    if (!file) continue;
    const url = await uploader(file);
    replacements.set(uri, url);
    nextHtml = nextHtml.split(uri).join(url);
  }

  return { html: nextHtml, replacements };
}
