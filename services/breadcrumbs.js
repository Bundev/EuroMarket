const home = { name: 'Главная', path: '/' };
const sections = {
    '/search': 'Поиск', '/favorites': 'Избранное', '/compare': 'Сравнение',
    '/messages': 'Сообщения', '/profile': 'Мой профиль', '/my-listings': 'Мои объявления',
    '/saved-searches': 'Сохранённые поиски', '/notifications': 'Уведомления',
    '/my-purchases': 'Сделки', '/offers': 'Предложения цены', '/admin': 'Администрирование',
    '/following': 'Подписки', '/recently-viewed': 'Недавно просмотренные', '/recommendations': 'Рекомендации'
};
const admin = {
    'listing-import': 'Импорт объявлений',
    backups: 'Резервное копирование',
    'market-settings': 'Страны и языки',
    seo: 'SEO-управление',
    referrals: 'Реферальная программа',
    delivery: 'Доставка',
    categories: 'Категории',
    users: 'Пользователи', listings: 'Объявления', reports: 'Жалобы', logs: 'Журнал действий',
    moderation: 'Модерация', reviews: 'Отзывы', disputes: 'Споры', 'seller-reports': 'Жалобы на продавцов'
};

function trail(...items) { return [home, ...items]; }

function forRequest(req) {
    const path = req.path;
    if (path === '/admin/system/migrations') {
        return trail({ name: sections['/admin'], path: '/admin' }, { name: 'Система', path: '/admin/system' },
            { name: 'Миграции базы данных', path });
    }
    if (/^\/admin\/categories\/(?:new|\d+)$/.test(path)) {
        return trail({ name: sections['/admin'], path: '/admin' }, { name: admin.categories, path: '/admin/categories' },
            { name: path.endsWith('/new') ? 'Новая категория' : 'Настройки категории', path });
    }
    if (/^\/admin\/delivery\/[^/]+$/.test(path)) {
        return trail({ name: sections['/admin'], path: '/admin' }, { name: admin.delivery, path: '/admin/delivery' },
            { name: path.endsWith('/new') ? 'Новый перевозчик' : 'Настройки перевозчика', path });
    }
    const section = (parent, name) => trail({ name: sections[parent], path: parent }, { name, path });
    if (path === '/profile' && req.query.edit === '1') return section('/profile', 'Редактирование профиля');
    if (path === '/referrals') return section('/profile', 'Пригласить друзей');
    if (path === '/my-listings/bulk-edit') return trail(
        { name: 'Личный кабинет', path: '/profile' },
        { name: sections['/my-listings'], path: '/my-listings' },
        { name: 'Массовое редактирование', path }
    );
    if (Object.hasOwn(sections, path)) return trail({ name: sections[path], path });
    if (/^\/listings\/\d+\/edit$/.test(path)) return section('/my-listings', 'Редактирование объявления');
    if (path === '/listings/create') return section('/my-listings', 'Новое объявление');
    if (/^\/my-listings\/import(?:\/[^/]+)?$/.test(path)) return section('/my-listings', 'Импорт объявлений');
    if (/^\/my-listings\/prices(?:\/[^/]+)?$/.test(path)) return section('/my-listings', 'Обновление цен');
    if (/^\/my-listings\/photos(?:\/[^/]+)?$/.test(path)) return section('/my-listings', 'Загрузка фотографий');
    if (path === '/seller-stats') return section('/profile', 'Статистика продавца');
    if (path === '/following/feed') return section('/following', 'Лента подписок');
    if (path === '/saved-searches/new') return section('/saved-searches', 'Новый поиск');
    if (/^\/messages\/\d+$/.test(path)) return section('/messages', 'Диалог');
    if (/^\/(?:deals|my-purchases|disputes)\/\d+$/.test(path)) return section('/my-purchases', path.startsWith('/disputes') ? 'Спор' : 'Сделка');
    if (/^\/offers\/\d+$/.test(path)) return section('/offers', 'Переговоры');
    if (/^\/admin\/reports\/reviews(?:\/\d+)?$/.test(path) || path === '/admin/seller-reports') {
        const items = section('/admin', 'Жалобы');
        items[2].path = '/admin/reports';
        const isSellerReport = path === '/admin/seller-reports';
        items.push({ name: isSellerReport ? 'На продавцов' : 'На отзывы', path: isSellerReport ? path : '/admin/reports/reviews' });
        if (items.at(-1).path !== path) items.push({ name: 'Жалобы на отзыв', path });
        return items;
    }
    const match = /^\/admin\/([a-z-]+)(?:\/\d+(\/reports)?)?$/.exec(path);
    if (match && Object.hasOwn(admin, match[1])) {
        const parent = '/admin/' + match[1];
        const items = section('/admin', admin[match[1]]);
        items[2].path = parent;
        if (path !== parent) items.push({ name: match[2] ? 'Жалобы на отзыв' : match[1] === 'reviews' ? 'Отзыв' :
            match[1] === 'moderation' ? 'Проверка объявления' : 'Карточка пользователя', path });
        return items;
    }
    return [];
}

module.exports = { trail, forRequest };
