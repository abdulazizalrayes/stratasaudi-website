const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { Readable } = require("node:stream");
const { createRequire } = require("node:module");
const { classifyContactIntent } = require("../lib/contact-intent");

const offers = [
  "Are you seeking German customers? We can boost Q4 sales.",
  "Looking for a PVC window partner? Contact our sales team.",
  "We offer SEO and backlinks to grow your business.",
  "هل تبحث عن عملاء جدد؟ نقدم لكم خدمات زيادة المبيعات",
];
const enquiries = [
  "We need advice on a supplier contract for PVC windows.",
  "Looking for a risk assessment of our window partner.",
  "Our German customers have a FIDIC delay claim.",
  "We offer construction services and need contract advice.",
  "نحتاج استشارة بشأن عقد توريد نوافذ للمشروع",
  "لدينا مطالبة تأخير ونحتاج إلى مراجعة مخاطر العقد",
  "Please call me about a confidential matter.",
  "Bonjour, nous souhaitons discuter de notre projet.",
  "Guten Tag, wir suchen Beratung zu unserem Bauprojekt.",
  "Necesitamos ayuda con nuestro proyecto.",
  "Vorremmo discutere del nostro progetto.",
  "We need an introduction.",
];
offers.forEach((text) => assert.equal(classifyContactIntent(text), "suspected_solicitation"));
enquiries.forEach((text) => assert.equal(classifyContactIntent(text), "pending_review"));

async function run(message, failQuarantine = false, failMail = false, brief = false, overrides = {}, failGA = false, failInbox = false) {
  const file = path.resolve(__dirname, "../api/lead-intake.js");
  const calls = { inbox: 0, smtp: 0, mail: 0, quarantine: 0, events: [], logs: [] };
  const context = vm.createContext({
    require: createRequire(file), module: { exports: {} }, Buffer, URL, Date,
    console: { info(name, record) { calls.logs.push({name, ...record}); }, warn() {}, error() {} },
    process: { env: { GA_MEASUREMENT_ID: "test", GA_API_SECRET: "synthetic" } },
    AbortSignal,
    fetch: async (_url, options) => {
      if (failGA) throw new Error("Synthetic GA failure");
      calls.events.push(JSON.parse(options.body));
      return { ok: true };
    },
    setTimeout, clearTimeout, calls, failQuarantine, failMail, failInbox,
  });
  vm.runInContext(fs.readFileSync(file, "utf8"), context);
  vm.runInContext(`
    storeEnquiry = async payload => {
      calls.inbox++;
      if (failInbox || failMail) throw new Error("synthetic IMAP failure");
      calls.mail++; calls.submission = payload; calls.body = buildMessage(payload).text;
    };
    sendLeadEmail = async payload => { calls.smtp++; calls.mail++; calls.submission = payload; calls.body = buildMessage(payload).text; if (failMail) throw new Error("synthetic SMTP failure"); };
    quarantineSolicitation = async () => { calls.quarantine++; if (failQuarantine) throw new Error("synthetic IMAP failure"); };
  `, context);
  const payload = {
    name: "Synthetic", email: "test@example.com", company: "Synthetic company",
    country: "Saudi Arabia", mandateType: "pre_contract_risk_review", counterpartyType: "epc",
    urgency: "immediate", conflictCheckAcknowledged: true, message,
  };
  if (brief) for (const key of ["country","mandateType","counterpartyType","urgency"]) delete payload[key];
  Object.assign(payload, overrides);
  const req = Readable.from([JSON.stringify(payload)]);
  req.method = "POST";
  req.headers = { "content-type": "application/json", host: "www.stratasaudi.com", origin: "https://www.stratasaudi.com" };
  const res = { setHeader() {}, end(value) { this.body = JSON.parse(value); } };
  await context.module.exports(req, res);
  return { calls, res };
}

