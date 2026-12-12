import crypto from "node:crypto";
import type { Request } from "express";
import { env } from "../env.js";

export function verifyRazorpayWebhook(req: Request): boolean {
  const secret = env.RAZORPAY_WEBHOOK_SECRET;
  if (!secret) return false;

  const signature = req.header("x-razorpay-signature");
  if (!signature) return false;

  const body = (req as any).rawBody as Buffer | undefined;
  if (!body) return false;

  const expected = crypto.createHmac("sha256", secret).update(body).digest("hex");
  if (expected.length !== signature.length) return false;
  const sigBuffer = Buffer.from(signature, "utf8");
  const expBuffer = Buffer.from(expected, "utf8");
  if (sigBuffer.length !== expBuffer.length) return false;
  try {
    return crypto.timingSafeEqual(sigBuffer, expBuffer);
  } catch {
    return false;
  }
}

