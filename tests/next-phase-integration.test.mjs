import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createSimulation, seedScenario } from "./helpers/simulation.mjs";

const endpoint = "/api/next-phase";
const testJpeg = Buffer.from([255, 216, 255, 224, 0, 16, 74, 70, 73, 70, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0, 255, 217]).toString("base64");

test("meetup reservations and discussion stay within the eligible club; private cards opt into matching", async t => {
  const sim = await createSimulation({ environment: { NEXT_PUBLIC_NEXT_PHASE_ENABLED: "true" } });
  t.after(() => sim.close());
  const { chair, member, friend, other, password } = await seedScenario(sim, "phase");
  const terms = { termsVersion: sim.load("src/lib/terms.ts").TERMS_VERSION, termsAcceptedAt: new Date(), organizationAssignmentStatus: "ASSIGNED" };
  await sim.prisma.member.updateMany({ where: { id: { in: [chair.id, member.id, friend.id] } }, data: terms });

  async function browser(actor) {
    const jar = sim.jar();
    const result = await sim.call("/api/auth/login", "POST", { email: actor.email, password }, jar);
    assert.equal(result.status, 200, JSON.stringify(result.data));
    const options = { headers: { "x-lionclubs-member": actor.id } };
    return {
      read: (view, path = endpoint) => sim.call(`${path}?${view}`, "GET", undefined, jar, options),
      write: (body, path = endpoint) => sim.call(path, "POST", body, jar, options),
    };
  }
  const host = await browser(chair);
  const guest = await browser(member);
  const outsider = await browser(friend);
  const draft = { action: "meetup.create", requestId: randomUUID(), title: "好樂迪唱歌", category: "唱歌", location: "大廳集合", description: "請準時到場", startsAt: new Date(Date.now() + 86400000).toISOString(), capacity: 2 };
  const created = await host.write(draft);
  assert.equal(created.status, 200, JSON.stringify(created.data));
  const id = created.data.id;
  assert.equal((await host.write(draft)).data.id, id);
  const view = `view=meetup&id=${id}`;
  assert.equal((await guest.read(view)).data.canReadChat, false);
  assert.equal((await guest.write({ action: "meetup.message", id, body: "不能先發言", requestId: randomUUID() })).status, 403);
  assert.equal((await guest.write({ action: "meetup.join", id })).status, 200);
  assert.equal((await guest.write({ action: "meetup.join", id })).status, 200);
  assert.equal((await outsider.write({ action: "meetup.join", id })).status, 409);
  await sim.prisma.member.update({ where: { id: friend.id }, data: { organizationId: other.id } });
  assert.equal((await outsider.read(view)).status, 404);
  assert.equal((await outsider.write({ action: "meetup.join", id })).status, 404);

  const notices = sim.load("src/lib/phase-notices.ts");
  const scheduled = await sim.prisma.phaseNotice.findFirstOrThrow({ where: { meetupId: id, kind: "MEETUP_REMINDER" } });
  assert.equal(scheduled.recipientId, member.id);
  const rescheduledAt = new Date(Date.now() + 3 * 86_400_000);
  const update = { action: "meetup.update", id, revision: 1, startsAt: rescheduledAt.toISOString(), location: "二樓包廂" };
  assert.equal((await guest.write(update)).status, 403);
  assert.equal((await host.write(update)).status, 200);
  assert.equal((await host.write(update)).data.changed, false);
  assert.equal((await host.write({ ...update, location: "錯誤的舊版本" })).status, 409);
  const changed = (await guest.read("view=notices")).data.items;
  assert.deepEqual(changed.map(item => [item.title, item.targetId]), [["揪團時間或地點已更新", id]]);
  assert.match(changed[0].message, /二樓包廂/);
  assert.deepEqual((await outsider.read("view=notices")).data.items, []);
  await outsider.write({ action: "notice.read", id: changed[0].id });
  assert.equal((await guest.read("view=notices")).data.items[0].readAt, null);
  await guest.write({ action: "notice.read", id: changed[0].id });
  assert.ok((await guest.read("view=notices")).data.items[0].readAt);
  const due = new Date(rescheduledAt.getTime() - 86_400_000);
  assert.equal((await notices.readPhaseNotices(sim.prisma, member.id, new Date(+due - 1))).items.length, 1);
  assert.equal((await notices.readPhaseNotices(sim.prisma, member.id, due)).items[0].title, "揪團行前提醒");

  const message = { action: "meetup.message", id, requestId: randomUUID(), body: "我會提前到場" };
  assert.equal((await guest.write(message)).status, 200);
  assert.equal((await guest.write(message)).status, 200);
  assert.deepEqual((await host.read(view)).data.messages.map(value => value.body), [message.body]);
  assert.equal((await guest.write({ action: "meetup.leave", id })).status, 200);
  assert.deepEqual((await guest.read(view)).data.messages, []);
  assert.deepEqual((await guest.read("view=notices")).data.items, []);
  assert.equal((await guest.write({ action: "meetup.join", id })).status, 200);
  assert.equal((await host.write({ action: "meetup.cancel", id })).status, 200);
  assert.deepEqual((await guest.read("view=notices")).data.items.map(item => item.title), ["揪團已取消"]);
  assert.equal(await sim.prisma.phaseNotice.count({ where: { meetupId: id, kind: "MEETUP_REMINDER" } }), 0);
  assert.equal((await guest.write({ action: "meetup.join", id })).status, 409);

  const mobileLogin = await sim.call("/api/mobile/auth/login", "POST", { email: member.email, password });
  assert.equal(mobileLogin.status, 200, JSON.stringify(mobileLogin.data));
  const mobile = (method, data, id = member.id) => sim.call(`/api/mobile/next-phase${method === "GET" ? "?view=card" : ""}`, method, data, sim.jar(), {
    headers: { Authorization: `Bearer ${mobileLogin.data.accessToken}`, "x-lionclubs-member": id },
  });
  const card = { action: "card.save", image: testJpeg, tags: ["保險"], shareTags: false };
  assert.equal((await mobile("POST", card)).status, 200);
  assert.equal((await mobile("GET", undefined, chair.id)).status, 409);
  assert.equal((await guest.read("view=card")).data.card.image, testJpeg);
  assert.equal((await host.read("view=card")).data.card, null);
  const resource = await sim.prisma.resourceNeed.create({ data: {
    requestId: randomUUID(), ownerId: chair.id, organizationId: chair.organizationId, kind: "NEED", title: "公益講座準備",
    description: "需要熟悉產險的獅友", category: "其他", targetDate: new Date(), quantity: 1, quantityUnit: "位",
  } });
  const getNeed = async () => {
    const result = await outsider.read("view=hub", "/api/services");
    assert.equal(result.status, 200, JSON.stringify(result.data));
    return result.data.needs[0];
  };
  assert.equal((await getNeed()).suggestedMembers, undefined);
  assert.equal((await mobile("POST", { action: "card.save", tags: ["保險"], shareTags: true })).status, 200);
  const suggestions = (await getNeed()).suggestedMembers;
  assert.deepEqual(suggestions.map(({ id, matchingTags }) => ({ id, matchingTags })), [{ id: member.id, matchingTags: ["保險"] }]);
  assert.equal(JSON.stringify(suggestions).includes(testJpeg), false);
  const invite = { action: "need.invite", id: resource.id, memberId: member.id, message: "可否協助看一下保障範圍？" };
  assert.equal((await outsider.write(invite, "/api/services")).status, 403);
  assert.equal((await host.write({ ...invite, memberId: friend.id }, "/api/services")).status, 404);
  const sent = await host.write(invite, "/api/services");
  assert.equal(sent.status, 200, JSON.stringify(sent.data));
  assert.equal((await host.write(invite, "/api/services")).data.id, sent.data.id);
  const push = sim.load("src/lib/mobile-push.ts");
  const queue = sim.load("src/lib/phase-push.ts").queueDuePhasePushes;
  const delivery = sim.load("src/lib/mobile-push-delivery.ts").processMobilePushBatch;
  const settings = sim.load("src/lib/mobile-push-config.ts").mobilePushSettings({
    MOBILE_PUSH_ENABLED: "true", APNS_ENVIRONMENT: "sandbox", APNS_TOPIC: "com.lionclubsmembership.app", PUSH_DEVICE_ENCRYPTION_KEY: "11".repeat(32),
  });
  await push.registerMobilePushDevice(sim.prisma, { userId: member.user.id, memberId: member.id, sessionVersion: member.user.sessionVersion }, {
    installationId: randomUUID(), revision: 1, token: "ab".repeat(32), authorization: "granted",
  }, settings);
  assert.equal(await queue(sim.prisma, settings), 2);
  assert.equal(await queue(sim.prisma, settings), 0);
  const sentPayloads = [];
  await delivery(sim.prisma, async request => {
    sentPayloads.push(JSON.parse(JSON.stringify(request.payload)));
    return { kind: "accepted" };
  }, settings);
  assert.equal(sentPayloads.length, 2);
  assert.ok(sentPayloads.every(payload => payload.data.kind === "next_phase" && !JSON.stringify(payload).includes("保障範圍")));
  const invitation = (await guest.read("view=notices")).data.items.find(item => item.target === "need");
  assert.equal(invitation.targetId, resource.id);
  assert.match(invitation.message, /保障範圍/);
  assert.equal(await notices.authorizedPhasePush(sim.prisma, sent.data.id, chair.id, member.id, new Date()), true);
  assert.ok(!(await outsider.read("view=notices")).data.items.some(item => item.target === "need"));
  const focused = await guest.read(`view=hub&needId=${resource.id}`, "/api/services");
  assert.deepEqual(focused.data.needs.map(need => need.id), [resource.id]);
  assert.equal((await guest.write({ action: "need.respond", id: resource.id, message: "可以協助。" }, "/api/services")).status, 200);
  assert.equal(await notices.authorizedPhasePush(sim.prisma, sent.data.id, chair.id, member.id, new Date()), false);
  assert.equal((await host.read("view=hub", "/api/services")).data.needs[0].suggestedMembers[0].inviteStatus, "responded");
  await sim.prisma.memberBlock.create({ data: { blockerId: member.id, blockedId: friend.id } });
  assert.equal((await getNeed()).suggestedMembers, undefined);
  assert.equal((await mobile("POST", { action: "card.delete" })).status, 200);
  assert.equal((await guest.read("view=card")).data.card, null);
});

