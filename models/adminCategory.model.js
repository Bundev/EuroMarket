const db = require('../config/db');
const { mutate } = require('./admin.model');
const { getCategoryAncestors, getCategoryNavigation, isServiceCategory } = require('./category.model');
const { fieldsFor } = require('../services/listingAttributes');
const { translate } = require('../services/i18n');

const icons = ['🚗','🏠','💼','📱','🛋️','👕','🔧','🧸','⚽','🐾','🏭','📦','💻','📚','🔌','🎵','🛠️','🪴','🚲','🎨'];
const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };

async function save(actor, id, data) {
    try {
        await mutate(actor, id ? 'category_update' : 'category_create', id || 0,
            translate('ru', 'categoryAuditReason', { slug: data.slug }), data.key, async connection => {
            const [tree] = await connection.query('SELECT * FROM categories ORDER BY id FOR UPDATE');
            const byId = new Map(tree.map(item => [Number(item.id), item]));
            const before = byId.get(id);
            if (id && !before) fail(404, 'Категория не найдена.');
            if (before && before.version !== data.version) fail(409, 'Категория изменилась. Откройте актуальную версию.');
            const parent = data.parentId && byId.get(data.parentId);
            if (data.parentId && !parent) fail(400, 'Родительская категория не найдена.');
            if (data.active && parent && !parent.is_active) fail(400, 'Сначала включите родительскую категорию.');
            if (!data.active && tree.some(item => item.parent_id === id && item.is_active && id)) {
                fail(409, 'Сначала отключите активные подкатегории.');
            }
            if (before) {
                const moving = data.parentId !== before.parent_id;
                const subtree = moving ? getCategoryNavigation(before, tree).categoryIds : [];
                if (data.parentId && subtree.includes(data.parentId)) fail(409, 'Нельзя вложить категорию в её собственное поддерево.');
                if (moving && before.system_key) fail(409, 'Системный раздел должен оставаться корневым.');
                if (moving) {
                    const next = { ...before, parent_id: data.parentId };
                    const proposed = tree.map(item => item.id === id ? next : item);
                    if (isServiceCategory(getCategoryAncestors(before, byId)) !== isServiceCategory(getCategoryAncestors(next, proposed)) ||
                        fieldsFor(id, tree) !== fieldsFor(id, proposed)) {
                        fail(409, 'Перемещение изменит наследуемые характеристики или правила услуг. Создайте категорию в нужном разделе.');
                    }
                }
            }
            const [[conflict]] = await connection.execute(
                'SELECT id FROM categories WHERE (slug=? OR (parent_id <=> ? AND name=?)) AND id<>? LIMIT 1',
                [data.slug,data.parentId,data.name,id || 0]);
            const [[alias]] = await connection.execute('SELECT category_id FROM category_aliases WHERE slug=?', [data.slug]);
            if (conflict || (alias && Number(alias.category_id) !== id)) fail(409, 'Код занят или такой раздел уже есть у выбранного родителя.');
            const params = [data.parentId,data.slug,data.name,data.description,data.icon,data.order,data.active];
            let categoryId = id;
            if (before) {
                if (before.slug !== data.slug) await connection.execute(
                    'INSERT INTO category_aliases(slug,category_id) VALUES (?,?) ON DUPLICATE KEY UPDATE category_id=VALUES(category_id)',
                    [before.slug,id]);
                await connection.execute(
                    'UPDATE categories SET parent_id=?,slug=?,name=?,description=?,icon=?,sort_order=?,is_active=?,version=version+1 WHERE id=?',
                    [...params,id]);
            } else {
                const [result] = await connection.execute(
                    'INSERT INTO categories(parent_id,slug,name,description,icon,sort_order,is_active) VALUES (?,?,?,?,?,?,?)', params);
                categoryId = result.insertId;
            }
            return { before: before || null, after: { id: categoryId, parent_id: data.parentId, slug: data.slug, name: data.name,
                description: data.description, icon: data.icon, sort_order: data.order, is_active: data.active } };
        });
        require('./category.model').invalidate();
        require('../services/overviewSnapshots').invalidate();
    } catch (error) {
        if (error.code === 'ER_DUP_ENTRY') fail(409, 'Код категории уже используется.');
        throw error;
    }
}

module.exports = { icons, save };