(async () => {
  const file = path.resolve(__dirname, "../api/lead-intake.js");
  let appended = null;
  let loggedOut = false, mode = "normal", lookup = "", appendCount = 0;
  const auth = { user: "advisory@stratasaudi.com", pass: "synthetic" };
  const quarantineContext = vm.createContext({
    require(name) {
      if (name === "imapflow") return { ImapFlow: class {
        on() {}
        async connect() { if (mode === "offline") throw Error("offline"); }
        async mailboxOpen(path, opts) {
          assert.equal(path, "INBOX");
          assert.equal(opts.readOnly, true);
        }
        async search(criteria, options) {
          assert(options.uid);
          lookup = criteria.header["Message-ID"];
          if (mode === "lookupFailed") throw Error("lookup failed");
          return mode === "lostAck" ? [9] : [];
        }
        async list() { return [{ path: "Junk", specialUse: "\\Junk" }]; }
        async append(folder, message, flags) {
          appendCount++;
          appended = { folder, message, flags };
          if (["lostAck", "notSaved", "lookupFailed"].includes(mode)) throw Error("disconnected");
          if (mode === "refused") return false;
          return { uid: 1 };
        }
        async logout() { loggedOut = true; if (mode === "logout") throw Error("closed"); }
      } };
      if (name === "../lib/private-email-client") return {
        APPROVED_BUSINESS_MAILBOX: "advisory@stratasaudi.com",
        mailboxConfig: () => ({ imap: {secure: true, auth} }),
      };
      return createRequire(file)(name);
    }, module: { exports: {} }, Buffer, URL, Date, console, process: { env: {} },
  });
  vm.runInContext(fs.readFileSync(file, "utf8"), quarantineContext);
  await vm.runInContext('quarantineSolicitation({email:"test@example.com",company:"Synthetic",message:"Synthetic offer",qualificationStatus:"suspected_solicitation"})', quarantineContext);
  assert.equal(appended.folder, "Junk");
  assert(appended.flags.includes("$Junk"));
  function alternatives(raw) {
    assert(!raw.split("\r\n").some(line => Buffer.byteLength(line) > 998));
    assert.match(raw, /Message-ID: <[^>]+@stratasaudi\.com>/);
    const parts = [...raw.matchAll(/Content-Transfer-Encoding: base64\r\n\r\n([a-zA-Z0-9+/=\r\n]+?)\r\n--strata-/g)];
    assert.equal(parts.length, 2);
    return parts.map(([, part]) => {
      assert(part.split("\r\n").every(line => line.length <= 76));
      return Buffer.from(part, "base64").toString("utf8");
    });
  }
  assert(alternatives(appended.message)[0].includes("Qualification status: suspected_solicitation"));
  const long = "طلب مراجعة ".repeat(500) + "\n.\nآخر سطر";
  const formatted = quarantineContext.buildRawEmail({from:"test@example.com", to:"test@example.com", replyTo:"test@example.com",
    subject:"Internal check", text:long, html:"<p>" + long + "</p>"});
  const expected = long.replace(/\n/g, "\r\n");
  assert.deepEqual(alternatives(formatted), [expected, "<p>" + expected + "</p>"]);
  assert(loggedOut);
  // Statement-level SMTP stub checks the QA envelope without connecting to a server.
  quarantineContext.process.env = { SMTP_USER: "advisory@stratasaudi.com", SMTP_PASS: "synthetic" };
  let envelope;
  quarantineContext.sendSmtpMail = async (payload) => { envelope = payload; };
  await quarantineContext.sendLeadEmail({
    qualificationStatus: "internal_qa", reference: "offline-001", message: "offline",
    email: "advisory@stratasaudi.com", company: "Strata QA offline-001",
  });
  assert.equal(envelope.messageId, "offline-001");
  assert.equal(envelope.subject, "[Strata QA] offline-001");
  assert.equal(envelope.to, "advisory@stratasaudi.com");
  assert.equal(envelope.from, envelope.to);
  const buyer = { qualificationStatus: "pending_review", company: "Synthetic",
    email: "buyer@example.com", message: long, reference: "offline-002" };
  await quarantineContext.storeEnquiry(buyer);
  assert.equal(appended.folder, "INBOX");
  assert.equal(appended.flags.length, 0);
  assert(appended.message.includes("Reply-To: <buyer@example.com>"));
  assert(appended.message.includes("To: <advisory@stratasaudi.com>"));
  assert(appended.message.includes("Message-ID: <offline-002@stratasaudi.com>"));
  assert(alternatives(appended.message)[0].includes(expected));
  mode = "logout";
  await quarantineContext.storeEnquiry(buyer);
  mode = "lostAck";
  const count = appendCount;
  await quarantineContext.storeEnquiry(buyer);
  assert.equal(lookup, "<offline-002@stratasaudi.com>");
  assert.equal(appendCount, count + 1);
  for (mode of ["notSaved", "refused", "offline", "lookupFailed"]) {
    await assert.rejects(quarantineContext.storeEnquiry(buyer));
  }
  mode = "normal";
  auth.user = "wrong@example.com";
  await assert.rejects(quarantineContext.storeEnquiry(buyer), /connection unavailable/);
  auth.user = "advisory@stratasaudi.com";
  const socket = new (require("node:events").EventEmitter)();
  const readLine = quarantineContext.createLineReader(socket);
  const pending = readLine();
  socket.emit("close");
  await assert.rejects(pending, /SMTP connection closed/);
  await assert.rejects(readLine(), /SMTP connection closed/);
  const brief = await run(enquiries[2], false, false, true);
  assert.equal(brief.res.statusCode, 200);
  assert.equal(brief.calls.mail, 1);
  assert.equal(brief.calls.inbox, 1);
  assert.equal(brief.calls.smtp, 0);
  assert.equal(brief.calls.logs[0].delivery, "inbox");
  const backup = await run(enquiries[0], false, false, true, {}, false, true);
  assert.equal(backup.calls.inbox, 1);
  assert.equal(backup.calls.smtp, 1);
  assert.equal(backup.calls.logs[0].delivery, "smtp");
  assert.equal(backup.calls.events.length, 1);
  assert.equal(backup.res.statusCode, 200);
  assert(backup.calls.body.includes(backup.calls.logs[0].reference));
  assert.equal(brief.calls.events[0].events[0].params.qualification_status, "pending_review");
  assert.equal(brief.res.body.trackSubmission, true);
  assert.equal(brief.calls.logs[0].name, "strata_enquiry_accepted");
  assert(brief.calls.body.includes(brief.calls.logs[0].reference));
  assert(!brief.calls.body.includes("Lead score"));
  assert(!("leadScore" in brief.res.body));
  const qaFields = {email: "advisory@stratasaudi.com", company: "Strata QA offline-001"};
  const qa = await run(enquiries[0], false, false, true, qaFields);
  assert.equal(qa.calls.mail, 1);
  assert.equal(qa.calls.logs[0].delivery, "inbox");
  assert.equal(qa.calls.smtp, 0);
  assert.equal(qa.calls.logs[0].name, "strata_enquiry_qa");
  assert.equal(qa.calls.logs[0].status, "internal_qa");
  assert.equal(qa.res.body.qaReference, qa.calls.logs[0].reference);
  assert(qa.calls.body.includes(qa.res.body.qaReference));
  assert.equal(qa.res.body.trackSubmission, false);
  assert.equal(qa.calls.events.length, 0);
  for (const mismatch of [
    {company: qaFields.company}, {email: qaFields.email},
    {...qaFields, company: "Strata QA"}, {...qaFields, company: "strata qa labelled"},
    {...qaFields, email: "advisory+test@stratasaudi.com"},
    {leadSource: "internal_qa", trackSubmission: false},
  ]) {
    const real = await run(enquiries[0], false, false, true, mismatch);
    assert.equal(real.res.body.trackSubmission, true);
    assert.equal(real.calls.mail, 1);
    assert.equal(real.calls.events.length, 1);
  }
  const saved = await run(enquiries[0], false, false, true, {website:"autofill"});
  assert.equal(saved.calls.quarantine, 1);
  assert.equal(saved.res.body.trackSubmission, false);
  assert.equal(saved.calls.events.length, 0);
  const emptyBot = await run("", false, false, true, {website: "bot"});
  assert.equal(emptyBot.res.body.trackSubmission, false);
  assert.equal(emptyBot.calls.mail + emptyBot.calls.quarantine, 0);
  for (const invalid of [{name:""}, {email:"invalid"}, {company:""}, {message:""}, {conflictCheckAcknowledged:false}]) {
    const response = await run(enquiries[0], false, false, true, invalid);
    assert.equal(response.res.statusCode, 422);
    assert.equal(response.calls.mail + response.calls.events.length + response.calls.logs.length, 0);
  }
  const ordinaryFailure = await run(enquiries[0], false, true, true);
  assert.equal(ordinaryFailure.res.statusCode, 500);
  assert.equal(ordinaryFailure.calls.logs.length + ordinaryFailure.calls.events.length, 0);
  const gaFailure = await run(enquiries[0], false, false, true, {}, true);
  assert.equal(gaFailure.res.statusCode, 200);
  assert.equal(gaFailure.calls.mail, 1);
  assert.equal(gaFailure.calls.logs.length, 1);
  const longQuestion = "a".repeat(5100) + " tail";
  const attributed = await run(longQuestion, false, false, true, {
    pageUrl:"https://www.stratasaudi.com/ar/contact?private-detail#private-detail",
    referrer:"https://example.com/private-detail",
    firstTouch: {campaign:"readiness", source:"test@example.com", referrer:"https://example.com/private-detail", landing_page:"https://www.stratasaudi.com/?private-detail"},
    gaClientId:"123.456", gaSessionId: "1712345678"
  });
  assert(attributed.calls.body.includes(longQuestion));
  assert(attributed.calls.body.includes("readiness"));
  assert(!attributed.calls.body.includes("private-detail"));
  const mp = attributed.calls.events[0];
  assert.equal(mp.client_id, "123.456");
  assert.equal(mp.events[0].params.session_id, 1712345678);
  assert.equal(mp.events[0].params.form_page, "https://www.stratasaudi.com/ar/contact");
  assert(!JSON.stringify(mp).includes("private-detail"));
  assert(!JSON.stringify(mp).includes("lead_score"));
  assert(!JSON.stringify(mp).includes(attributed.calls.logs[0].reference));
  assert(!("session_id" in brief.calls.events[0].events[0].params));
  const spam = await run(offers[0]);
  assert.equal(spam.res.statusCode, 200);
  assert.equal(spam.calls.quarantine, 1);
  assert.equal(spam.calls.mail, 0);
  assert.equal(spam.calls.inbox, 0);
  assert.equal(spam.calls.events.length, 0);
  assert.equal(spam.res.body.trackSubmission, false);
  assert.equal(spam.calls.logs[0].name, "strata_enquiry_quarantined");
  const fallback = await run(offers[1], true);
  assert.equal(fallback.calls.mail, 1);
  assert.equal(fallback.res.body.trackSubmission, false);
  assert.equal(fallback.calls.events.length, 0);
  assert.equal(fallback.res.statusCode, 200);
  const failed = await run(offers[1], true, true);
  assert.equal(failed.res.statusCode, 500);
  assert.equal(failed.calls.events.length, 0);
  for (const message of enquiries) {
    const result = await run(message);
    assert.equal(result.res.statusCode, 200);
    assert.equal(result.calls.quarantine, 0);
    assert.equal(result.calls.mail, 1);
    assert.equal(result.calls.events.length, 1);
    const event = result.calls.events[0].events[0];
    assert.equal(event.name, "lead_submission");
    assert.equal(event.params.qualification_status, "pending_review");
    assert(!JSON.stringify(event).includes(message));
  }
  console.log("Contact triage PASS: obvious offers, six-language/ambiguous client preservation, direct Inbox, lost acknowledgements, recoverable quarantine, SMTP fallback, failure and analytics privacy. No network or mail sent.");
})().catch((error) => { console.error(error); process.exitCode = 1; });
