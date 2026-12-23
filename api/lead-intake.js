const crypto = require("crypto");
const net = require("net");
const tls = require("tls");
const { APPROVED_BUSINESS_MAILBOX, mailboxConfig } = require("../lib/private-email-client");
const { classifyContactIntent } = require("../lib/contact-intent");
const { setSecurityHeaders } = require("../lib/security-headers");

const MAX_BODY_BYTES = 32 * 1024;
const RATE_LIMIT_WINDOW_MS = 10 * 60 * 1000;
const RATE_LIMIT_MAX_REQUESTS = 12;
const rateLimitStore = new Map();
const ALLOWED_MANDATE_TYPES = new Set([
  "pre_contract_risk_review",
  "project_risk_oversight",
  "pre_litigation_advisory",
  "technical_opinion",
  "vendor_risk_assessment",
  "board_risk_briefing",
]);
const ALLOWED_COUNTERPARTY_TYPES = new Set([
  "epc",
  "developer",
  "law_firm",
  "investor",
  "board",
  "other",
]);
const ALLOWED_URGENCY = new Set(["immediate", "this_month", "this_quarter", "monitoring"]);
const ALLOWED_PROJECT_VALUE_BANDS = new Set([
  "under_50m",
  "50m_250m",
  "250m_500m",
  "500m_plus",
]);
const ALLOWED_PROJECT_STAGES = new Set([
  "pre_tender",
  "tender",
  "pre_contract_award",
  "live_project",
  "claim_dispute_pre_litigation",
]);

function json(res, statusCode, payload) {
  res.statusCode = statusCode;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.end(JSON.stringify(payload));
}

function sanitize(value, maxLength) {
  return String(value || "")
    .replace(/\u0000/g, "")
    .trim()
    .slice(0, maxLength || 4000);
}

function assertApprovedBusinessMailbox(value, label) {
  const normalized = sanitize(value, 255).toLowerCase();
  if (!normalized) {
    throw new Error(`${label} is not configured.`);
  }
  if (normalized !== APPROVED_BUSINESS_MAILBOX) {
    throw new Error(
      `${label} must use the approved Strata business mailbox ${APPROVED_BUSINESS_MAILBOX}.`,
    );
  }
  return normalized;
}

function sanitizeBoolean(value) {
  return value === true || value === "true";
}

function sanitizeEnum(value, allowedValues) {
  const normalized = sanitize(value, 255);
  if (!normalized) return "";
  return allowedValues.has(normalized) ? normalized : "";
}

function campaignTag(value) {
  return typeof value === "string" && /^[a-z0-9][a-z0-9._-]{0,79}$/i.test(value) && !/\d{8}/.test(value) ? value : "";
}

function referrerOrigin(value) {
  try {
    const parsed = new URL(value);
    return /^https?:$/.test(parsed.protocol) ? parsed.origin : "";
  } catch (_) { return ""; }
}

function normalizeTouchpoint(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return {
    source: campaignTag(value.source),
    medium: campaignTag(value.medium),
    campaign: campaignTag(value.campaign),
    referrer: referrerOrigin(value.referrer),
    landing_page: normalizePublicUrl(value.landing_page),
    captured_at: /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value.captured_at) ? value.captured_at : "",
  };
}

function isAllowedOrigin(origin, host) {
  if (!origin) return true;
  if (/^https?:\/\/localhost(?::\d+)?$/i.test(origin)) return true;
  if (/^https?:\/\/127\.0\.0\.1(?::\d+)?$/i.test(origin)) return true;
  if (/^https:\/\/([a-z0-9-]+\.)*stratasaudi\.com$/i.test(origin)) return true;
  if (
    host &&
    /\.vercel\.app$/i.test(host) &&
    origin.toLowerCase() === `https://${String(host).toLowerCase()}`
  ) {
    return true;
  }
  return false;
}

function getCorsOrigin(origin, host) {
  if (origin && isAllowedOrigin(origin, host)) return origin;
  return "https://www.stratasaudi.com";
}

