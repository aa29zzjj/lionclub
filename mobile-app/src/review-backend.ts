export type MobileBackendBinding = { backendId: "primary" | "review"; origin: string };

export const isolatedReviewerEmail = "reviewer@lionclubs-review.example.test";
export const isolatedReviewPeerEmail = "peer@lionclubs-review.example.test";

export function isIsolatedReviewer(email: string) {
  const normalized = email.trim().toLowerCase();
  return normalized === isolatedReviewerEmail || normalized === isolatedReviewPeerEmail;
}

function canonicalOrigin(value: string) {
  if (typeof value !== "string" || !value || value.trim() !== value) {
    throw new Error("MOBILE_BACKEND_ORIGIN_INVALID");
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error("MOBILE_BACKEND_ORIGIN_INVALID");
  }
  // URL otherwise silently normalizes credentials, whitespace, default ports,
  // case and path separators. Only the canonical serialized origin is allowed.
  if (url.protocol !== "https:" || url.username || url.password || value !== url.origin) {
    throw new Error("MOBILE_BACKEND_ORIGIN_INVALID");
  }
  return url.origin;
}

/** Build configuration is the only source of destinations, never a token payload. */
export function backendForId(primary: string, review: string, id: "primary" | "review"): MobileBackendBinding {
  if (id !== "primary" && id !== "review") throw new Error("MOBILE_BACKEND_BINDING_INVALID");
  const primaryOrigin = canonicalOrigin(primary);
  const reviewOrigin = review === "" ? "" : canonicalOrigin(review);
  if (reviewOrigin === primaryOrigin) throw new Error("ISOLATED_REVIEW_BACKEND_NOT_DISTINCT");
  if (id === "primary") return { backendId: "primary", origin: primaryOrigin };
  if (!reviewOrigin) throw new Error("ISOLATED_REVIEW_BACKEND_UNCONFIGURED");
  return { backendId: "review", origin: reviewOrigin };
}

/** Select a destination only for an explicit login, before any session exists. */
export function backendForLogin(primary: string, review: string, email: string): MobileBackendBinding {
  const isolated = isIsolatedReviewer(email);
  if (!isolated && email.trim().toLowerCase().endsWith("@lionclubs-review.example.test")) {
    throw new Error("ISOLATED_REVIEW_ACTOR_UNSUPPORTED");
  }
  return backendForId(primary, review, isolated ? "review" : "primary");
}

/** Validate persisted routing metadata against this build; this does not authenticate it. */
export function resolveSessionBackend(primary: string, review: string, binding: MobileBackendBinding): string {
  if (!binding || typeof binding !== "object" || Array.isArray(binding)
    || (binding.backendId !== "primary" && binding.backendId !== "review")
    || typeof binding.origin !== "string") {
    throw new Error("MOBILE_BACKEND_BINDING_INVALID");
  }
  const expected = backendForId(primary, review, binding.backendId);
  if (binding.origin !== expected.origin) throw new Error("MOBILE_BACKEND_BINDING_MISMATCH");
  return expected.origin;
}
