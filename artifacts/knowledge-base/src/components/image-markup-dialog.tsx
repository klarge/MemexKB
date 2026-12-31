import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowUpRight, Circle, Droplets, Loader2, Square, SquareSlash, Undo2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { constrain, drawShape, isDestructive, loadImage, saveMarkup, type MarkupShape, type MarkupTool, type Point } from "@/lib/image-markup";

const TOOLS = [
  { tool: "arrow", label: "Arrow", Icon: ArrowUpRight },
  { tool: "circle", label: "Circle", Icon: Circle },
  { tool: "square", label: "Square", Icon: Square },
  { tool: "blur", label: "Blur", Icon: Droplets },
  { tool: "redact", label: "Redact", Icon: SquareSlash },
] as const;
const COLORS = [
  ["#e11d48", "Red"], ["#f59e0b", "Amber"], ["#16a34a", "Green"],
  ["#2563eb", "Blue"], ["#000000", "Black"], ["#ffffff", "White"],
] as const;
const THICKNESS = [["Thin", 3], ["Medium", 6], ["Thick", 12], ["Extra thick", 20]] as const;

interface Props {
  /** Image being marked up; null keeps the dialog closed. */
  src: string | null;
  onClose: () => void;
  onSaved: (result: { src: string; url: string; replacedIds: number[] }) => void;
}