function clientIp(req) {
  const forwarded = String(req.headers["x-forwarded-for"] || "")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);
  return forwarded[0] || sanitize(req.socket?.remoteAddress, 255) || "unknown";
}

function assertRateLimit(req) {
  const key = clientIp(req);
  const now = Date.now();
  const existing = rateLimitStore.get(key) || [];
  const fresh = existing.filter((timestamp) => now - timestamp < RATE_LIMIT_WINDOW_MS);
  if (fresh.length >= RATE_LIMIT_MAX_REQUESTS) {
    const retryAfterSeconds = Math.ceil(
      (RATE_LIMIT_WINDOW_MS - (now - fresh[0])) / 1000,
    );
    const error = new Error("Too many lead-intake attempts. Please retry later.");
    error.statusCode = 429;
    error.retryAfterSeconds = retryAfterSeconds;
    throw error;
  }
  fresh.push(now);
  rateLimitStore.set(key, fresh);
}

function assertJsonRequest(req) {
  const contentType = String(req.headers["content-type"] || "").toLowerCase();
  if (!contentType.includes("application/json")) {
    const error = new Error("Content-Type must be application/json.");
    error.statusCode = 415;
    throw error;
  }
}

function normalizePublicUrl(value, contactOnly = false) {
  if (!value) return "";
  try {
    const parsed = new URL(value, "https://www.stratasaudi.com");
    if (parsed.origin !== "https://www.stratasaudi.com") return "";
    const valid = contactOnly
      ? /^\/(?:(?:ar|de|es|fr|it)\/)?contact\/?$/
      : /^\/[a-z0-9/-]*$/;
    if (valid.test(parsed.pathname)) return parsed.origin + parsed.pathname;
  } catch (_) {}
  return "";
}

async function readJsonBody(req) {
  const chunks = [];
  let totalBytes = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
    totalBytes += buffer.length;
    if (totalBytes > MAX_BODY_BYTES) {
      const error = new Error("Payload too large.");
      error.statusCode = 413;
      throw error;
    }
    chunks.push(buffer);
  }
  const raw = Buffer.concat(chunks).toString("utf8");
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch (_error) {
    const error = new Error("Invalid JSON payload.");
    error.statusCode = 400;
    throw error;
  }
}

function validate(payload) {
   const errors = {};
   if (!payload.name) errors.name = "Please provide your full name.";
   if (!payload.email) errors.email = "Please provide your business email address.";
   if (payload.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(payload.email)) {
     errors.email = "Please enter a valid email format.";
   }
   if (!payload.company) errors.company = "Please provide your company or organization name.";
   if (!payload.message) errors.message = "Please describe your project exposure and the judgment you require.";
   if (!payload.conflictCheckAcknowledged) {
     errors.conflictCheckAcknowledged = "Please acknowledge that mandate review is subject to conflict and fit checks.";
   }
   if (payload.mandateType && !ALLOWED_MANDATE_TYPES.has(payload.mandateType)) {
     errors.mandateType = "Please choose a valid mandate type.";
   }
   if (payload.counterpartyType && !ALLOWED_COUNTERPARTY_TYPES.has(payload.counterpartyType)) {
     errors.counterpartyType = "Please choose a valid counterparty category.";
   }
   if (payload.urgency && !ALLOWED_URGENCY.has(payload.urgency)) {
     errors.urgency = "Please choose a valid urgency level.";
   }
   if (payload.projectValueBand && !ALLOWED_PROJECT_VALUE_BANDS.has(payload.projectValueBand)) {
     errors.projectValueBand = "Please choose a valid project value band.";
   }
   if (payload.projectStage && !ALLOWED_PROJECT_STAGES.has(payload.projectStage)) {
     errors.projectStage = "Please choose a valid project stage.";
   }
   return errors;
 }

function buildClientCookie(name, value) {
  return (
    `${name}=${encodeURIComponent(String(value))}; Path=/; Max-Age=300; SameSite=Strict; Secure`
  );
}

