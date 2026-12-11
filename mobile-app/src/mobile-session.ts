/** Pure coordinator for one app-wide, backend-bound session. Storage is
 * injected; this module never sends requests or treats token claims as auth. */
import type { MobileBackendBinding } from "./review-backend";
export const MOBILE_ACCESS_TOKEN_KEY = "lionclubs.mobile.accessToken";
export const MOBILE_REFRESH_TOKEN_KEY = "lionclubs.mobile.refreshToken";
export const MOBILE_SESSION_KEY = "lionclubs.mobile.session.v1";
export type MobileTokenPair = { accessToken: string; refreshToken: string };
export type MobileSessionIdentity = MobileBackendBinding & { memberId: string };
export type MobileSessionRecord = MobileSessionIdentity & MobileTokenPair & { version: 1 };
export type MobileSessionSnapshot = {
  accessToken: string | null; refreshToken: string | null;
  binding: MobileBackendBinding | null; memberId: string | null; legacy: boolean;
};
export class MobileSessionRecordError extends Error {
  constructor() { super("MOBILE_SESSION_RECORD_INVALID"); }
}
export type MobileTokenStorage = {
  getItem(key: string): Promise<unknown>;
  setItem(key: string, value: string): Promise<void>;
  removeItem(key: string): Promise<void>;
};
export class MobileSessionChangedError extends Error {
  constructor() { super("MOBILE_SESSION_CHANGED"); }
}
export function mobileTokenPair(value: unknown): MobileTokenPair {
  const pair = value as Partial<MobileTokenPair> | null;
  if (!pair || Array.isArray(pair) || ![pair.accessToken, pair.refreshToken].every(token =>
    typeof token === "string" && token.length > 0 && token.length <= 16384 && !/[\s\u0000-\u001f\u007f]/.test(token))) {
    throw new Error("MOBILE_TOKEN_RESPONSE_INVALID");
  }
  return { accessToken: pair.accessToken!, refreshToken: pair.refreshToken! };
}

function sessionIdentity(value: MobileSessionIdentity): MobileSessionIdentity {
  if (!value || !["primary", "review"].includes(value.backendId)
    || typeof value.origin !== "string" || value.origin.length > 2048
    || typeof value.memberId !== "string" || !/^[A-Za-z0-9_-]{1,200}$/.test(value.memberId)) throw new MobileSessionRecordError();
  try {
    const url = new URL(value.origin);
    if (url.protocol !== "https:" || url.origin !== value.origin || url.username || url.password || url.pathname !== "/" || url.search || url.hash) throw Error();
  } catch { throw new MobileSessionRecordError(); }
  return { backendId: value.backendId, origin: value.origin, memberId: value.memberId };
}

function readRecord(raw: unknown): MobileSessionRecord | null {
  if (raw === null || raw === undefined) return null;
  try {
    if (typeof raw !== "string" || raw.length > 40_000) throw Error();
    const value = JSON.parse(raw);
    if (!value || typeof value !== "object" || Array.isArray(value) || value.version !== 1
      || Object.keys(value).sort().join(",") !== "accessToken,backendId,memberId,origin,refreshToken,version") throw Error();
    return { version: 1, ...sessionIdentity(value), ...mobileTokenPair(value) };
  } catch { throw new MobileSessionRecordError(); }
}

