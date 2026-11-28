(() => {
    const detail = document.querySelector('.mod-detail');
    if (!detail) return;

    const restriction = detail.querySelector('#mod-detail-restriction');
    detail.querySelector('[data-review-restrict]')?.addEventListener('click', () => restriction.showModal());
    detail.querySelector('[data-review-restrict-close]')?.addEventListener('click', () => restriction.close());

    const gallery = detail.querySelector('[data-review-gallery]');
    const main = gallery.querySelector('[data-review-main]');
    if (!main) return;
    const lightbox = gallery.querySelector('dialog');
    const large = gallery.querySelector('[data-review-large]');
    const preview = main.querySelector('img');
    const thumbnails = [...gallery.querySelectorAll('[data-review-photo]')];
    const counter = gallery.querySelector('[data-review-counter]');
    let selected = 0;

    function select(index) {
        selected = (index + thumbnails.length) % thumbnails.length;
        const photo = thumbnails[selected];
        main.href = preview.src = large.src = photo.dataset.reviewPhoto;
        preview.alt = large.alt = photo.getAttribute('aria-label');
        thumbnails.forEach((button, position) => button.setAttribute('aria-pressed', String(position === selected)));
        counter.textContent = (selected + 1) + ' / ' + thumbnails.length;
    }

    main.addEventListener('click', event => {
        if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || typeof lightbox.showModal !== 'function') return;
        event.preventDefault();
        lightbox.showModal();
    });
    thumbnails.forEach((button, index) => button.addEventListener('click', () => select(index)));
    lightbox.querySelectorAll('[data-review-step]').forEach(button => {
        button.addEventListener('click', () => select(selected + Number(button.dataset.reviewStep)));
    });
    lightbox.addEventListener('keydown', event => {
        if (!thumbnails.length || !['ArrowLeft','ArrowRight'].includes(event.key)) return;
        event.preventDefault();
        select(selected + (event.key === 'ArrowLeft' ? -1 : 1));
    });
})();
