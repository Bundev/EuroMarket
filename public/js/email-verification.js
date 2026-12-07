(() => {
    const form = document.querySelector('[data-email-resend]');
    if (!form || !Number(form.dataset.emailResend)) return;

    const button = form.querySelector('button');
    const hint = form.querySelector('[data-email-resend-hint]');
    button.disabled = true;
    setTimeout(() => {
        button.disabled = false;
        hint.hidden = true;
    }, Number(form.dataset.emailResend) * 1000);
})();