test("isolated reviewer receives a seeded cooperation invitation linked to the demo need", async t => {
  const { seedIsolatedReview } = await import("../scripts/seed-isolated-review.mjs");
  const { hash } = await import("bcryptjs");
  const sim = await createSimulation({ environment: { NEXT_PUBLIC_NEXT_PHASE_ENABLED: "true" } });
  t.after(() => sim.close());
  const password = "synthetic-review-credential";
  const { email } = await seedIsolatedReview(sim.prisma, await hash(password, 4));
  assert.equal((await seedIsolatedReview(sim.prisma, await hash("different-synthetic-password", 4))).alreadyProvisioned, true);
  const login = await sim.call("/api/mobile/auth/login", "POST", { email, password });
  assert.equal(login.status, 200);
  const auth = { headers: { Authorization: `Bearer ${login.data.accessToken}`, "x-lionclubs-member": login.data.memberId } };
  const notices = await sim.call("/api/mobile/next-phase?view=notices", "GET", undefined, sim.jar(), auth);
  assert.equal(notices.status, 200);
  assert.equal(notices.data.items.length, 1);
  const [invitation] = notices.data.items;
  const future = new Date(Date.now() + 32 * 86_400_000);
  const initialMeetup = await sim.prisma.meetup.findFirstOrThrow({ where: { requestId: "review-meetup" } });
  await seedIsolatedReview(sim.prisma, await hash(password, 4), future);
  const renewed = await sim.prisma.meetup.findUniqueOrThrow({ where: { id: initialMeetup.id } });
  assert.ok(renewed.startsAt > future);
  assert.equal(renewed.revision, initialMeetup.revision + 1);
  const renewedNotice = await sim.prisma.phaseNotice.findUniqueOrThrow({ where: { id: invitation.id } });
  assert.equal(+renewedNotice.availableAt, +future);

  assert.equal(invitation.title, "收到合作邀請");
  assert.equal(invitation.target, "need");
  const resources = await sim.call(`/api/mobile/services?needId=${invitation.targetId}`, "GET", undefined, sim.jar(), auth);
  assert.equal(resources.status, 200);
  assert.equal(resources.data.needs[0].title, "公益講座保險協助");
});

