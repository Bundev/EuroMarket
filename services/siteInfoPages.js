const pages = [
    { path: '/about', title: 'siteInfoAbout', body: 'siteInfoAboutText', icon: 'information',
        action: { path: '/search', label: 'catalog' } },
    { path: '/contacts', title: 'siteInfoContacts', body: 'siteContactIntro', icon: 'envelope',
        action: { path: '/support/new', label: 'supportCreate' } },
    { path: '/advertising', title: 'siteInfoAdvertising', body: 'siteAdvertisingIntro', icon: 'megaphone',
        action: { path: '/contacts', label: 'siteInfoContacts' } },
    { path: '/partners', title: 'siteInfoPartners', body: 'sitePartnersIntro', icon: 'handshake',
        action: { path: '/referrals', label: 'referralInviteFriends' } }
];

const paths = new Set(pages.map(page => page.path));
const isSiteInfoPage = path => paths.has(path.replace(/\/$/, ''));

module.exports = { pages, isSiteInfoPage };