export function ImageMarkupDialog({ src, onClose, onSaved }: Props) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [canvasReady, setCanvasReady] = useState(false);
  // The dialog mounts its content late; a stable ref reports when the canvas exists.
  const attachCanvas = useCallback((node: HTMLCanvasElement | null) => {
    canvasRef.current = node;
    setCanvasReady(Boolean(node));
  }, []);
  const [source, setSource] = useState<{ image: HTMLImageElement; type: string } | null>(null);
  const [shapes, setShapes] = useState<MarkupShape[]>([]);
  const [draft, setDraft] = useState<MarkupShape | null>(null);
  const [tool, setTool] = useState<MarkupTool>("arrow");
  const [color, setColor] = useState<string>(COLORS[0][0]);
  const [thickness, setThickness] = useState<number>(THICKNESS[1][1]);
  const [locked, setLocked] = useState(true);
  const [confirming, setConfirming] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setSource(null);
    setShapes([]);
    setDraft(null);
    setConfirming(false);
    setError(null);
    if (!src) return;
    let cancelled = false;
    let release = () => {};
    loadImage(src).then((loaded) => {
      release = loaded.release;
      if (cancelled) release();
      else setSource(loaded);
    }).catch(() => { if (!cancelled) setError("Could not load the image."); });
    return () => {
      cancelled = true;
      release();
    };
  }, [src]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !source) return;
    const { naturalWidth, naturalHeight } = source.image;
    if (canvas.width !== naturalWidth || canvas.height !== naturalHeight) {
      canvas.width = naturalWidth;
      canvas.height = naturalHeight;
    }
    const ctx = canvas.getContext("2d")!;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(source.image, 0, 0);
    for (const shape of shapes) drawShape(ctx, shape);
    if (draft) drawShape(ctx, draft);
  }, [source, shapes, draft, canvasReady]);

  const point = (event: React.PointerEvent<HTMLCanvasElement>): Point => {
    const box = event.currentTarget.getBoundingClientRect();
    return {
      x: (event.clientX - box.left) * (event.currentTarget.width / box.width),
      y: (event.clientY - box.top) * (event.currentTarget.height / box.height),
    };
  };
  const extend = (shape: MarkupShape, to: Point): MarkupShape => ({
    ...shape, to: locked && (shape.tool === "circle" || shape.tool === "square") ? constrain(shape.from, to, canvasRef.current!.width, canvasRef.current!.height) : to,
  });
  const destructive = isDestructive(shapes);

  const save = async () => {
    const canvas = canvasRef.current;
    if (!canvas || !src) return;
    setSaving(true);
    setError(null);
    try {
      const result = await saveMarkup(src, canvas, source?.type ?? "image/png", shapes);
      onSaved({ src, ...result });
      onClose();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not save the image.");
      setConfirming(false);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={src !== null} onOpenChange={(open) => { if (!open && !saving) onClose(); }}>
      <DialogContent className="max-h-[95vh] max-w-5xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Mark up image</DialogTitle>
          <DialogDescription>Drag on the image to draw. Blur and redact permanently remove what they cover.</DialogDescription>
        </DialogHeader>

        <div className="flex flex-wrap items-center gap-2">
          {TOOLS.map(({ tool: value, label, Icon }) => (
            <Button key={value} type="button" size="sm" variant={tool === value ? "default" : "outline"} aria-pressed={tool === value} onClick={() => setTool(value)}>
              <Icon className="mr-1 h-4 w-4" aria-hidden="true" />{label}
            </Button>
          ))}
          <Button type="button" size="sm" variant="ghost" disabled={!shapes.length || saving} onClick={() => { setShapes(shapes.slice(0, -1)); setConfirming(false); }}>
            <Undo2 className="mr-1 h-4 w-4" aria-hidden="true" />Undo
          </Button>
        </div>

        {tool !== "blur" && tool !== "redact" && (
          <div className="flex flex-wrap items-center gap-3 text-sm">
            <div className="flex items-center gap-1" role="group" aria-label="Color">
              {COLORS.map(([value, label]) => (
                <button key={value} type="button" aria-label={label} title={label} aria-pressed={color === value} onClick={() => setColor(value)}
                  className={`h-6 w-6 rounded-full border ${color === value ? "ring-2 ring-primary ring-offset-2" : ""}`} style={{ backgroundColor: value }} />
              ))}
              <input type="color" aria-label="Custom color" value={color} onChange={(event) => setColor(event.target.value)} className="h-7 w-9 cursor-pointer bg-transparent" />
            </div>
            <label className="flex items-center gap-2">Thickness
              <select value={thickness} onChange={(event) => setThickness(Number(event.target.value))} className="rounded-md border bg-background px-2 py-1">
                {THICKNESS.map(([label, value]) => <option key={value} value={value}>{label}</option>)}
              </select>
            </label>
            {tool !== "arrow" && (
              <label className="flex items-center gap-2">
                <input type="checkbox" checked={locked} onChange={(event) => setLocked(event.target.checked)} />
                Keep {tool === "circle" ? "round" : "square"}
              </label>
            )}
          </div>
        )}

        <div className="flex min-h-48 items-center justify-center rounded-md border bg-muted/40 p-2">
          {!source && !error && <Loader2 className="h-6 w-6 animate-spin text-primary" />}
          <canvas
            ref={attachCanvas}
            aria-label="Image markup canvas"
            data-testid="canvas-image-markup"
            className={`max-h-[60vh] max-w-full cursor-crosshair touch-none ${source ? "" : "hidden"}`}
            onPointerDown={(event) => {
              if (saving || event.button !== 0) return;
              event.currentTarget.setPointerCapture(event.pointerId);
              // Thickness follows the image size so it looks the same on large screenshots.
              const scale = Math.max(1, Math.max(event.currentTarget.width, event.currentTarget.height) / 900);
              const from = point(event);
              setConfirming(false);
              setDraft({ tool, from, to: from, color, width: thickness * scale });
            }}
            onPointerMove={(event) => { if (draft) setDraft(extend(draft, point(event))); }}
            onPointerUp={(event) => {
              if (!draft) return;
              const shape = extend(draft, point(event));
              if (Math.hypot(shape.to.x - shape.from.x, shape.to.y - shape.from.y) > 3) setShapes([...shapes, shape]);
              setDraft(null);
            }}
            onPointerCancel={() => setDraft(null)}
          />
        </div>

        {error && <p className="text-sm text-destructive" role="alert">{error}</p>}
        {confirming && (
          <div className="rounded-md border border-destructive p-3 text-sm" role="alert">
            <p className="font-medium text-destructive">This cannot be undone.</p>
            <p>
              The hidden areas are removed now from this image and its earlier versions, including article history,
              even if you don't save the article. Downloaded exports and backups, unsynced offline devices,
              separately uploaded copies and Draw.IO diagrams are not changed.
            </p>
          </div>
        )}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" onClick={onClose} disabled={saving}>Cancel</Button>
          <Button type="button" variant={confirming ? "destructive" : "default"} disabled={!shapes.length || saving}
            onClick={() => { if (destructive && !confirming) setConfirming(true); else void save(); }} data-testid="button-save-markup">
            {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            {confirming ? "Permanently apply" : "Save image"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
