// Progressive enhancement shared by Home, Services, Insights and the FIDIC article.
(() => {
  const nav = document.getElementById('navbar');
  const button = document.getElementById('hamburger');
  const links = document.getElementById('navLinks');
  if (!nav || !button || !links) return;
  const compact = window.matchMedia('(max-width: 1180px)');
  const open = () => button.getAttribute('aria-expanded') === 'true';
  function setMenu(show, restore = false) {
    links.classList.toggle('open', show);
    button.setAttribute('aria-expanded', String(show));
    if (show) links.querySelector('a')?.focus();
    else if (restore) button.focus();
  }
  button.addEventListener('click', () => setMenu(!open()));
  nav.addEventListener('keydown', event => {
    if (event.key === 'Escape' && open()) {
      event.preventDefault();
      setMenu(false, true);
    }
  });
  links.addEventListener('click', event => {
    const link = event.target.closest('a');
    if (!link || !open()) return;
    setMenu(false);
    if (link.hash && link.pathname === location.pathname) {
      const target = document.getElementById(link.hash.slice(1));
      if (target) {
        target.setAttribute('tabindex', '-1');
        target.focus({preventScroll:true});
      }
    }
  });
  for (const name of ['focusin','pointerdown']) {
    document.addEventListener(name, event => {
      if (open() && !nav.contains(event.target)) setMenu(false);
    });
  }
  compact.addEventListener('change', () => {
    const moveFocus = compact.matches && links.contains(document.activeElement);
    setMenu(false, moveFocus);
  });
  nav.classList.add('menu-ready');
  document.addEventListener('DOMContentLoaded', () => {
    const group = links.querySelector('[data-language-switcher]');
    if (!group) return;
    group.setAttribute('role','group');
    if (document.documentElement.lang === 'ar') group.setAttribute('aria-label','اختيار اللغة');
    for (const option of group.querySelectorAll('[data-language-option]')) {
      const code = option.textContent.trim();
      option.lang = option.dataset.languageOption;
      option.setAttribute('aria-label', code + ' · ' + option.getAttribute('aria-label'));
    }
  });
})();
