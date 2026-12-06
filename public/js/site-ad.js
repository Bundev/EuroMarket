(() => {
    const csrf = document.querySelector('meta[name="favorites-csrf-token"]')?.content;
    if (!csrf || !('IntersectionObserver' in window)) return;
    const observer = new IntersectionObserver(entries => {
        for (const {target,isIntersecting,intersectionRatio} of entries) {
            if (!isIntersecting || intersectionRatio<.5 || document.visibilityState!=='visible') continue;
            const image = target.querySelector('img');
            if (!image.complete || !image.naturalWidth) continue;
            observer.unobserve(target);
            fetch('/advertising/impression',{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':csrf},
                body:JSON.stringify({token:target.dataset.adImpression}),keepalive:true}).catch(()=>{});
        }
    },{threshold:.5});
    document.querySelectorAll('[data-ad-impression]').forEach(target => {
        const image = target.querySelector('img');
        if (image.complete) observer.observe(target);
        else image.addEventListener('load',()=>observer.observe(target),{once:true});
    });
})();
