(() => {
    const header = document.querySelector('.site-header');
    if (!header) return;

    const root = document.documentElement;
    const toggle = header.querySelector('.header-toggle');
    const panel = header.querySelector('.header-panel');
    const dropdowns = [...header.querySelectorAll('details')];
    const mobileNav = document.querySelector('.mobile-navigation');
    const mobile = window.matchMedia('(max-width: 767.98px)');
    const viewport = window.visualViewport;
    const openLabel = toggle.getAttribute('aria-label');
    const adminSidebar = document.getElementById('adminSidebar');

    const updateHeight = () => root.style.setProperty('--site-header-height', header.offsetHeight + 'px');
    if (window.ResizeObserver) new ResizeObserver(updateHeight).observe(header);
    updateHeight();

    function updateViewport() {
        if (!viewport) return;
        root.style.setProperty('--header-viewport-height', viewport.height + 'px');
        const typing = document.activeElement?.matches('textarea, input:not([type=button]):not([type=submit]), [contenteditable=true]');
        mobileNav?.classList.toggle('is-keyboard-open', Boolean(typing && viewport.scale === 1 && window.innerHeight - viewport.height > 100));
    }
    viewport?.addEventListener('resize', updateViewport);
    document.addEventListener('focusin', updateViewport);
    document.addEventListener('focusout', () => requestAnimationFrame(updateViewport));
    updateViewport();

    const setMenu = open => {
        if (adminSidebar) return;
        panel.hidden = !open;
        toggle.setAttribute('aria-expanded', String(open));
        toggle.setAttribute('aria-label', open ? toggle.dataset.closeLabel : openLabel);
    };
    const closeDropdowns = except => {
        dropdowns.forEach(item => { if (item !== except) item.open = false; });
    };
    toggle.addEventListener('click', () => {
        closeDropdowns();
        if (adminSidebar) {
            setAdminSidebar(adminSidebar.hidden);
            return;
        }
        setMenu(panel.hidden);
    });
    function setAdminSidebar(open) {
        adminSidebar.hidden = !open;
        toggle.setAttribute('aria-expanded', String(open));
        toggle.setAttribute('aria-label', open ? toggle.dataset.closeLabel : openLabel);
    }
    if (adminSidebar) setAdminSidebar(!mobile.matches);
    dropdowns.forEach(item => {
        item.addEventListener('toggle', () => {
            if (!item.open) return;
            closeDropdowns(item);
            setMenu(false);
        });
        item.addEventListener('focusout', event => {
            if (event.relatedTarget && !item.contains(event.relatedTarget)) item.open = false;
        });
    });

    document.addEventListener('click', event => {
        dropdowns.forEach(item => { if (!item.contains(event.target)) item.open = false; });
        if (!toggle.contains(event.target) && (!panel.contains(event.target) || event.target.closest('a'))) setMenu(false);
    });
    document.addEventListener('keydown', event => {
        if (event.key !== 'Escape') return;
        const open = dropdowns.find(item => item.open);
        if (open) {
            open.open = false;
            open.querySelector('summary').focus();
        } else if (!panel.hidden) {
            setMenu(false);
            toggle.focus();
        }
    });
    mobile.addEventListener('change', () => {
        const focus = document.activeElement;
        setMenu(false);
        closeDropdowns();
        if (!mobile.matches && (focus === toggle || panel.contains(focus) || mobileNav?.contains(focus))) header.querySelector('.header-brand').focus();
        else if (mobile.matches && focus?.matches('.header-messages, .header-favorites, .header-compare, .header-deals, .header-publish')) toggle.focus();
        updateHeight();
    });

    const country = header.querySelector('#headerCountry');
    country.addEventListener('change', () => country.form.requestSubmit());
    const search = header.querySelector('#headerSearch');
    const filterQuery = document.querySelector('[data-search-filter-query]');
    if (filterQuery) {
        search.addEventListener('input', () => { filterQuery.value = search.value; });
        search.form.addEventListener('submit', event => {
            event.preventDefault();
            filterQuery.value = search.value;
            filterQuery.form.requestSubmit();
        });
    }

    const stripLocale = path => path.replace(/^\/(?:ru|en|uk|de|pl|fr|es|it)(?=\/|$)/, '') || '/';
    const path = stripLocale(window.location.pathname);
    const groups = {
        '/my-purchases': ['/my-purchases', '/deals', '/disputes'],
        '/profile': ['/profile', '/my-listings', '/seller-stats'],
        '/login': ['/login', '/register']
    };
    for (const link of document.querySelectorAll('.header-row a, .mobile-navigation a')) {
        const target = new URL(link.href, window.location.href);
        if (target.hash || target.origin !== window.location.origin) continue;
        const href = stripLocale(target.pathname);
        if ((groups[href] || [href]).some(route => path === route || (route !== '/' && path.startsWith(route + '/')))) {
            link.setAttribute('aria-current', path === href ? 'page' : 'location');
        }
    }
})();