function serializeTouchpoint(label, touchpoint) {
  if (!touchpoint) return [];
  return [
    [`${label} source`, touchpoint.source || "direct / unknown"],
    [`${label} medium`, touchpoint.medium || ""],
    [`${label} campaign`, touchpoint.campaign || ""],
    [`${label} referrer`, touchpoint.referrer || ""],
    [`${label} landing page`, touchpoint.landing_page || ""],
    [`${label} captured at`, touchpoint.captured_at || ""],
  ];
}

function buildMessage(payload) {
  const rows = [
    ["Submitted at", new Date().toISOString()],
    ["Enquiry reference", payload.reference || ""],
    ["Name", payload.name],
    ["Email", payload.email],
    ["Role", payload.role || ""],
    ["Company", payload.company],
    ["Country", payload.country],
    ["Counterparty type", payload.counterpartyType],
    ["Mandate type", payload.mandateType],
    ["Project stage", payload.projectStage || ""],
    ["Project value band", payload.projectValueBand || ""],
    ["Urgency", payload.urgency || ""],
    ["Confidentiality required", payload.confidentialityRequired ? "Yes" : "No"],
    ["Conflict acknowledgement", payload.conflictCheckAcknowledged ? "Yes" : "No"],
    ["Lead source", payload.leadSource || "website_confidential_enquiry"],
    ["Page URL", payload.pageUrl || "https://www.stratasaudi.com/contact"],
    ["Session ID", payload.sessionId || ""],
    ["Referrer", payload.referrer || ""],
    ["User agent", payload.userAgent || "unknown"],
    ["Qualification status", payload.qualificationStatus || "pending_review"],
    ...serializeTouchpoint("First touch", payload.firstTouch),
    ...serializeTouchpoint("Latest touch", payload.latestTouch),
  ];

  const text = [
    "New Strata Saudi confidential enquiry",
    "",
    ...rows.map(([label, value]) => `${label}: ${value}`),
    "",
    "Context:",
    payload.message,
  ].join("\n");

  const html =
    '<h2>New Strata Saudi confidential enquiry</h2>' +
    '<table cellspacing="0" cellpadding="8" border="1" style="border-collapse:collapse;border-color:#ddd;"><tbody>' +
    rows
      .map(([label, value]) => {
        return `<tr><th align="left" style="background:#f7f7f7;">${label}</th><td>${String(
          value || "",
        )
          .replace(/&/g, "&amp;")
          .replace(/</g, "&lt;")
          .replace(/>/g, "&gt;")}</td></tr>`;
      })
      .join("") +
    "</tbody></table>" +
    `<h3>Context</h3><p>${payload.message
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/\n/g, "<br>")}</p>`;

  return { text, html };
}

function encodeHeader(value) {
  const text = sanitize(value, 500);
  if (/^[\x20-\x7e]*$/.test(text)) return text.replace(/[\r\n]+/g, " ");
  return `=?UTF-8?B?${Buffer.from(text, "utf8").toString("base64")}?=`;
}

function smtpAddress(value) {
  const address = sanitize(value, 255);
  if (!/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(address)) {
    throw new Error("Invalid email address for SMTP envelope.");
  }
  return address;
}

// Fold both alternatives into MIME-safe lines. A single long HTML table row
// can otherwise be rewritten by the relay after the message is signed.
function mimeBody(value) {
  const normalized = String(value || "").replace(/\r\n?|\n/g, "\r\n");
  return (Buffer.from(normalized, "utf8").toString("base64").match(/.{1,76}/g) || []).join("\r\n");
}

function buildRawEmail({ from, to, replyTo, subject, text, html, messageId = crypto.randomUUID() }) {
  const boundary = `strata-${Date.now()}-${crypto.randomBytes(16).toString("hex")}`;
  return [
    `Date: ${new Date().toUTCString()}`,
    `Message-ID: <${messageId}@stratasaudi.com>`,
    `From: "Strata Saudi Website" <${smtpAddress(from)}>`,
    `To: <${smtpAddress(to)}>`,
    `Reply-To: <${smtpAddress(replyTo)}>`,
    `Subject: ${encodeHeader(subject)}`,
    "MIME-Version: 1.0",
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
    "",
    `--${boundary}`,
    "Content-Type: text/plain; charset=UTF-8",
    "Content-Transfer-Encoding: base64",
    "",
    mimeBody(text),
    "",
    `--${boundary}`,
    "Content-Type: text/html; charset=UTF-8",
    "Content-Transfer-Encoding: base64",
    "",
    mimeBody(html),
    "",
    `--${boundary}--`,
    "",
  ].join("\r\n");
}

