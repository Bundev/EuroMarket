(() => {
    const token=document.querySelector('meta[name="favorites-csrf-token"]')?.content;
    for (const form of document.querySelectorAll('[data-site-media]')) {
        form.addEventListener('submit',async event=>{
            event.preventDefault();
            const button=form.querySelector('button'), error=form.querySelector('[data-site-media-error]');
            button.disabled=true;
            error.hidden=true;
            try {
                const response=await fetch(form.action,{method:'POST',headers:{'X-CSRF-Token':token,Accept:'application/json'},body:new FormData(form)});
                if (!response.ok) throw new Error();
                location.assign((await response.json()).redirect);
            } catch {
                error.textContent=form.dataset.error;
                error.hidden=false;
            } finally {button.disabled=false;}
        });
    }
})();
