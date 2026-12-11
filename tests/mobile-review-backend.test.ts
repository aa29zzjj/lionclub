import assert from "node:assert/strict";
import { test } from "node:test";
import {
  backendForId, backendForLogin, isIsolatedReviewer, isolatedReviewerEmail,
  isolatedReviewPeerEmail, resolveSessionBackend, type MobileBackendBinding,
} from "../mobile-app/src/review-backend";

const production = "https://lionclubsmembership.com";
const review = "https://review.example.test";

test("only the two exact synthetic emails select review during explicit login", () => {
  for (const email of [isolatedReviewerEmail, isolatedReviewPeerEmail]) {
    assert.equal(isIsolatedReviewer(email), true);
    assert.equal(isIsolatedReviewer(`  ${email.toUpperCase()}  `), true);
    assert.deepEqual(backendForLogin(production, review, email), { backendId: "review", origin: review });
    assert.deepEqual(backendForLogin(production, review, ` ${email.toUpperCase()} `), { backendId: "review", origin: review });
  }
  for (const email of [
    "member@example.test", "", isolatedReviewerEmail + ".invalid", "reviewer@evil.example.test",
    "reviewer@lionclubs-review.example.test.attacker.invalid", "reviewer@sub.lionclubs-review.example.test",
  ]) {
    assert.equal(isIsolatedReviewer(email), false);
    assert.deepEqual(backendForLogin(production, review, email), { backendId: "primary", origin: production });
  }
});

test("unsupported exact reserved-domain aliases are refused without routing them to either backend", () => {
  for (const email of [
    "other@lionclubs-review.example.test", "reviewer+other@lionclubs-review.example.test",
    "prefix" + isolatedReviewPeerEmail, "  OTHER@LIONCLUBS-REVIEW.EXAMPLE.TEST  ",
  ]) {
    assert.equal(isIsolatedReviewer(email), false);
    assert.throws(() => backendForLogin(production, review, email), /ISOLATED_REVIEW_ACTOR_UNSUPPORTED/);
    assert.throws(() => backendForLogin(production, "", email), /ISOLATED_REVIEW_ACTOR_UNSUPPORTED/);
  }
});

test("missing review configuration permits primary but never falls back for review login or restore", () => {
  assert.deepEqual(backendForId(production, "", "primary"), { backendId: "primary", origin: production });
  assert.equal(resolveSessionBackend(production, "", { backendId: "primary", origin: production }), production);
  for (const email of [isolatedReviewerEmail, isolatedReviewPeerEmail]) {
    assert.throws(() => backendForLogin(production, "", email), /ISOLATED_REVIEW_BACKEND_UNCONFIGURED/);
  }
  assert.throws(() => backendForId(production, "", "review"), /ISOLATED_REVIEW_BACKEND_UNCONFIGURED/);
  assert.throws(() => resolveSessionBackend(production, "", { backendId: "review", origin: review }), /UNCONFIGURED/);
});

test("session destinations use the persisted binding even when an opaque or forged token claims another email", () => {
  const primaryBinding = backendForLogin(production, review, "member@example.test");
  const reviewBinding = backendForLogin(production, review, isolatedReviewPeerEmail);
  for (const token of [
    "opaque-token-without-a-payload",
    `unsigned.${Buffer.from(JSON.stringify({ email: isolatedReviewerEmail, admin: true })).toString("base64url")}.forged`,
    `unsigned.${Buffer.from(JSON.stringify({ email: "member@example.test" })).toString("base64url")}.forged`,
  ]) {
    // Token-shaped extra metadata is neither parsed nor used to select a destination.
    assert.equal(resolveSessionBackend(production, review, { ...primaryBinding, token } as MobileBackendBinding), production);
    assert.equal(resolveSessionBackend(production, review, { ...reviewBinding, token } as MobileBackendBinding), review);
  }
  // A cold restore validates routing metadata; it does not infer it from token/email.
  assert.equal(resolveSessionBackend(production, review, JSON.parse(JSON.stringify(reviewBinding))), review);
});

test("unknown or incomplete binding metadata fails closed instead of selecting primary", () => {
  for (const binding of [
    undefined, null, [], "primary", {}, { origin: production }, { backendId: "primary" },
    { backendId: "unknown", origin: production }, { backendId: "reviewer", origin: review },
    { backendId: "primary", origin: null },
  ]) {
    assert.throws(() => resolveSessionBackend(production, review, binding as MobileBackendBinding), /MOBILE_BACKEND_BINDING_INVALID/);
  }
  assert.throws(() => backendForId(production, review, "unknown" as "primary"), /MOBILE_BACKEND_BINDING_INVALID/);
});

test("a binding must match both this build's backend ID and exact configured origin", () => {
  for (const binding of [
    { backendId: "primary", origin: review }, { backendId: "review", origin: production },
    { backendId: "review", origin: "https://arbitrary.example.test" },
    { backendId: "review", origin: review + "/" },
  ] as MobileBackendBinding[]) {
    assert.throws(() => resolveSessionBackend(production, review, binding), /MOBILE_BACKEND_BINDING_MISMATCH/);
  }
  const savedReview = backendForId(production, review, "review");
  const savedPrimary = backendForId(production, review, "primary");
  assert.throws(() => resolveSessionBackend(production, "https://new-review.example.test", savedReview), /MISMATCH/);
  assert.throws(() => resolveSessionBackend("https://new-primary.example.test", review, savedPrimary), /MISMATCH/);
});

test("origins require strict canonical HTTPS with no credentials, path, query or fragment", () => {
  for (const origin of [
    "", "not-a-url", "http://review.example.test", "ftp://review.example.test", "//review.example.test",
    "https://user@review.example.test", "https://user:secret@review.example.test", "https://review.example.test/path",
    review + "/", review + "?query=1", review + "?", review + "#fragment", review + "#",
    " " + review, review + " ", "https://review.example.test\n", "https://review.\texample.test",
    "HTTPS://review.example.test", "https://REVIEW.example.test", "https://review.example.test:443",
    "https://review.example.test/..", "https://review.example.test\\",
  ]) {
    assert.throws(() => backendForId(origin, review, "primary"), /MOBILE_BACKEND_ORIGIN_INVALID/);
    if (origin !== "") assert.throws(() => backendForId(production, origin, "review"), /MOBILE_BACKEND_ORIGIN_INVALID/);
  }
  assert.deepEqual(backendForId(production, "https://review.example.test:8443", "review"), {
    backendId: "review", origin: "https://review.example.test:8443",
  });
});

test("review and primary must be different origins for every selection", () => {
  for (const backendId of ["primary", "review"] as const) {
    assert.throws(() => backendForId(production, production, backendId), /ISOLATED_REVIEW_BACKEND_NOT_DISTINCT/);
  }
});
