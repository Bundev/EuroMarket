(() => {
    const listings = document.querySelector('.admin-listings-table');
    if (!listings) return;
    listings.addEventListener('click', event => {
        const trigger = event.target.closest('[data-admin-listing-dialog]');
        if (trigger) document.getElementById(trigger.dataset.adminListingDialog).showModal();
        event.target.closest('[data-admin-listing-close]')?.closest('dialog').close();
    });
})();
