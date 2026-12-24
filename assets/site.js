(function () {
  var runtime = window.STRATA_RUNTIME_CONFIG || {};
  function escapeHtml(value) {
    return String(value || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function safeAbsoluteUrl(value, fallback) {
    try {
      var parsed = new URL(String(value || fallback || ""), window.location.origin);
      if (parsed.protocol === "https:") return parsed.toString();
    } catch (_error) {}
    return fallback;
  }

  function safeEmail(value, fallback) {
    var next = String(value || "").trim().toLowerCase();
    if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(next)) return next;
    return fallback;
  }

  function safePhone(value, fallback) {
    var next = String(value || "").trim();
    return next === fallback ? next : fallback;
  }

  function safeWhatsAppUrl(value, fallback) {
    try {
      var parsed = new URL(String(value || fallback || ""));
      if (parsed.protocol === "https:" && parsed.hostname === "wa.me" && parsed.pathname === "/966500067865") {
        return parsed.toString();
      }
    } catch (_error) {}
    return fallback;
  }

  function injectShell() {
    var footerTarget = document.querySelector("[data-site-shell='footer']");
    var year = new Date().getFullYear();
    var linkedIn = safeAbsoluteUrl(
      runtime.linkedinCompanyUrl,
      "https://www.linkedin.com/company/stratasaudi",
    );
    var contactEmail = safeEmail(runtime.contactEmail, "advisory@stratasaudi.com");
    var contactPhone = safePhone(runtime.contactPhone, "+966500067865");
    var contactPhoneDisplay = safePhone(runtime.contactPhoneDisplay, "+966 50 006 7865");
    var whatsappUrl = safeWhatsAppUrl(
      runtime.whatsappUrl,
      "https://wa.me/966500067865?text=Hello%20Strata%20Risk%20Advisory.%20I%20am%20contacting%20you%20through%20the%20Strata%20Saudi%20website%20regarding%20an%20enquiry.",
    );

    if (footerTarget) {
      footerTarget.innerHTML =
        '<footer class="site-footer">' +
        '  <div class="footer__inner">' +
        '    <div class="footer__column">' +
        '      <div class="wordmark">' +
        '        <span class="wordmark__name">Strata Saudi</span>' +
        '        <span class="wordmark__tag">Selective advisory for Saudi project exposure</span>' +
        "      </div>" +
        '      <p>Independent technical advisory for contract risk, project risk, dispute-readiness, and premium mandate structuring in the Kingdom of Saudi Arabia.</p>' +
        '      <p><a href="' + escapeHtml(linkedIn) + '">LinkedIn</a> | <a href="tel:' + escapeHtml(contactPhone) + '" data-contact-channel="phone"><span dir="ltr">' + escapeHtml(contactPhoneDisplay) + '</span></a> | <a href="' + escapeHtml(whatsappUrl) + '" data-contact-channel="whatsapp">WhatsApp</a> | <a href="mailto:' + escapeHtml(contactEmail) + '">' + escapeHtml(contactEmail) + "</a></p>" +
        "    </div>" +
        '    <div class="footer__column"><h3>Practice</h3><ul class="footer__list">' +
        "      <li><a href=\"/services\">Mandate lines</a></li>" +
        "      <li><a href=\"/counterparties\">Target counterparties</a></li>" +
        "      <li><a href=\"/why-saudi\">Risk landscape</a></li>" +
        "    </ul></div>" +
        '    <div class="footer__column"><h3>Authority</h3><ul class="footer__list">' +
        "      <li><a href=\"/insights\">Insights hub</a></li>" +
        "      <li><a href=\"/faq\">FAQ</a></li>" +
        "      <li><a href=\"/mandate-checklist\">Mandate checklist</a></li>" +
        "      <li><a href=\"/ethics\">Governance</a></li>" +
        "    </ul></div>" +
        '    <div class="footer__column"><h3>Company</h3><ul class="footer__list">' +
        "      <li><a href=\"/about\">About</a></li>" +
        "      <li><a href=\"/privacy\">Privacy</a></li>" +
        "      <li><a href=\"/terms\">Terms</a></li>" +
        '      <li><span class="fine-print">Riyadh, Saudi Arabia<br>&copy; ' + year + " Strata Saudi</span></li>" +
        "    </ul></div>" +
        "  </div>" +
        "</footer>";
    }

    var menuButton = document.querySelector("[data-menu-button]");
    var menu = document.querySelector("[data-menu]");
    if (menuButton && menu) {
      var header = menu.closest(".site-header");
      function setMenu(open) {
        menuButton.setAttribute("aria-expanded", String(open));
        menu.classList.toggle("is-open", open);
        if (open) menu.querySelector("a").focus();
      }
      menuButton.addEventListener("click", function () {
        setMenu(!menu.classList.contains("is-open"));
      });
      document.addEventListener("keydown", function (event) {
        if (event.key === "Escape" && menu.classList.contains("is-open")) {
          setMenu(false);
          menuButton.focus();
        }
      });
      document.addEventListener("focusin", function (event) {
        if (menu.classList.contains("is-open") && !header.contains(event.target)) setMenu(false);
      });
      document.addEventListener("pointerdown", function (event) {
        if (menu.classList.contains("is-open") && !header.contains(event.target)) setMenu(false);
      });
      window.matchMedia("(max-width: 1439px)").addEventListener("change", function () {
        setMenu(false);
      });
      header.classList.add("menu-ready");
      menu.addEventListener("click", function (event) {
        if (event.target.closest("a")) setMenu(false);
      });
    }
  }

  function bindTrackedDownloads() {
    document.querySelectorAll("[data-download-label]").forEach(function (node) {
      node.addEventListener("click", function () {
        if (window.StrataTracking) {
          window.StrataTracking.pushEvent("authority_asset_click", {
            asset_label: node.getAttribute("data-download-label"),
            asset_href: node.getAttribute("href") || "",
          });
        }
      });
    });
  }

  injectShell();
  bindTrackedDownloads();
})();