function createLineReader(socket) {
  let buffer = "";
  const waiters = [];
  let failure;
  function fail() {
    failure = new Error("SMTP connection closed.");
    while (waiters.length) waiters.shift().reject(failure);
  }
  socket.once("error", fail);
  socket.once("close", fail);

  socket.on("data", (chunk) => {
    buffer += chunk.toString("utf8");
    flush();
  });

  function flush() {
    while (waiters.length > 0) {
      const index = buffer.indexOf("\n");
      if (index < 0) return;
      const line = buffer.slice(0, index + 1);
      buffer = buffer.slice(index + 1);
      waiters.shift().resolve(line.replace(/\r?\n$/, ""));
    }
  }

  return function readLine() {
    return new Promise((resolve, reject) => {
      if (failure) return reject(failure);
      waiters.push({ resolve, reject });
      flush();
    });
  };
}

async function readSmtpResponse(readLine) {
  const lines = [];
  while (true) {
    const line = await readLine();
    lines.push(line);
    if (/^\d{3} /.test(line)) break;
  }
  const code = Number(lines[0].slice(0, 3));
  return { code, message: lines.join("\n") };
}

async function expectSmtp(readLine, expectedCodes, commandLabel) {
  const response = await readSmtpResponse(readLine);
  if (!expectedCodes.includes(response.code)) {
    throw new Error(`${commandLabel} failed with SMTP ${response.code}: ${response.message}`);
  }
  return response;
}

function writeSmtp(socket, command) {
  socket.write(`${command}\r\n`);
}

function connectSmtp({ host, port, secure }) {
  return new Promise((resolve, reject) => {
    const socket = secure
      ? tls.connect({ host, port, servername: host })
      : net.connect({ host, port });
    socket.once("connect", () => resolve(socket));
    socket.once("secureConnect", () => resolve(socket));
    socket.once("error", reject);
    socket.setTimeout(15000, () => {
      socket.destroy(new Error("SMTP connection timed out."));
    });
  });
}

async function sendSmtpMail({ host, port, secure, user, pass, from, to, replyTo, subject, text, html, messageId }) {
  let socket = await connectSmtp({ host, port, secure });
  let readLine = createLineReader(socket);

  try {
    await expectSmtp(readLine, [220], "SMTP greeting");
    writeSmtp(socket, "EHLO www.stratasaudi.com");
    await expectSmtp(readLine, [250], "EHLO");

    if (!secure && port === 587) {
      writeSmtp(socket, "STARTTLS");
      await expectSmtp(readLine, [220], "STARTTLS");
      socket = tls.connect({ socket, servername: host });
      readLine = createLineReader(socket);
      writeSmtp(socket, "EHLO www.stratasaudi.com");
      await expectSmtp(readLine, [250], "EHLO after STARTTLS");
    }

    writeSmtp(socket, "AUTH LOGIN");
    await expectSmtp(readLine, [334], "AUTH LOGIN");
    writeSmtp(socket, Buffer.from(user, "utf8").toString("base64"));
    await expectSmtp(readLine, [334], "SMTP username");
    writeSmtp(socket, Buffer.from(pass, "utf8").toString("base64"));
    await expectSmtp(readLine, [235], "SMTP password");

    writeSmtp(socket, `MAIL FROM:<${smtpAddress(from)}>`);
    await expectSmtp(readLine, [250], "MAIL FROM");
    writeSmtp(socket, `RCPT TO:<${smtpAddress(to)}>`);
    await expectSmtp(readLine, [250, 251], "RCPT TO");
    writeSmtp(socket, "DATA");
    await expectSmtp(readLine, [354], "DATA");
    socket.write(`${buildRawEmail({ from, to, replyTo, subject, text, html, messageId })}.\r\n`);
    await expectSmtp(readLine, [250], "message body");
    writeSmtp(socket, "QUIT");
  } finally {
    socket.end();
  }
}

