import type { NextFunction, Request, Response } from "express";
import { logger } from "./logger";

/**
 * Returns structured JSON errors for `/api` body-parser and middleware errors
 * so clients never receive Express's default HTML error page (such as 413
 * Payload Too Large).
 */
export function apiErrorHandler(err: unknown, _req: Request, res: Response, next: NextFunction): void {
  if (res.headersSent) {
    next(err);
    return;
  }
  const errObj = typeof err === "object" && err !== null ? (err as Record<string, unknown>) : null;
  const status =
    typeof errObj?.status === "number"
      ? errObj.status
      : typeof errObj?.statusCode === "number"
        ? errObj.statusCode
        : 500;
  const type = typeof errObj?.type === "string" ? errObj.type : undefined;

  if (status === 413 || type === "entity.too.large") {
    res.status(413).json({
      error: "Article payload is too large. Upload images via the image uploader instead of embedding them directly.",
    });
    return;
  }
  if (status === 400 && type === "entity.parse.failed") {
    res.status(400).json({ error: "Invalid JSON request body." });
    return;
  }
  logger.error({ err }, "Unhandled API error");
  res.status(status >= 400 && status < 600 ? status : 500).json({
    error: status >= 400 && status < 500 ? "Invalid request." : "Internal server error.",
  });
}