export function createMobileSessionCoordinator(storage: MobileTokenStorage, changedError: () => Error = () => new MobileSessionChangedError()) {
  let epoch = 0;
  // If the OS cannot confirm a mutation/clear, do not reuse a residual item
  // during this process. Only a successful explicit clear can lift this fence.
  let unconfirmed = false;
  let queue: Promise<void> = Promise.resolve();
  let refreshFlight: { epoch: number; promise: Promise<boolean> } | undefined;
  const capture = () => epoch;
  const isCurrent = (expected: number) => expected === epoch;
  const assertCurrent = (expected: number) => { if (!isCurrent(expected)) throw changedError(); };
  function beginChange(expected?: number) {
    if (expected !== undefined) assertCurrent(expected);
    epoch++; refreshFlight = undefined; return epoch;
  }
  function exclusive<T>(expected: number, work: (check: () => void) => Promise<T>): Promise<T> {
    const result = queue.catch(() => {}).then(async () => {
      const check = () => assertCurrent(expected);
      check(); const value = await work(check); check(); return value;
    });
    // Both successful and failed native operations must settle before another
    // account touches either key. Never release this queue via Promise.all's
    // early rejection while a sibling native write/remove is still running.
    queue = result.then(() => {}, () => {});
    return result;
  }
  async function snapshot(expected: number) {
    return exclusive(expected, async check => {
      if (unconfirmed) throw new MobileSessionRecordError();
      const record = readRecord(await storage.getItem(MOBILE_SESSION_KEY)); check();
      if (record) return {
        accessToken: record.accessToken, refreshToken: record.refreshToken,
        binding: { backendId: record.backendId, origin: record.origin }, memberId: record.memberId, legacy: false,
      } satisfies MobileSessionSnapshot;
      // A legacy pair has no trustworthy backend binding. Never infer primary
      // from it, decode its claims, or send either credential during migration.
      const access = await storage.getItem(MOBILE_ACCESS_TOKEN_KEY); check();
      const refresh = await storage.getItem(MOBILE_REFRESH_TOKEN_KEY); check();
      return { accessToken: null, refreshToken: null, binding: null, memberId: null,
        legacy: access !== null && access !== undefined || refresh !== null && refresh !== undefined } satisfies MobileSessionSnapshot;
    });
  }
  async function writePair(expected: number, value: unknown, identity?: MobileSessionIdentity) {
    assertCurrent(expected); const pair = mobileTokenPair(value);
    await exclusive(expected, async check => {
      if (unconfirmed) throw new MobileSessionRecordError();
      try {
        // Initial login supplies the confirmed destination/member. Rotations
        // preserve the existing identity even if the server updates email.
        const previous = identity ? null : readRecord(await storage.getItem(MOBILE_SESSION_KEY)); check();
        const bound = sessionIdentity(identity ?? previous!);
        const record: MobileSessionRecord = { version: 1, ...bound, ...pair };
        // Remove obsolete keys before committing the only current item. A
        // legacy cleanup failure must not leave a newly usable session.
        await storage.removeItem(MOBILE_ACCESS_TOKEN_KEY); check();
        await storage.removeItem(MOBILE_REFRESH_TOKEN_KEY); check();
        await storage.setItem(MOBILE_SESSION_KEY, JSON.stringify(record)); check();
      } catch (error) {
        // A native item update can fail. Never report a saved session, and do
        // not let old cleanup touch a replacement login queued behind us.
        if (isCurrent(expected)) {
          unconfirmed = true;
          try { await storage.removeItem(MOBILE_SESSION_KEY); } catch {}
          if (isCurrent(expected)) try { await storage.removeItem(MOBILE_ACCESS_TOKEN_KEY); } catch {}
          if (isCurrent(expected)) try { await storage.removeItem(MOBILE_REFRESH_TOKEN_KEY); } catch {}
        }
        throw error;
      }
    });
  }
  async function clear(expected: number) {
    return exclusive(expected, async check => {
      try {
        const raw = await storage.getItem(MOBILE_SESSION_KEY); check();
        let previous: MobileSessionRecord | null = null;
        // Corrupt/unconfirmed metadata must remain clearable, without
        // forwarding any credential whose local state was not confirmed.
        if (!unconfirmed) try { previous = readRecord(raw); } catch {}
        await storage.removeItem(MOBILE_SESSION_KEY); check();
        await storage.removeItem(MOBILE_ACCESS_TOKEN_KEY); check();
        await storage.removeItem(MOBILE_REFRESH_TOKEN_KEY); check();
        unconfirmed = false;
        return previous;
      } catch (error) {
        if (isCurrent(expected)) unconfirmed = true;
        throw error;
      }
    });
  }
  function refreshOnce(expected: number, work: () => Promise<boolean>) {
    assertCurrent(expected);
    if (refreshFlight?.epoch === expected) return refreshFlight.promise;
    const promise = work().finally(() => { if (refreshFlight?.promise === promise) refreshFlight = undefined; });
    refreshFlight = { epoch: expected, promise }; return promise;
  }
  return { capture, isCurrent, assertCurrent, beginChange, snapshot, writePair, clear, refreshOnce };
}
