(() => {
    const profile = document.querySelector('[data-profile-page]');
    if (!profile) return;
    const privacyResult = profile.querySelector('[data-profile-privacy-result]');
    const verification = profile.querySelector('[data-profile-verification]');
    const name = profile.querySelector('[data-profile-name]');
    const initials = profile.querySelector('[data-profile-initials]');

    function show(target, message, invalid = false) {
        target.textContent = message;
        target.classList.toggle('text-danger',invalid);
        target.classList.toggle('text-success',!invalid && Boolean(message));
    }

    for (const form of profile.querySelectorAll('[data-profile-save]')) {
        const field = form.elements.namedItem(form.dataset.profileSave);
        const result = form.querySelector('[data-profile-result]');
        const phoneForm = field.name === 'phone';
        const publicPhone = phoneForm && form.elements.namedItem('phone_public');
        const buttons = [...form.elements].filter(control => control.type === 'submit');
        let submitting = false;

        function clearFeedback() {
            field.classList.remove('is-invalid');
            field.removeAttribute('aria-invalid');
            show(result,'');
            if (phoneForm) show(privacyResult,'');
        }
        field.addEventListener('input',clearFeedback);
        if (publicPhone) publicPhone.addEventListener('change',clearFeedback);
        form.addEventListener('submit',async event => {
            event.preventDefault();
            if (submitting) return;
            submitting = true;
            clearFeedback();
            const body = new URLSearchParams(new FormData(form));
            const viaPrivacy = event.submitter?.hasAttribute('data-profile-privacy-submit');
            const target = viaPrivacy ? privacyResult : result;
            const controls = [field,...buttons,...(publicPhone ? [publicPhone] : [])];
            controls.forEach(control => { control.disabled = true; });
            try {
                const response = await fetch(form.getAttribute('action'),{method:'POST',headers:{Accept:'application/json'},body});
                const data = await response.json().catch(() => null);
                if (!response.ok || !data?.message) {
                    if (data?.field === field.name) {
                        field.classList.add('is-invalid');
                        field.setAttribute('aria-invalid','true');
                        if(viaPrivacy) show(result,data.error,true);
                    }
                    show(target,data?.error || profile.dataset.error,true);
                    return;
                }
                if (phoneForm) {
                    field.value = data.phone ?? '';
                    publicPhone.checked = data.phonePublic;
                    const fragment = document.createElement('template');
                    fragment.innerHTML = data.verification;
                    verification.replaceChildren(fragment.content);
                } else {
                    field.value = data.name;
                    name.textContent = data.name;
                    initials.textContent = Array.from(data.name).slice(0,2).join('').toLocaleUpperCase(document.documentElement.lang);
                }
                show(target,data.message);
            } catch {
                show(target,profile.dataset.error,true);
            } finally {
                controls.forEach(control => { control.disabled = false; });
                if (field.hasAttribute('aria-invalid')) field.focus();
                submitting = false;
            }
        });
    }
})();
