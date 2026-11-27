import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { createServer } from "node:https";
import type { Express } from "express";

/** Trust only this fixture's short-lived certificate in its isolated child
 * process. Never disable certificate verification to make HTTPS tests pass. */
export async function withTestHttps(
  run: (environment: { TEST_TLS_KEY_FILE: string; TEST_TLS_CERT_FILE: string; NODE_EXTRA_CA_CERTS: string }) => Promise<void>,
) {
  const directory = await mkdtemp(join(tmpdir(), "memex-https-test-"));
  const key = join(directory, "key.pem");
  const cert = join(directory, "cert.pem");
  try {
    await promisify(execFile)("openssl", [
      "req", "-x509", "-newkey", "rsa:2048", "-sha256", "-nodes",
      "-keyout", key, "-out", cert, "-days", "1", "-subj", "/CN=localhost",
      "-addext", "subjectAltName=DNS:localhost,IP:127.0.0.1",
    ], { timeout: 15_000 });
    await run({ TEST_TLS_KEY_FILE: key, TEST_TLS_CERT_FILE: cert, NODE_EXTRA_CA_CERTS: cert });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

export function createTestHttpsServer(app: Express) {
  const key = process.env.TEST_TLS_KEY_FILE;
  const cert = process.env.TEST_TLS_CERT_FILE;
  if (!key || !cert) throw new Error("Start this isolated runner through withTestHttps");
  return createServer({ key: readFileSync(key), cert: readFileSync(cert), minVersion: "TLSv1.2" }, app);
}
