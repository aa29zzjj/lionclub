# Isolated review integration candidate — 2026-12-08

This is a committed integration candidate. The validation below was captured locally. It has not been merged into production, deployed, signed, uploaded, submitted for review or runtime-verified against AWS. No real database was accessed or migrated by this candidate.

## Source and conflict resolution

- Production remote `main`: `3232ed94b94b914d41dbd385aeb9e708f6101d83`.
- PR #7 remote `codex/meetups-business-cards`: `80cfbadc28d04eb086c252005877b4926d2004b7`.
- Common ancestor: `ab7e911fe420aec5c12858ff3e31cd4ce2b26652`.
- Integration merge: `880d717b2785704bbe42798ed5953b8503c5016b`; both source heads are its direct parents.
- Exact native media policy fix from `2c77d7591e79883fd95ef99ddfc178e24ab545b8` was cherry-picked as `525c059ca4f8e308b678265649696bb22c49b0b2`.

Remote heads were verified using read-only `git ls-remote`. The only textual merge conflict was the nonsecret runtime flag allowlist in `scripts/write-amplify-runtime-env.mjs`. The resolution keeps `ISOLATED_APP_REVIEW_ENABLED`, `REGISTRATION_CLUB_APPLICATION_ENABLED` and `NEXT_PUBLIC_NEXT_PHASE_ENABLED`, together with every existing service, OAuth and push flag. The registration, scoped/global membership review and security changes from main were already shared by PR #7. Main's admin landing page and profile link were added without removing next-phase UI.

The new media origin `https://d1wiqnm2q61xc9.cloudfront.net` is added only to native `img-src`, alongside `https://dreiyeycod9ws.cloudfront.net`. No wildcard origin, HTTP permission or ATS exception was added. Native sources remain root `ios/` and `mobile-app/`.

## Feature gates and release parity

| Control | Normal production accounts | Isolated synthetic reviewer |
| --- | --- | --- |
| Native `MOBILE_APP_API_BASE_URL` | Keep `https://lionclubsmembership.com` | Same compiled primary origin |
| Native `MOBILE_APP_REVIEW_API_ORIGIN` | Does not change normal-account routing | A distinct HTTPS origin, currently proposed as `https://3.150.253.245` |
| Routing selection | All other emails/tokens use the primary API | Only exact case-normalized `reviewer@lionclubs-review.example.test` or its token payload routes to review; actual authorization remains the selected server's responsibility |
| `NEXT_PUBLIC_NEXT_PHASE_ENABLED=true` | Required when building the production web/backend and native assets, and in deployed server/worker settings | Required when building review web/backend and the same native assets, and in review server settings |
| New schema | Both migrations below must exist before enabling next-phase endpoints | Both migrations must exist in the private synthetic database before seeding |
| `REGISTRATION_CLUB_APPLICATION_ENABLED=true` | Server flag enables invitation-required selected-club applications and pending approval | Same flag when demonstrating selected-club registration; seeded reviewer is already active/assigned |
| `SERVICE_FEATURES_ENABLED` | Must be unset or `true` for resource matching; explicit `false` returns 503 | Same service gate |
| `ISOLATED_APP_REVIEW_ENABLED` | Unset or `false` | `true`, with dedicated secret pair/database and exact `LIONCLUBS_REVIEW_DB_CONFIRM` |
| External integrations | Existing authorized production media, mail, OAuth and APNs configuration | Third-party login, outbound email, APNs and avatar/event-cover S3 uploads are disabled; private business-card database storage and in-app phase notices remain available |

`NEXT_PUBLIC_NEXT_PHASE_ENABLED` is a build-time public value as well as a server flag. When it is not exactly `true`, meetup/card pages and navigation are hidden, next-phase APIs return 404, and native OCR assets are omitted. When schema checks fail, authenticated next-phase requests return 503. A runtime-only flag cannot restore UI omitted by an earlier build.

Meetups are available to active, nondeleted, `ASSIGNED` members of a current active club; their host and participants remain scoped to that club and block rules. A new pending applicant must first be approved. Publishing, chatting and sharing tags require current terms consent. Card images remain private to their owner; only opted-in professional tags participate in matching. These eligibility rules apply equally to ordinary members and the reviewer. Admin powers still require effective server-side grants.

The release gate is the same submitted native build successfully exercising both the synthetic reviewer and an authorized normal production member. Production must have the same released meetup, card, chat, matching and in-app notice behavior enabled before public availability. Isolated fixtures cannot serve as evidence that those production features or production external integrations work.