function enquiryEnvelope(payload) {
  return {
    from: APPROVED_BUSINESS_MAILBOX,
    to: APPROVED_BUSINESS_MAILBOX,
    replyTo: payload.email,
    // Only the server creates references. Keep one ID across both delivery paths.
    messageId: payload.reference,
    subject: payload.qualificationStatus === "internal_qa"
      ? "[Strata QA] " + payload.reference
      : "New Strata Saudi enquiry from " + payload.company,
    ...buildMessage(payload),
  };
}

async function sendLeadEmail(payload) {
  const host =
    sanitize(process.env.SMTP_HOST, 255) ||
    sanitize(process.env.PRIVATE_EMAIL_SMTP_HOST, 255) ||
    "mail.privateemail.com";
  const port = Number(
    sanitize(process.env.SMTP_PORT, 8) || sanitize(process.env.PRIVATE_EMAIL_SMTP_PORT, 8) || 465,
  );
  const secureSource =
    sanitize(process.env.SMTP_SECURE, 8) || sanitize(process.env.PRIVATE_EMAIL_SMTP_SECURE, 8);
  const secure = secureSource ? secureSource.toLowerCase() !== "false" : true;
  const user =
    sanitize(process.env.SMTP_USER, 255) ||
    sanitize(process.env.PRIVATE_EMAIL_SMTP_USER, 255) ||
    sanitize(process.env.CONTACT_EMAIL, 255);
  const pass =
    sanitize(process.env.SMTP_PASS, 255) || sanitize(process.env.PRIVATE_EMAIL_SMTP_PASS, 255);
  const approvedUser = assertApprovedBusinessMailbox(user, "SMTP_USER");
  const destination = assertApprovedBusinessMailbox(
    sanitize(process.env.CONTACT_DESTINATION, 255) || APPROVED_BUSINESS_MAILBOX,
    "CONTACT_DESTINATION",
  );
  const fromAddress = assertApprovedBusinessMailbox(
    sanitize(process.env.CONTACT_FROM, 255) || approvedUser || destination,
    "CONTACT_FROM",
  );

  if (!host || !user || !pass) {
    throw new Error("SMTP credentials are not configured.");
  }

  await sendSmtpMail({
    ...enquiryEnvelope(payload),
    host,
    port,
    secure,
    user: approvedUser,
    pass,
    from: fromAddress,
    to: destination,
  });
}

async function withMailbox(action) {
  const { ImapFlow } = require("imapflow");
  const config = mailboxConfig();
  if (config.imap.auth.user !== APPROVED_BUSINESS_MAILBOX || !config.imap.secure || !config.imap.auth.pass) {
    throw new Error("Strata mailbox connection unavailable.");
  }
  const client = new ImapFlow({
    ...config.imap, logger: false, disableAutoIdle: true,
    connectionTimeout: 5000, greetingTimeout: 5000, socketTimeout: 7000,
  });
  // Connection errors also reject active commands. Do not log mail or credentials.
  client.on("error", () => client.close());
  try {
    await client.connect();
    return await action(client);
  } finally {
    // A failed logout must never trigger a second delivery.
    await client.logout().catch(() => {});
  }
}

async function quarantineSolicitation(payload) {
  return withMailbox(async (client) => {
    const folders = await client.list();
    const junk = folders.find((folder) => folder.specialUse === "\\Junk");
    if (!junk) throw new Error("Spam folder unavailable");
    const result = await client.append(junk.path, buildRawEmail({
      ...enquiryEnvelope(payload),
      subject: `[Review: unsolicited offer] Strata enquiry from ${payload.company}`,
    }), ["$Junk"]);
    if (!result) throw new Error("Spam retention failed");
  });
}

