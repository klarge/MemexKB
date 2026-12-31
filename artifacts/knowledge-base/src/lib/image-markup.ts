export type MarkupTool = "arrow" | "circle" | "square" | "blur" | "redact";
export type Point = { x: number; y: number };
export type MarkupShape = { tool: MarkupTool; from: Point; to: Point; color: string; width: number };
export type Rect = { x: number; y: number; w: number; h: number };
type Pixels = { data: Uint8ClampedArray; width: number; height: number };

export const isDestructive = (shapes: MarkupShape[]) =>
  shapes.some((shape) => shape.tool === "blur" || shape.tool === "redact");

/** Only images stored by this app can be replaced, so only they can be marked up. */
export function markupImageId(src: string): number | null {
  const match = /^\/api\/articles\/images\/([1-9]\d*)$/.exec(src);
  return match ? Number(match[1]) : null;
}

/** Keeps circles and squares regular when proportions are locked. */
export function constrain(from: Point, to: Point, width: number, height: number): Point {
  // Never larger than the room left in the drag direction, so no side is cut off.
  const size = Math.min(
    Math.max(Math.abs(to.x - from.x), Math.abs(to.y - from.y)),
    to.x < from.x ? from.x : width - from.x,
    to.y < from.y ? from.y : height - from.y,
  );
  return { x: from.x + Math.sign(to.x - from.x) * size, y: from.y + Math.sign(to.y - from.y) * size };
}

/** Whole-pixel area, rounded outwards so no original edge pixel survives. */
export function coveredRect(from: Point, to: Point, width: number, height: number): Rect {
  const x = Math.max(0, Math.floor(Math.min(from.x, to.x)));
  const y = Math.max(0, Math.floor(Math.min(from.y, to.y)));
  return {
    x, y,
    w: Math.max(0, Math.min(width, Math.ceil(Math.max(from.x, to.x))) - x),
    h: Math.max(0, Math.min(height, Math.ceil(Math.max(from.y, to.y))) - y),
  };
}

/**
 * Irreversible blur of a whole region buffer. Pixels are reduced to a few large
 * block averages and the output is interpolated from those averages only.
 */
export function blurPixels({ data, width, height }: Pixels): void {
  const block = Math.max(16, Math.ceil(Math.min(width, height) / 4), Math.ceil(Math.max(width, height) / 24));
  const cols = Math.ceil(width / block);
  const rows = Math.ceil(height / block);
  const sums = new Float64Array(cols * rows * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const cell = (Math.floor(y / block) * cols + Math.floor(x / block)) * 4;
      const i = (y * width + x) * 4;
      // Transparent pixels count as white, so hidden RGB values never leak in.
      const alpha = data[i + 3] / 255;
      for (let c = 0; c < 3; c++) sums[cell + c] += data[i + c] * alpha + 255 * (1 - alpha);
      sums[cell + 3]++;
    }
  }
  const average = (col: number, row: number, c: number) => {
    const cell = (row * cols + col) * 4;
    return sums[cell + c] / sums[cell + 3];
  };
  const axis = (position: number, count: number) => {
    const grid = Math.min(count - 1, Math.max(0, (position + 0.5) / block - 0.5));
    const low = Math.floor(grid);
    return [low, Math.min(count - 1, low + 1), grid - low] as const;
  };
  for (let y = 0; y < height; y++) {
    const [top, bottom, ty] = axis(y, rows);
    for (let x = 0; x < width; x++) {
      const [left, right, tx] = axis(x, cols);
      const i = (y * width + x) * 4;
      for (let c = 0; c < 3; c++) {
        const upper = average(left, top, c) * (1 - tx) + average(right, top, c) * tx;
        const lower = average(left, bottom, c) * (1 - tx) + average(right, bottom, c) * tx;
        data[i + c] = upper * (1 - ty) + lower * ty;
      }
      data[i + 3] = 255;
    }
  }
}