The candidate wires Compose's `NEXT_PUBLIC_NEXT_PHASE_ENABLED` interpolation value to the Dockerfile build argument, retaining the disabled `false` default. A feature-enabled image requires an explicit shell value for Compose, or an explicit interpolation env file: for example, `NEXT_PUBLIC_NEXT_PHASE_ENABLED=true docker compose -f docker-compose.ec2.yml build`, or `docker compose --env-file .env.docker -f docker-compose.ec2.yml build` with the flag set to `true` in that controlled file. The runtime must independently have the same value. Compose's service `env_file` alone does not supply interpolation/build arguments. The existing automated deployment does not automatically opt into this feature; its approved release invocation must provide the build value. A direct image build equivalently requires `docker build --build-arg NEXT_PUBLIC_NEXT_PHASE_ENABLED=true ...`.

## Schema requirements

After inspecting the actual database's migration journal and its recoverable backup, apply missing migrations in journal order to each separately approved target:

1. `20261112100000_meetups_business_cards`: creates meetup, registration, message and private business-card tables, indexes and foreign keys.
2. `20261112110000_meetup_and_cooperation_notices`: adds meetup revisions, phase notices, reminders for existing future registrations, and `next_phase` push receipt validation.

These are the only migration directories added relative to pinned main. The second depends on the first and the existing service/push foundation. No migration was run on a real database. The local SQL simulations applied the repository's full migration chain to disposable PGlite instances.

Initialize only the dedicated synthetic database using the guarded `scripts/seed-isolated-review.mjs` workflow after its schema is ready. Keep database credentials, review password and session secret outside Git, client bundles and documentation.

## Local validation

Independent dependencies and Prisma client were generated in this new checkout using Node `22.23.5`, npm `10.9.9` and `npm ci`. The existing dirty checkout and its `tsconfig.json` were not changed.

- 143 unit/security tests passed across central onboarding, pending-member review, auth hardening, isolated backend selection, native session routing/refresh/logout, native uploads, OAuth runtime isolation, push runtime, mobile auth and S3 signing.
- 50 integration checks passed across selected-club registration/global review, meetup RSVP/chat/capacity/notices, private cards/tag matching/cooperation invitations, isolated fixture renewal, pending-member review, service hub, rolling migrations, runtime environment allowlisting, deployment guards and account deletion external cleanup.
- Production Next.js build passed with `NEXT_PUBLIC_NEXT_PHASE_ENABLED=true`, including lint/type validation and all 106 static-page generation tasks. Only a synthetic, unreachable loopback database URL and synthetic session secret were supplied. The standalone output includes the bundled AWS RDS public root certificate.
- Native asset build passed with `NEXT_PUBLIC_NEXT_PHASE_ENABLED=true`, primary API `https://lionclubsmembership.com` and proposed isolated HTTPS IP origin. Local Chinese/English OCR assets were generated. This was an asset build, not an iOS archive or signed App Store build.
- `git diff --check` passed; both pinned source commits are ancestors of the candidate.
- Built asset checks verified exact primary/review API and old/new image origins, local-only workers/OCR permissions, all OCR asset files, and the standalone public RDS certificate.
- After the Compose wiring change, all 12 deployment configuration/guard checks passed, including the new assertion that the public feature flag reaches image compilation with a disabled default and no secret build arguments. The already-passing application tests/builds were not rerun for this configuration-only change.

Local logs are `/tmp/lionclubs-isolated-review-unit-20261208.log`, `/tmp/lionclubs-isolated-review-integration-20261208.log`, `/tmp/lionclubs-isolated-review-web-build-20261208.log`, `/tmp/lionclubs-isolated-review-mobile-build-20261208.log` and `/tmp/lionclubs-isolated-review-compose-20261208.log`.

## Outstanding runtime gates

The HTTPS IP origin still needs a trusted official certificate and an approved private synthetic database deployment. Verify the external HTTPS chain, backend login/refresh, real device routing/restart/logout, image upload/OCR/chat, regular production account behavior, privacy disclosures and the actual App Store Connect build before claiming review readiness. Build 14 does not establish isolated-routing provenance; this local candidate does not establish which build is selected or uploaded in App Store Connect.

## Local synthetic TLS/API smoke profile

Use a fresh test-owned database and synthetic credentials only, after applying all repository migrations to it. The server runtime profile is `ISOLATED_APP_REVIEW_ENABLED=true`, `NEXT_PUBLIC_NEXT_PHASE_ENABLED=true`, `REGISTRATION_CLUB_APPLICATION_ENABLED=true`, `SERVICE_FEATURES_ENABLED=true`, `FEDERATED_AUTH_ENABLED=false`, `OAUTH_RUNTIME_SECRETS_ENABLED=false`, `MOBILE_PUSH_ENABLED=false`, and `AWS_EC2_METADATA_DISABLED=true`. Supply the complete synthetic `DATABASE_URL`/`AUTH_SECRET` pair, exact `LIONCLUBS_REVIEW_DB_CONFIRM` equal to that URL's host plus pathname, and a loopback HTTPS `NEXT_PUBLIC_APP_URL`. A complete pair avoids any Secrets Manager lookup. Keep this profile separate from production and from any public review deployment profile.