test("an explicitly provisioned synthetic peer can log in and complete a real two-member interaction without admin", { timeout: 120000 }, async t => {
  const { seedIsolatedReview } = await import("../scripts/seed-isolated-review.mjs");
  const { hash, compare } = await import("bcryptjs");
  const sim = await createSimulation({ environment: { NEXT_PUBLIC_NEXT_PHASE_ENABLED: "true" } });
  t.after(() => sim.close());
  const reviewerPassword = "synthetic-reviewer-password";
  const peerPassword = "synthetic-peer-password";
  const reviewerHash = await hash(reviewerPassword, 4);
  const peerHash = await hash(peerPassword, 4);

  await t.test("default seed remains a single login; peer activation is explicit and does not reset passwords", async () => {
    const first = await seedIsolatedReview(sim.prisma, reviewerHash);
    assert.equal(first.peerEmail, null);
    assert.equal(await sim.prisma.user.count(), 1);
    assert.equal((await sim.prisma.member.findUniqueOrThrow({ where: { id: "isolated-review-host" } })).email, null);
    await assert.rejects(seedIsolatedReview(sim.prisma, reviewerHash, new Date(), { peerPasswordHash: reviewerHash }), /REVIEW_SETTINGS_REQUIRED/);
    const enabled = await seedIsolatedReview(sim.prisma, reviewerHash, new Date(), { peerPasswordHash: peerHash });
    assert.equal(enabled.peerEmail, "peer@lionclubs-review.example.test");
    assert.equal(enabled.peerAlreadyProvisioned, false);
    const before = await sim.prisma.user.findMany({ orderBy: { email: "asc" } });
    const again = await seedIsolatedReview(sim.prisma, await hash("synthetic-new-reviewer-password", 4), new Date(), {
      peerPasswordHash: await hash("synthetic-new-peer-password", 4),
    });
    assert.equal(again.peerAlreadyProvisioned, true);
    // Omitting the optional peer password after activation must not remove it.
    assert.equal((await seedIsolatedReview(sim.prisma, reviewerHash)).peerEmail, enabled.peerEmail);
    const after = await sim.prisma.user.findMany({ orderBy: { email: "asc" } });
    assert.deepEqual(after.map(user => [user.id, user.email, user.memberId, user.passwordHash]), before.map(user => [user.id, user.email, user.memberId, user.passwordHash]));
    assert.equal(after.length, 2);
    assert.equal(await compare(peerPassword, after.find(user => user.email === enabled.peerEmail).passwordHash), true);
    assert.equal(await sim.prisma.adminRole.count(), 0);
    const members = await sim.prisma.member.findMany();
    assert.equal(members.length, 2);
    assert.ok(members.every(member => member.status === "ACTIVE" && member.role === "MEMBER"
      && member.organizationAssignmentStatus === "ASSIGNED" && member.organizationId === "review-only-club"));
  });

  await t.test("both credentials authenticate against real routes and ordinary-owner ACL completes the response", async () => {
    const reviewer = await sim.call("/api/mobile/auth/login", "POST", {
      email: "reviewer@lionclubs-review.example.test", password: reviewerPassword,
    });
    const peer = await sim.call("/api/mobile/auth/login", "POST", {
      email: "peer@lionclubs-review.example.test", password: peerPassword,
    });
    assert.equal(reviewer.status, 200, JSON.stringify(reviewer.data));
    assert.equal(peer.status, 200, JSON.stringify(peer.data));
    assert.notEqual(reviewer.data.memberId, peer.data.memberId);
    assert.equal(peer.data.memberId, "isolated-review-host");
    assert.equal((await sim.call("/api/mobile/auth/login", "POST", {
      email: "peer@lionclubs-review.example.test", password: "synthetic-new-peer-password",
    })).status, 401);
    await sim.prisma.member.updateMany({ data: {
      termsVersion: sim.load("src/lib/terms.ts").TERMS_VERSION, termsAcceptedAt: new Date(),
    } });
    const auth = actor => ({ headers: { Authorization: `Bearer ${actor.data.accessToken}`, "x-lionclubs-member": actor.data.memberId } });
    const service = (actor, method, body, query = "") => sim.call(`/api/mobile/services${query}`, method, body, sim.jar(), auth(actor));
    const need = await sim.prisma.resourceNeed.findFirstOrThrow({ where: { requestId: "review-resource" } });
    const responded = await service(reviewer, "POST", { action: "need.respond", id: need.id, message: "合成會員可協助準備。" });
    assert.equal(responded.status, 200, JSON.stringify(responded.data));
    const ownerView = await service(peer, "GET", undefined, `?needId=${need.id}`);
    assert.equal(ownerView.status, 200, JSON.stringify(ownerView.data));
    const row = ownerView.data.needs[0];
    assert.equal(row.canManage, true);
    assert.equal(row.responses.length, 1);
    const accept = { action: "need.accept", id: need.id, responseId: row.responses[0].id, version: row.version };
    assert.equal((await service(reviewer, "POST", accept)).status, 403);
    assert.equal((await service(peer, "POST", accept)).status, 200);
    const matched = await sim.prisma.resourceNeed.findUniqueOrThrow({ where: { id: need.id } });
    assert.equal(matched.status, "MATCHED");
    assert.equal((await service(peer, "POST", { action: "need.complete", id: need.id, version: matched.version, note: "合成兩人互動完成。" })).status, 200);
    assert.equal((await sim.prisma.resourceNeed.findUniqueOrThrow({ where: { id: need.id } })).status, "COMPLETED");
    assert.equal(await sim.prisma.adminRole.count(), 0);
    assert.equal(sim.inbox.length, 0);
  });

  const rejectedWithoutWrites = async () => {
    const before = await Promise.all([sim.prisma.user.count(), sim.prisma.member.count(), sim.prisma.organization.count(), sim.prisma.meetup.count(), sim.prisma.resourceNeed.count()]);
    await assert.rejects(seedIsolatedReview(sim.prisma, reviewerHash, new Date(), { peerPasswordHash: peerHash }), /REVIEW_DATABASE_CONTAINS_EXISTING_DATA/);
    assert.deepEqual(await Promise.all([sim.prisma.user.count(), sim.prisma.member.count(), sim.prisma.organization.count(), sim.prisma.meetup.count(), sim.prisma.resourceNeed.count()]), before);
  };
  await t.test("foreign users or members cannot be adopted by the review seed", async () => {
    const stranger = await sim.prisma.member.create({ data: {
      name: "未知合成成員", email: "unknown@example.test", organizationId: "review-only-club", status: "ACTIVE",
      user: { create: { email: "unknown@example.test", passwordHash: reviewerHash } },
    } });
    await rejectedWithoutWrites();
    await sim.prisma.user.delete({ where: { memberId: stranger.id } });
    await rejectedWithoutWrites();
    await sim.prisma.member.delete({ where: { id: stranger.id } });
  });
  await t.test("unexpected organizations and either admin representation fail closed", async () => {
    const organization = await sim.prisma.organization.create({ data: { name: "未知分會", level: "club", districtCode: "OTHER" } });
    await rejectedWithoutWrites();
    await sim.prisma.organization.delete({ where: { id: organization.id } });
    const role = await sim.prisma.adminRole.create({ data: { memberId: "isolated-review-host", role: "SUPER_ADMIN", scopeType: "GLOBAL" } });
    await rejectedWithoutWrites();
    await sim.prisma.adminRole.delete({ where: { id: role.id } });
    await sim.prisma.member.update({ where: { id: "isolated-review-host" }, data: { role: "CLUB_PRESIDENT" } });
    await rejectedWithoutWrites();
    await sim.prisma.member.update({ where: { id: "isolated-review-host" }, data: { role: "MEMBER" } });
    assert.equal(await sim.prisma.adminRole.count(), 0);
  });
});

test("the review seed refuses a reviewer account bound to the reserved peer identity", async t => {
  const { seedIsolatedReview } = await import("../scripts/seed-isolated-review.mjs");
  const { hash } = await import("bcryptjs");
  const sim = await createSimulation();
  t.after(() => sim.close());
  const passwordHash = await hash("synthetic-review-boundary", 4);
  await sim.prisma.organization.create({ data: { id: "review-only-club", name: "合成分會", level: "club", districtCode: "REVIEW" } });
  await sim.prisma.member.create({ data: {
    id: "isolated-review-host", name: "錯置的合成帳號", email: "reviewer@lionclubs-review.example.test",
    organizationId: "review-only-club", status: "ACTIVE", organizationAssignmentStatus: "ASSIGNED",
    user: { create: { email: "reviewer@lionclubs-review.example.test", passwordHash } },
  } });
  await assert.rejects(seedIsolatedReview(sim.prisma, passwordHash), /REVIEW_DATABASE_CONTAINS_EXISTING_DATA/);
  assert.equal(await sim.prisma.user.count(), 1);
  assert.equal(await sim.prisma.meetup.count(), 0);
  assert.equal(await sim.prisma.resourceNeed.count(), 0);
});