async function storeEnquiry(payload) {
  const raw = buildRawEmail(enquiryEnvelope(payload));
  let attempted = false;
  try {
    const saved = await withMailbox(async (client) => {
      attempted = true;
      return client.append("INBOX", raw, []);
    });
    if (saved) return;
  } catch (error) {
    // A disconnect after APPEND can lose the acknowledgement. Check only this
    // submission's Message-ID before falling back to a second transport.
    if (attempted && !["NO", "BAD"].includes(error.responseStatus)) {
      const found = await withMailbox(async (client) => {
        await client.mailboxOpen("INBOX", { readOnly: true });
        const ids = await client.search({
          header: { "Message-ID": `<${payload.reference}@stratasaudi.com>` },
        }, { uid: true });
        return ids && ids.length > 0;
      });
      if (found) return;
    }
    throw error;
  }
  throw new Error("Inbox retention failed");
}

async function sendGa4MeasurementProtocolEvent(payload) {
  if (payload.qualificationStatus !== "pending_review") return;
  const measurementId = process.env.GA_MEASUREMENT_ID;
  const apiSecret = process.env.GA_API_SECRET;
  
  if (!measurementId || !apiSecret) {
    // Silently fail if not configured - don't break lead submission
    return;
  }

  try {
    const url = `https://www.google-analytics.com/mp/collect?measurement_id=${encodeURIComponent(measurementId)}&api_secret=${encodeURIComponent(apiSecret)}`;
    
    // Only a native GA identifier pair can associate a browser session.
    const eventData = {
      client_id: payload.gaClientId || generateRandomClientId(),
      events: [{
        name: "lead_submission",
        params: {
          ...(payload.gaClientId && payload.gaSessionId ? { session_id: Number(payload.gaSessionId) } : {}),
          engagement_time_msec: 1,
          mandate_type: payload.mandateType,
          urgency: payload.urgency,
          confidentiality_required: payload.confidentialityRequired ? 1 : 0,
          counterparty_type: payload.counterpartyType,
          project_value_band: payload.projectValueBand || "",
          qualification_status: "pending_review",
          form_page: payload.pageUrl
        }
      }]
    };

    const response = await fetch(url, {
      method: 'POST',
      signal: AbortSignal.timeout(1500),
      headers: {
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(eventData)
    });

    if (!response.ok) {
      console.warn('GA4 Measurement Protocol event failed:', response.status, response.statusText);
    }
  } catch (error) {
    // Don't break lead submission if analytics fails
    console.warn('strata_contact_ga4_unavailable');
  }
}

function generateRandomClientId() {
  return crypto.randomBytes(16).toString("hex");
}

module.exports = async (req, res) => {
  setSecurityHeaders(res, { cache: false });
  const requestOrigin = String(req.headers.origin || "");
  const requestHost = String(req.headers.host || "");
  const allowedOrigin = getCorsOrigin(requestOrigin, requestHost);
  res.setHeader("Access-Control-Allow-Origin", allowedOrigin);
  res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
  res.setHeader("Vary", "Origin");
  res.setHeader("Cache-Control", "no-store");

  if (req.method === "OPTIONS") {
    res.statusCode = 204;
    res.end();
    return;
  }

  if (req.method !== "POST") {
    json(res, 405, { ok: false, error: "Method not allowed." });
    return;
  }

  try {
    if (!isAllowedOrigin(requestOrigin, requestHost)) {
      json(res, 403, { ok: false, error: "Origin not allowed." });
      return;
    }
    assertRateLimit(req);
    assertJsonRequest(req);

    const body = await readJsonBody(req);
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      json(res, 400, { ok: false, error: "Invalid JSON payload." });
      return;
    }

    const payload = {
      name: sanitize(body.name, 255),
      email: sanitize(body.email, 255),
      role: sanitize(body.role, 255),
      company: sanitize(body.company, 255),
      country: sanitize(body.country, 255),
      counterpartyType: sanitizeEnum(body.counterpartyType, ALLOWED_COUNTERPARTY_TYPES),
      mandateType: sanitizeEnum(body.mandateType, ALLOWED_MANDATE_TYPES),
      projectStage: sanitizeEnum(body.projectStage, ALLOWED_PROJECT_STAGES),
      projectValueBand: sanitizeEnum(body.projectValueBand, ALLOWED_PROJECT_VALUE_BANDS),
      urgency: sanitizeEnum(body.urgency, ALLOWED_URGENCY),
      message: sanitize(body.message, MAX_BODY_BYTES),
      confidentialityRequired: sanitizeBoolean(body.confidentialityRequired),
      conflictCheckAcknowledged: sanitizeBoolean(body.conflictCheckAcknowledged),
      leadSource: sanitize(body.leadSource, 255),
      pageUrl: normalizePublicUrl(body.pageUrl, true) || "https://www.stratasaudi.com/contact",
      referrer: referrerOrigin(body.referrer),
      sessionId: /^st_[a-z0-9]{1,12}_[a-z0-9]{1,16}$/.test(body.sessionId) ? String(body.sessionId) : "",
      gaClientId: /^\d{1,12}\.\d{1,12}$/.test(body.gaClientId) ? String(body.gaClientId) : "",
      gaSessionId: /^[1-9]\d{0,11}$/.test(body.gaSessionId) ? String(body.gaSessionId) : "",
      firstTouch: normalizeTouchpoint(body.firstTouch),
      latestTouch: normalizeTouchpoint(body.latestTouch),
      userAgent: sanitize(req.headers["user-agent"], 1000),
    };

    const qa = body.email === APPROVED_BUSINESS_MAILBOX && typeof body.company === "string" &&
      /^Strata QA \S/.test(body.company);
    // Autofill sometimes populates hidden fields. Retain valid submissions for review.
    payload.qualificationStatus = qa ? "internal_qa"
      : body.website ? "suspected_solicitation" : classifyContactIntent(payload.message);

    const errors = validate(payload);
    if (Object.keys(errors).length > 0) {
      if (body.website) return json(res, 200, { ok: true, trackSubmission: false });
      json(res, 422, { ok: false, errors });
      return;
    }

    payload.reference = crypto.randomUUID();
    let delivery = "smtp";
    if (payload.qualificationStatus === "suspected_solicitation") {
      try {
        await quarantineSolicitation(payload);
        delivery = "junk";
      } catch (_error) {
        // Preserve the enquiry if the recoverable spam folder is unavailable.
        console.warn("strata_contact_quarantine_fallback");
        await sendLeadEmail(payload);
      }
    } else {
      try {
        await storeEnquiry(payload);
        delivery = "inbox";
      } catch (_error) {
        console.warn("strata_contact_inbox_fallback");
        await sendLeadEmail(payload);
      }
    }

    const trackSubmission = payload.qualificationStatus === "pending_review";
    const logName = qa ? "strata_enquiry_qa"
      : trackSubmission ? "strata_enquiry_accepted" : "strata_enquiry_quarantined";
    console.info?.(logName, {
      reference: payload.reference, delivery, status: payload.qualificationStatus,
    });
    if (trackSubmission) {
      await sendGa4MeasurementProtocolEvent(payload);
      const cookies = [
        buildClientCookie("strata_mandate_type", payload.mandateType),
        buildClientCookie("strata_counterparty_type", payload.counterpartyType),
      ];
      if (payload.confidentialityRequired) {
        cookies.push(buildClientCookie("strata_confidentiality_required", "true"));
      }
      res.setHeader("Set-Cookie", cookies);
    }

    json(res, 200, {
      ok: true,
      trackSubmission,
      ...(qa ? { qaReference: payload.reference } : {}),
      message: "Confidential enquiry received. Strata Saudi will review mandate fit and respond promptly.",
    });
  } catch (error) {
    if (error && error.retryAfterSeconds) {
      res.setHeader("Retry-After", String(error.retryAfterSeconds));
    }
    const statusCode =
      error && Number.isInteger(error.statusCode) ? error.statusCode : 500;
    console.error("strata_contact_api_error", {
      type: error && error.name ? error.name : "Error",
      statusCode,
    });
    json(res, statusCode, {
      ok: false,
      error:
        statusCode >= 500
          ? "We could not send your enquiry right now. Please email advisory@stratasaudi.com directly."
          : error.message,
    });
  }
};
