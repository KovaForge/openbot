import type { X509Certificate } from "node:crypto";

export function checkSigningCertificate(
  cert: Pick<X509Certificate, "subject" | "ca" | "keyUsage" | "validFromDate" | "validToDate">,
): void;
