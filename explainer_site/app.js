// crate-stream explainer: progressive enhancement only.
// The page is complete without JavaScript; this file just animates the
// telemetry meters when they scroll into view. Loaded as an external file so
// the strict CSP (`script-src 'self'`, no 'unsafe-inline') holds.
'use strict';

(function () {
  var reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  var meters = document.querySelectorAll('[data-count]');
  if (reduceMotion || !('IntersectionObserver' in window) || meters.length === 0) return;

  function format(el, value) {
    var text = el.getAttribute('data-format') === 'comma' ? value.toLocaleString('en-US') : String(value);
    return text + (el.getAttribute('data-suffix') || '');
  }

  function animate(el) {
    var target = Number(el.getAttribute('data-count'));
    var duration = 1100;
    var start = null;
    function step(ts) {
      if (start === null) start = ts;
      var t = Math.min(1, (ts - start) / duration);
      var eased = 1 - Math.pow(1 - t, 3);
      el.textContent = format(el, Math.round(target * eased));
      if (t < 1) window.requestAnimationFrame(step);
    }
    window.requestAnimationFrame(step);
  }

  var observer = new IntersectionObserver(function (entries) {
    entries.forEach(function (entry) {
      if (!entry.isIntersecting) return;
      animate(entry.target);
      observer.unobserve(entry.target);
    });
  }, { threshold: 0.6 });

  meters.forEach(function (el) { observer.observe(el); });
})();