To seed, run `node scripts/seed-isolated-review.mjs` with controlled `LIONCLUBS_REVIEW_DATABASE_URL`, matching `LIONCLUBS_REVIEW_DB_CONFIRM`, and a synthetic `LIONCLUBS_REVIEW_PASSWORD` of 16–72 bytes. Do not print credential values or inline them into shell history. The script refuses an unconfirmed target or unexpected existing members/users.

For local TLS verification, a test CA can issue a certificate with `IP:127.0.0.1` SAN to a loopback HTTPS proxy forwarding to the loopback application. Run `node scripts/check-isolated-review.mjs` with `NODE_EXTRA_CA_CERTS` pointing to that test CA file, `MOBILE_APP_REVIEW_API_ORIGIN=https://127.0.0.1:<TLS-port>`, and the same synthetic password. The checker accepts HTTPS loopback and retains certificate/hostname verification; never disable TLS verification. This local smoke proves only the test CA/loopback path, not the public IP's official certificate, public backend or App Store build.

## Fresh synthetic HTTPS/API acceptance

The executable application at `82a595310c7358709c8f242ca6baa840a54ae49d` passed a real local production-server smoke run after all 26 migrations and the current synthetic seed were applied to a new empty private PostgreSQL database. The supplied checker verified anonymous denial, password login, token refresh, meetup list/detail, business-card response, cooperation notices and resource matching. A TLS certificate without the test CA was first rejected; trusting only the temporary test CA allowed the same HTTPS flow. No certificate verification was disabled.

This run used Darwin ARM64 and private Unix-socket Prisma connections, so it does not prove a Linux image, public IP certificate, cloud RDS TLS, container isolation, OCR/user interaction or real-device routing. Its database contained only newly generated fixtures. All owned PostgreSQL/server/proxy processes and temporary files were cleaned up. The sanitized receipt is [docs/validation/isolated-review-local-tls-2026-12-08.json](validation/isolated-review-local-tls-2026-12-08.json). Later documentation-only commits do not change the tested application bytes.

The previously documented Amplify review origin was rechecked on 2026-12-08 and returned HTTP 404. The source Amplify account currently lists only its auto-built production `main` branch. Updating the existing draft PR does not create or publish that missing review branch. Public deployment and the actual App Store Connect build remain separate release gates.


## Ordinary-member production-mode acceptance with restricted database login

The executable application at `e2e22171f37329e483720fe1e7a69f9849b0ba48` additionally passed 64 local API/check assertions with review routing disabled on the server (`ISOLATED_APP_REVIEW_ENABLED=false`). Three ordinary, synthetic non-review accounts were used against the actual Next.js production server through verified loopback HTTPS. This is distinct from the isolated-review fixture smoke above.

All 26 migrations and fixture preparation ran as a temporary local database owner. The application then connected exclusively as a separate `NOINHERIT`, non-superuser login without role/database creation, replication, bypass-RLS, schema creation or migration-journal access. It had CRUD only on the current 43 business tables, plus schema usage, sequence usage and database connect. Direct attempts to create a table and read `_prisma_migrations` correctly failed before application startup.

Verified operations include ordinary web-cookie and mobile-bearer login/me, browser mutation origin rejection, member-header spoof rejection, host meetup creation/idempotency, RSVP/idempotency/capacity, private chat access and message idempotency, host-only time/location edits, stale revision rejection, recipient-scoped change notices, cancellation, leaving/chat revocation, private card image round-trip/owner isolation/deletion, professional-tag opt-out and opt-in matching, and owner-only/idempotent cooperation invitations with recipient-scoped notices.

No application change or widened database rights was necessary. The first preparation attempt failed because the newly inserted synthetic Member lacked its required `updatedAt`; only the disposable fixture setup was corrected, then the complete run passed. No real member data or cloud database was used. PostgreSQL used a private Unix socket; therefore this remains local API/permission evidence, not AWS RDS TLS, external integration, public review, visual UI or real-device acceptance. All owned processes and temporary files were removed. The sanitized receipt is [ordinary-member-least-privilege-local-api-2026-12-08.json](validation/ordinary-member-least-privilege-local-api-2026-12-08.json).
