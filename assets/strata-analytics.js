(function () {
  if (window.StrataTracking) return;
  if (new URLSearchParams(window.location.search).get("strata_qa") === "1") return;
  var gaClientId = "";
  var gaSessionId = "";
  var TOUCH_MAX_AGE_MS = 90 * 24 * 60 * 60 * 1000;
  var runtime = window.STRATA_RUNTIME_CONFIG || {};
  var dataLayer = (window.dataLayer = window.dataLayer || []);
  var SESSION_KEY = "strata_session_id";
  var FIRST_TOUCH_KEY = "strata_first_touch";
  var LATEST_TOUCH_KEY = "strata_latest_touch";
  var PENDING_EVENTS_KEY = "strata_pending_events";
  var PENDING_EVENT_MAX_AGE_MS = 15 * 60 * 1000;

  function storage(type) {
    try {
      return window[type];
    } catch (_error) {
      return null;
    }
  }

  function readJson(area, key) {
    if (!area) return null;
    try {
      var value = area.getItem(key);
      return value ? JSON.parse(value) : null;
    } catch (_error) {
      return null;
    }
  }

  function writeJson(area, key, value) {
    if (!area) return false;
    try {
      area.setItem(key, JSON.stringify(value));
      return true;
    } catch (_error) { return false; }
  }

  function safeUrl(value) {
    try {
      return new URL(value, window.location.href);
    } catch (_error) {
      return null;
    }
  }

  function referrerOrigin(value) {
    var parsed = value && safeUrl(value);
    return parsed && /^https?:$/.test(parsed.protocol) ? parsed.origin : "";
  }

  function publicPage(value) {
    var parsed = value && safeUrl(value);
    if (!parsed || parsed.origin !== window.location.origin || !/^\/[a-z0-9/-]*$/.test(parsed.pathname)) return "";
    return parsed.origin + parsed.pathname;
  }

  function campaignTag(value) {
    return typeof value === "string" && /^[a-z0-9][a-z0-9._-]{0,79}$/i.test(value) && !/\d{8}/.test(value) ? value : "";
  }

  function getSessionId() {
    try {
      var session = storage("sessionStorage");
      if (!session) return "";
      var existing = session.getItem(SESSION_KEY);
      if (existing && /^st_[a-z0-9]{1,12}_[a-z0-9]{1,16}$/.test(existing)) return existing;
      if (!window.crypto || typeof window.crypto.getRandomValues !== "function") return "";
      var values = new Uint32Array(2);
      window.crypto.getRandomValues(values);
      var suffix = Array.prototype.map.call(values, function (value) {
        return value.toString(36);
      }).join("");
      var next = "st_" + Date.now().toString(36) + "_" + suffix;
      session.setItem(SESSION_KEY, next);
      return next;
    } catch (_error) { return ""; }
  }

  function createTouchpoint(fields) {
    return {
      source: campaignTag(fields.source),
      medium: campaignTag(fields.medium),
      campaign: campaignTag(fields.campaign),
      referrer: referrerOrigin(fields.referrer),
      landing_page: publicPage(fields.landing_page || window.location.href),
      captured_at: fields.captured_at || new Date().toISOString(),
    };
  }

  function readTouchpoint(area, key) {
    var stored = readJson(area, key);
    if (!stored) return null;
    var age = Date.now() - Date.parse(stored.captured_at);
    if (!Number.isFinite(age) || age < 0 || age > TOUCH_MAX_AGE_MS) return null;
    var cleaned = createTouchpoint(stored);
    if (JSON.stringify(cleaned) !== JSON.stringify(stored)) writeJson(area, key, cleaned);
    return cleaned;
  }

  function touchpoint() {
    var search = new URLSearchParams(window.location.search || "");
    var source = campaignTag(search.get("utm_source"));
    var medium = campaignTag(search.get("utm_medium"));
    var campaign = campaignTag(search.get("utm_campaign"));
    var referrer = referrerOrigin(document.referrer);
    var external = referrer && referrer !== window.location.origin;
    if (!(source || medium || campaign || external)) return null;
    return createTouchpoint({
      source: source || (external ? safeUrl(referrer).hostname : ""),
      medium: medium || (external ? "referral" : ""),
      campaign: campaign,
      referrer: referrer,
    });
  }

  function directTouchpoint() {
    return createTouchpoint({
      source: "direct",
      medium: "none",
      campaign: "",
      referrer: "",
    });
  }

  function attribution() {
    var local = storage("localStorage");
    var first = readTouchpoint(local, FIRST_TOUCH_KEY);
    var latest = readTouchpoint(local, LATEST_TOUCH_KEY);
    var current = touchpoint();
    if (current) {
      if (!first) {
        first = current;
        writeJson(local, FIRST_TOUCH_KEY, current);
      }
      latest = current;
      writeJson(local, LATEST_TOUCH_KEY, current);
    }

    if (!first) {
      first = directTouchpoint();
      writeJson(local, FIRST_TOUCH_KEY, first);
    }

    if (!latest) {
      latest = first;
      writeJson(local, LATEST_TOUCH_KEY, latest);
    }

    return {
      session_id: getSessionId(),
      ga_client_id: gaClientId,
      ga_session_id: gaSessionId,
      page_url: publicPage(window.location.href),
      referrer: referrerOrigin(document.referrer),
      first_touch: first,
      latest_touch: latest,
    };
  }

  function buildBase() {
    var touch = attribution();
    return {
      page_location: touch.page_url,
      page_path: touch.page_url ? window.location.pathname : "",
      page_title: document.title,
      page_referrer: touch.referrer,
      first_touch_source: touch.first_touch && touch.first_touch.source ? touch.first_touch.source : "",
      first_touch_medium: touch.first_touch && touch.first_touch.medium ? touch.first_touch.medium : "",
      first_touch_campaign: touch.first_touch && touch.first_touch.campaign ? touch.first_touch.campaign : "",
      latest_touch_source: touch.latest_touch && touch.latest_touch.source ? touch.latest_touch.source : "",
      latest_touch_medium: touch.latest_touch && touch.latest_touch.medium ? touch.latest_touch.medium : "",
      latest_touch_campaign: touch.latest_touch && touch.latest_touch.campaign ? touch.latest_touch.campaign : "",
    };
  }

  function initGa() {
    if (!runtime.gaMeasurementId) return;
    if (!document.querySelector("[data-strata-ga='true']")) {
      var script = document.createElement("script");
      script.async = true;
      script.dataset.strataGa = "true";
      script.src = "https://www.googletagmanager.com/gtag/js?id=" + encodeURIComponent(runtime.gaMeasurementId);
      document.head.appendChild(script);
    }

    window.gtag = window.gtag || function () { dataLayer.push(arguments); };
    window.gtag("consent", "default", {
      analytics_storage: "granted",
      ad_storage: "denied",
      ad_user_data: "denied",
      ad_personalization: "denied",
    });
    window.gtag("set", "ads_data_redaction", true);
    window.gtag("js", new Date());
    var config = {
      debug_mode: runtime.gaDebugMode === true,
      anonymize_ip: true,
      allow_google_signals: false,
      allow_ad_personalization_signals: false,
      send_page_view: false,
      page_location: publicPage(window.location.href),
      page_referrer: referrerOrigin(document.referrer),
    };
    // Preserve safe campaign tags even though page_location excludes every query parameter.
    var query = new URLSearchParams(window.location.search);
    ["source", "medium", "campaign"].forEach(function (tag) {
      var value = campaignTag(query.get("utm_" + tag));
      if (value) config[tag === "campaign" ? "campaign_name" : "campaign_" + tag] = value;
    });
    window.gtag("config", runtime.gaMeasurementId, config);
  }

  function requestGaIds() {
    if (!runtime.gaMeasurementId || typeof window.gtag !== "function") return;
    window.gtag("get", runtime.gaMeasurementId, "client_id", function (id) { gaClientId = id || ""; });
    window.gtag("get", runtime.gaMeasurementId, "session_id", function (id) { gaSessionId = id || ""; });
  }

  function queuePendingEvent(name, payload) {
    var session = storage("sessionStorage");
    var existing = readJson(session, PENDING_EVENTS_KEY);

    if (!session) return false;
    if (!Array.isArray(existing)) existing = [];

    existing.push({
      name: name,
      payload: payload || {},
      created_at: Date.now(),
    });
    return writeJson(session, PENDING_EVENTS_KEY, existing);
  }

  function pushEvent(name, payload) {
    var body = Object.assign({ event: name }, buildBase(), payload || {});
    if (typeof window.gtag === "function" && runtime.gaMeasurementId) {
      var gtagBody = Object.assign({}, body);
      delete gtagBody.event;
      window.gtag("event", name, gtagBody);
    }
  }

  function flushPendingEvents() {
    var session = storage("sessionStorage");
    var pending = readJson(session, PENDING_EVENTS_KEY);

    if (!session || !Array.isArray(pending) || pending.length === 0) return;

    try { session.removeItem(PENDING_EVENTS_KEY); } catch (_error) { return; }
    pending.forEach(function (item) {
      if (!item || !item.name) return;
      if (item.created_at && Date.now() - Number(item.created_at) > PENDING_EVENT_MAX_AGE_MS) return;
      pushEvent(item.name, item.payload || {});
    });
  }

  function markPageView() {
    // GA4 owns its session ID; count each document load, including revisits.
    pushEvent("page_view", {
      page_template: document.body.getAttribute("data-page-template") || "default",
    });
  }

  function bindClicks() {
    document.addEventListener("click", function (event) {
      var link = event.target.closest("a, button");
      if (!link) return;
      var href = link.getAttribute("href") || "";
      var label = (link.textContent || "").trim();

      if (/^mailto:/i.test(href)) {
        pushEvent("contact_click", { contact_method: "email" });
        return;
      }
      if (/^tel:/i.test(href)) {
        pushEvent("contact_click", { contact_method: "phone" });
        return;
      }
      var contactUrl = safeUrl(href);
      if (contactUrl && contactUrl.hostname === "wa.me") {
        pushEvent("whatsapp_click", {
          contact_method: "whatsapp",
          click_source: "strata_saudi_website",
        });
        return;
      }

      if (link.hasAttribute("data-cta") && link.getAttribute("type") !== "submit") {
        pushEvent("cta_click", {
          cta_label: label,
          cta_variant: link.getAttribute("data-cta"),
          cta_href: publicPage(href),
        });
      }
    });
  }

  initGa();
  bindClicks();
  markPageView();
  requestGaIds();
  flushPendingEvents();

  window.StrataTracking = {
    attribution: attribution,
    pushEvent: pushEvent,
    queuePendingEvent: queuePendingEvent,
  };
})();
