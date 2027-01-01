/* feedback.js — bug report / feature request popup for visitors without a
 * GitHub account. Any element with [data-feedback-open] ("bug" | "feature")
 * opens the modal; submissions go to the uq-play worker, which verifies
 * reCAPTCHA and files a GitHub issue + email copy. Zero cookies: the token
 * is requested per submission and nothing is stored. */
(function () {
  'use strict';

  var RECAPTCHA_SITE_KEY = '6LebAlYuAAAAADY2n7uJWsoOi3lGD6Qu4RLiST8m';
  var ENDPOINT = 'https://play.benjaminwild.co.uk/api/site-feedback';
  var GITHUB_NEW = 'https://github.com/iambenjaminwild/uq/issues/new';

  var modal = null;
  var recaptchaReady = null;

  function loadRecaptcha() {
    if (recaptchaReady) return recaptchaReady;
    recaptchaReady = new Promise(function (resolve, reject) {
      var s = document.createElement('script');
      s.src = 'https://www.google.com/recaptcha/enterprise.js?render=' + RECAPTCHA_SITE_KEY;
      s.async = true;
      s.onload = function () { resolve(); };
      s.onerror = function () { reject(new Error('captcha failed to load')); };
      document.head.appendChild(s);
    });
    return recaptchaReady;
  }

  function buildModal() {
    var wrap = document.createElement('div');
    wrap.className = 'fb-backdrop';
    wrap.id = 'fbModal';
    wrap.hidden = true;
    wrap.innerHTML =
      '<div class="fb-modal" role="dialog" aria-modal="true" aria-labelledby="fbTitle">' +
        '<div class="fb-head">' +
          '<h3 id="fbTitle">Send feedback</h3>' +
          '<button type="button" class="fb-close" aria-label="Close"><i class="bi bi-x-lg"></i></button>' +
        '</div>' +
        '<div class="fb-type" role="group" aria-label="Feedback type">' +
          '<button type="button" data-fb-type="feature"><i class="bi bi-lightbulb"></i>Feature request</button>' +
          '<button type="button" data-fb-type="bug"><i class="bi bi-bug"></i>Bug report</button>' +
        '</div>' +
        '<form class="fb-form" novalidate>' +
          '<label>Title' +
            '<input type="text" name="title" maxlength="140" required ' +
              'placeholder="A short summary" autocomplete="off">' +
          '</label>' +
          '<label>Details' +
            '<textarea name="description" rows="6" required ' +
              'placeholder="What happened, or what would you like to see? For bugs: what you did, what you expected, and what actually happened."></textarea>' +
          '</label>' +
          '<label>Email <span class="fb-optional">(optional — only if you want a reply)</span>' +
            '<input type="email" name="email" maxlength="120" placeholder="you@example.com" autocomplete="email">' +
          '</label>' +
          '<p class="fb-status" role="status" aria-live="polite"></p>' +
          '<div class="fb-actions">' +
            '<button type="submit" class="btn btn-primary fb-submit"><i class="bi bi-send"></i>Send</button>' +
            '<a class="fb-gh" href="' + GITHUB_NEW + '" target="_blank" rel="noopener">Have GitHub? Open an issue directly <i class="bi bi-box-arrow-up-right"></i></a>' +
          '</div>' +
          '<p class="fb-legal">Protected by reCAPTCHA — Google&rsquo;s <a href="https://policies.google.com/privacy" target="_blank" rel="noopener">privacy policy</a> and <a href="https://policies.google.com/terms" target="_blank" rel="noopener">terms</a> apply. Your report becomes a public GitHub issue; your email is never published.</p>' +
        '</form>' +
      '</div>';
    document.body.appendChild(wrap);

    wrap.addEventListener('click', function (e) {
      if (e.target === wrap) closeModal();
    });
    wrap.querySelector('.fb-close').addEventListener('click', closeModal);
    wrap.querySelectorAll('[data-fb-type]').forEach(function (btn) {
      btn.addEventListener('click', function () { setType(btn.getAttribute('data-fb-type')); });
    });
    wrap.querySelector('.fb-form').addEventListener('submit', onSubmit);
    return wrap;
  }

  function setType(type) {
    if (!modal) return;
    modal.querySelectorAll('[data-fb-type]').forEach(function (b) {
      b.classList.toggle('active', b.getAttribute('data-fb-type') === type);
    });
    modal.setAttribute('data-fb-current', type);
    var title = modal.querySelector('#fbTitle');
    if (title) title.textContent = type === 'bug' ? 'Report a bug' : 'Request a feature';
  }

  function openModal(type) {
    if (!modal) modal = buildModal();
    setType(type === 'bug' ? 'bug' : 'feature');
    modal.hidden = false;
    document.body.style.overflow = 'hidden';
    var status = modal.querySelector('.fb-status');
    status.textContent = '';
    status.className = 'fb-status';
    loadRecaptcha().catch(function () { /* submit will surface the error */ });
    var input = modal.querySelector('input[name="title"]');
    if (input) setTimeout(function () { input.focus(); }, 60);
  }

  function closeModal() {
    if (!modal) return;
    modal.hidden = true;
    document.body.style.overflow = '';
  }

  function setStatus(msg, kind) {
    var el = modal.querySelector('.fb-status');
    el.textContent = msg;
    el.className = 'fb-status' + (kind ? ' ' + kind : '');
  }

  async function onSubmit(e) {
    e.preventDefault();
    var form = e.target;
    var submit = modal.querySelector('.fb-submit');
    var type = modal.getAttribute('data-fb-current') || 'feature';
    var title = form.title.value.trim();
    var description = form.description.value.trim();
    var email = form.email.value.trim();

    if (title.length < 4) { setStatus('Give it a slightly longer title (4+ characters).', 'err'); form.title.focus(); return; }
    if (description.length < 10) { setStatus('Tell us a little more — a sentence or two helps a lot.', 'err'); form.description.focus(); return; }

    submit.disabled = true;
    setStatus('Checking you\u2019re human\u2026', '');

    try {
      await loadRecaptcha();
      await new Promise(function (resolve) { grecaptcha.enterprise.ready(resolve); });
      var token = await grecaptcha.enterprise.execute(RECAPTCHA_SITE_KEY, { action: 'site_feedback' });

      setStatus('Sending\u2026', '');
      var res = await fetch(ENDPOINT, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          type: type,
          title: title,
          description: description,
          email: email || undefined,
          page: location.href,
          captcha: token,
        }),
      });
      var data = await res.json().catch(function () { return {}; });
      if (!res.ok) {
        setStatus(data.message || 'Something went wrong — please try again.', 'err');
        submit.disabled = false;
        return;
      }
      setStatus('Thanks — submitted! We triage every report into the roadmap board.', 'ok');
      form.reset();
      submit.disabled = false;
      setTimeout(closeModal, 2600);
    } catch (err) {
      setStatus('Could not send — check your connection and try again.', 'err');
      submit.disabled = false;
    }
  }

  document.addEventListener('click', function (e) {
    var trigger = e.target.closest('[data-feedback-open]');
    if (!trigger) return;
    e.preventDefault();
    openModal(trigger.getAttribute('data-feedback-open'));
  });

  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && modal && !modal.hidden) closeModal();
  });
})();
