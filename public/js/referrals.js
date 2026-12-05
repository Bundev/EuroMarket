(() => {
    const input = document.querySelector('#referral-link');
    if (!input) return;
    const feedback = document.querySelector('[data-referral-feedback]');
    async function copy() {
        try {
            await navigator.clipboard.writeText(input.value);
            feedback.textContent = feedback.dataset.copied;
        } catch {
            input.focus();
            input.select();
            let copied = false;
            try { copied = document.execCommand('copy'); }
            catch { /* The selected link remains available for manual copy. */ }
            feedback.textContent = copied ? feedback.dataset.copied : feedback.dataset.copyHint;
        }
    }
    document.querySelector('[data-referral-copy]').addEventListener('click', copy);
    document.querySelector('[data-referral-share]').addEventListener('click', async () => {
        if (navigator.share) {
            try {
                await navigator.share({ title: 'EuroMarket', url: input.value });
                return;
            } catch (error) {
                if (error.name === 'AbortError') return;
            }
        }
        await copy();
    });
})();
