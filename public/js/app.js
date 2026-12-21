(function () {
  'use strict';

  var root = document.documentElement;
  var THEME_KEY = 'lg-theme';
  var META_COLORS = { light: '#F5F5F2', dark: '#080808' };

  var themeButton = document.querySelector('[data-theme-toggle]');

  function syncThemeUi() {
    var dark = root.dataset.theme === 'dark';
    if (themeButton) {
      themeButton.setAttribute('aria-label', dark ? 'Ganti ke mode terang' : 'Ganti ke mode gelap');
    }
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', dark ? META_COLORS.dark : META_COLORS.light);
  }

  if (themeButton) {
    syncThemeUi();
    themeButton.addEventListener('click', function () {
      var next = root.dataset.theme === 'dark' ? 'light' : 'dark';
      root.dataset.theme = next;
      try {
        window.localStorage.setItem(THEME_KEY, next);
      } catch (e) {
        /* storage unavailable: theme still applies for this page */
      }
      syncThemeUi();
    });
  }

  var navToggle = document.querySelector('[data-nav-toggle]');
  var nav = document.querySelector('[data-nav]');

  function closeNav(refocus) {
    if (!nav || !navToggle) return;
    nav.classList.remove('is-open');
    navToggle.setAttribute('aria-expanded', 'false');
    if (refocus) navToggle.focus();
  }

  if (nav && navToggle) {
    navToggle.addEventListener('click', function () {
      var open = !nav.classList.contains('is-open');
      nav.classList.toggle('is-open', open);
      navToggle.setAttribute('aria-expanded', open ? 'true' : 'false');
    });

    document.addEventListener('keydown', function (event) {
      if (event.key === 'Escape' && nav.classList.contains('is-open')) {
        closeNav(true);
      }
    });

    document.addEventListener('click', function (event) {
      if (!nav.classList.contains('is-open')) return;
      if (nav.contains(event.target) || navToggle.contains(event.target)) return;
      closeNav(false);
    });

    window.addEventListener('resize', function () {
      if (window.innerWidth > 860 && nav.classList.contains('is-open')) closeNav(false);
    });
  }

  var summaryItem = document.querySelector('[data-summary-item]');
  var summaryPrice = document.querySelector('[data-summary-price]');
  var itemInputs = document.querySelectorAll('input[name="item_id"]');

  if (summaryItem && summaryPrice && itemInputs.length > 0) {
    var syncSummary = function () {
      var checked = document.querySelector('input[name="item_id"]:checked');
      summaryItem.textContent = checked ? checked.dataset.itemName || '' : '';
      summaryPrice.textContent = checked ? checked.dataset.itemPrice || '' : '';
    };
    Array.prototype.forEach.call(itemInputs, function (input) {
      input.addEventListener('change', syncSummary);
    });
    syncSummary();
  }

  var dialog = document.getElementById('confirm-dialog');
  var dialogTitle = dialog ? dialog.querySelector('#confirm-title') : null;
  var dialogMessage = dialog ? dialog.querySelector('[data-confirm-message]') : null;
  var dialogAccept = dialog ? dialog.querySelector('[data-confirm-accept]') : null;
  var dialogCancel = dialog ? dialog.querySelector('button[value="cancel"]') : null;
  var defaultTitle = dialogTitle ? dialogTitle.textContent : 'Konfirmasi';
  var defaultAccept = dialogAccept ? dialogAccept.textContent : 'Ya, lanjutkan';
  var pendingForm = null;

  function submitConfirmed(form) {
    form.dataset.confirmed = '1';
    if (typeof form.requestSubmit === 'function') form.requestSubmit();
    else form.submit();
  }

  function openConfirm(form) {
    var message = form.dataset.confirm || 'Lanjutkan tindakan ini?';
    if (dialog && typeof dialog.showModal === 'function') {
      pendingForm = form;
      if (dialogTitle) dialogTitle.textContent = form.dataset.confirmTitle || defaultTitle;
      if (dialogMessage) dialogMessage.textContent = message;
      if (dialogAccept) dialogAccept.textContent = form.dataset.confirmAcceptLabel || defaultAccept;
      if (dialogCancel) dialogCancel.textContent = 'Batal';
      dialog.showModal();
      return;
    }
    if (window.confirm(message)) submitConfirmed(form);
  }

  if (dialog && dialogAccept) {
    dialogAccept.addEventListener('click', function () {
      var form = pendingForm;
      pendingForm = null;
      dialog.close('accept');
      if (form) submitConfirmed(form);
    });
    dialog.addEventListener('close', function () {
      pendingForm = null;
    });
  }

  function restoreForm(form) {
    delete form.dataset.submitting;
    var button = form.querySelector('button[type="submit"]');
    if (!button) return;
    button.disabled = false;
    button.removeAttribute('aria-busy');
    if (button.dataset.originalText) button.textContent = button.dataset.originalText;
  }

  document.addEventListener('submit', function (event) {
    var form = event.target;
    if (!(form instanceof HTMLFormElement)) return;

    if (form.hasAttribute('data-confirm') && form.dataset.confirmed !== '1') {
      event.preventDefault();
      openConfirm(form);
      return;
    }
    if (form.dataset.confirmed === '1') delete form.dataset.confirmed;

    var label = form.dataset.pendingLabel;
    if (!label) return;

    if (form.dataset.submitting === '1') {
      event.preventDefault();
      return;
    }

    var button = form.querySelector('button[type="submit"]');
    if (!button) return;
    form.dataset.submitting = '1';
    button.dataset.originalText = button.textContent;
    button.disabled = true;
    button.setAttribute('aria-busy', 'true');
    button.textContent = label;
  });

  var bgVideo = document.querySelector('[data-bg-video]');
  if (bgVideo) {
    var motionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
    var syncVideo = function () {
      if (motionQuery.matches) {
        bgVideo.pause();
        bgVideo.removeAttribute('autoplay');
      } else {
        bgVideo.setAttribute('autoplay', '');
        var attempt = bgVideo.play();
        if (attempt && typeof attempt.catch === 'function') attempt.catch(function () {});
      }
    };
    syncVideo();
    if (typeof motionQuery.addEventListener === 'function') {
      motionQuery.addEventListener('change', syncVideo);
    } else if (typeof motionQuery.addListener === 'function') {
      motionQuery.addListener(syncVideo);
    }
  }

  window.addEventListener('pageshow', function (event) {
    if (!event.persisted) return;
    var busy = document.querySelectorAll('form[data-submitting="1"]');
    Array.prototype.forEach.call(busy, restoreForm);
  });
})();
