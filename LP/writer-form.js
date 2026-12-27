(() => {
  const form = document.querySelector('.writer-form');
  if (!form) return;

  const isEnglish = document.documentElement.lang === 'en';
  const googleAction = 'https://docs.google.com/forms/d/e/1FAIpQLSd2UQjJrUfad2MFvx-EMJglCblZfb9Sg7Tbyh7GvgCFkTVuMw/formResponse';
  const formSubmitAction = 'https://formsubmit.co/ajax/press@techno-japan.media';
  const notice = document.getElementById('sent-notice');
  const submit = form.querySelector('button[type="submit"]');
  const next = `${location.origin}${isEnglish ? '/en/writers.html' : '/writers.html'}?sent=1`;
  const japaneseMailLabels = { name: 'NAME', email: 'EMAIL' };
  const controls = [...form.querySelectorAll('[name^="entry."]')];

  const formSubmitPayload = () => {
    const payload = {
      _subject: 'TECHNO JAPAN — Writer application',
      _template: 'table',
      _captcha: 'true',
      _next: next
    };
    controls.forEach(control => {
      const label = control.closest('.writer-field')?.querySelector('label');
      if (label) {
        const mailLabel = (!isEnglish && (japaneseMailLabels[control.id] || label.dataset.mailLabel)) || label.textContent.trim();
        payload[mailLabel] = control.value;
      }
    });
    return payload;
  };

  form.addEventListener('submit', async event => {
    event.preventDefault();
    const honeypot = form.elements.namedItem('tj-honeypot');
    if (honeypot?.value.trim()) return;
    if (!form.checkValidity()) {
      form.reportValidity();
      return;
    }

    submit.disabled = true;
    try {
      const body = new URLSearchParams();
      body.set('fvv', '1');
      body.set('pageHistory', '0');
      controls.forEach(control => body.set(control.name, control.value));
      await fetch(googleAction, {
        method: 'POST',
        mode: 'no-cors',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body
      });
      void fetch(formSubmitAction, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(formSubmitPayload())
      }).catch(() => {});
      form.reset();
      submit.disabled = false;
      notice.hidden = false;
      notice.scrollIntoView({ block: 'nearest' });
    } catch {
      submit.disabled = false;
      const error = document.getElementById('writer-error');
      if (error) error.hidden = false;
    }
  });
})();