export function drawShape(ctx: CanvasRenderingContext2D, shape: MarkupShape): void {
  const { from, to, tool } = shape;
  if (tool === "blur" || tool === "redact") {
    const area = coveredRect(from, to, ctx.canvas.width, ctx.canvas.height);
    if (!area.w || !area.h) return;
    if (tool === "redact") {
      ctx.fillStyle = "#000000";
      ctx.fillRect(area.x, area.y, area.w, area.h);
    } else {
      const pixels = ctx.getImageData(area.x, area.y, area.w, area.h);
      blurPixels(pixels);
      ctx.putImageData(pixels, area.x, area.y);
    }
    return;
  }
  ctx.save();
  ctx.strokeStyle = ctx.fillStyle = shape.color;
  ctx.lineWidth = shape.width;
  ctx.lineCap = ctx.lineJoin = "round";
  ctx.beginPath();
  if (tool === "square") {
    ctx.strokeRect(Math.min(from.x, to.x), Math.min(from.y, to.y), Math.abs(to.x - from.x), Math.abs(to.y - from.y));
  } else if (tool === "circle") {
    ctx.ellipse((from.x + to.x) / 2, (from.y + to.y) / 2, Math.abs(to.x - from.x) / 2, Math.abs(to.y - from.y) / 2, 0, 0, Math.PI * 2);
    ctx.stroke();
  } else {
    const angle = Math.atan2(to.y - from.y, to.x - from.x);
    const head = Math.min(shape.width * 4, Math.hypot(to.x - from.x, to.y - from.y));
    ctx.moveTo(from.x, from.y);
    // Stop the shaft inside the head so its round cap does not blunt the tip.
    ctx.lineTo(to.x - Math.cos(angle) * head * 0.7, to.y - Math.sin(angle) * head * 0.7);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(to.x, to.y);
    for (const side of [-1, 1]) {
      ctx.lineTo(to.x - Math.cos(angle + side * Math.PI / 7) * head, to.y - Math.sin(angle + side * Math.PI / 7) * head);
    }
    ctx.closePath();
    ctx.fill();
  }
  ctx.restore();
}

const MAX_BYTES = 10 * 1024 * 1024;

async function encode(canvas: HTMLCanvasElement, sourceType: string): Promise<Blob> {
  const toBlob = (type: string) => new Promise<Blob>((resolve, reject) =>
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("Could not render the image."))), type, 0.92));
  let blob = await toBlob(sourceType === "image/jpeg" ? "image/jpeg" : "image/png");
  if (blob.size > MAX_BYTES) blob = await toBlob("image/jpeg");
  if (blob.size > MAX_BYTES) throw new Error("The marked-up image is larger than 10 MB.");
  return blob;
}

export async function loadImage(src: string): Promise<{ image: HTMLImageElement; type: string; release: () => void }> {
  const response = await fetch(src, { credentials: "include" });
  if (!response.ok) throw new Error("Could not load the image.");
  const blob = await response.blob();
  const objectUrl = URL.createObjectURL(blob);
  const image = new Image();
  image.src = objectUrl;
  await image.decode();
  return { image, type: blob.type, release: () => URL.revokeObjectURL(objectUrl) };
}

async function readJson<T>(response: Response): Promise<T> {
  const result = await response.json().catch(() => null) as (T & { error?: string }) | null;
  if (!response.ok || !result) throw new Error(result?.error || "Could not save the image.");
  return result;
}

/**
 * Saves the drawn canvas. When anything is blurred or redacted, each earlier
 * copy is re-rendered from its own pixels with only those areas hidden.
 */
export async function saveMarkup(src: string, canvas: HTMLCanvasElement, sourceType: string, shapes: MarkupShape[]) {
  const path = `/api/articles/images/${markupImageId(src)}`;
  const destructive = isDestructive(shapes);
  const form = new FormData();
  const append = (field: string, blob: Blob) => form.append(field, blob, blob.type === "image/jpeg" ? "markup.jpg" : "markup.png");
  form.append("mode", destructive ? "redact" : "annotate");
  append("file", await encode(canvas, sourceType));
  if (destructive) {
    const hidden = shapes.filter((shape) => shape.tool === "blur" || shape.tool === "redact");
    const { ids } = await readJson<{ ids: number[] }>(await fetch(`${path}/related`, { credentials: "include" }));
    for (const id of ids) {
      const copy = await loadImage(`/api/articles/images/${id}`);
      const target = document.createElement("canvas");
      target.width = copy.image.naturalWidth;
      target.height = copy.image.naturalHeight;
      const ctx = target.getContext("2d")!;
      ctx.drawImage(copy.image, 0, 0);
      for (const shape of hidden) drawShape(ctx, shape);
      append(`copy_${id}`, await encode(target, copy.type));
      copy.release();
    }
  }
  return readJson<{ url: string; replacedIds: number[] }>(
    await fetch(`${path}/markup`, { method: "POST", credentials: "include", body: form }));
}
