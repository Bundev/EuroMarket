
const db = require('../config/db');

// Получить все активные категории
const {createCache,coalesce}=require('../services/publicCache');
const categoriesCache = createCache('categories', { limit:1, ttl:30000 });
const concurrentCounts = coalesce(32);

async function allCategories() {
    const [rows] = await db.query(`
        SELECT id, parent_id, slug, name, icon, is_active, description, sort_order, system_key, version
        FROM categories
        ORDER BY sort_order ASC, id ASC
    `);

    return rows;
}

async function getAllCategories({ includeInactive = false, fresh = false } = {}) {
    const rows = await (fresh ? allCategories() : categoriesCache.get('tree',allCategories));
    return (includeInactive ? rows : rows.filter(item=>item.is_active)).map(item=>({...item}));
}

function getCategoryNavigation(category, categories) {
    const children = new Map();
    for (const child of categories) {
        const parent = Number(child.parent_id);
        if (!children.has(parent)) children.set(parent, []);
        children.get(parent).push(child);
    }
    const ids = new Set([Number(category.id)]);
    const descendants = [category];
    for (const parent of descendants) {
        for (const child of children.get(Number(parent.id)) || []) {
            if (!ids.has(Number(child.id))) {
                ids.add(Number(child.id));
                descendants.push(child);
            }
        }
    }

    return {
        categoryIds: [...ids],
        subcategories: children.get(Number(category.id)) || []
    };
}

function getCategoryAncestors(category, categories) {
    const byId = categories instanceof Map ? categories : new Map(categories.map(item => [Number(item.id), item]));
    const breadcrumbs = [];
    const visited = new Set();
    let current = category;
    while (current && !visited.has(Number(current.id))) {
        visited.add(Number(current.id));
        breadcrumbs.unshift(current);
        current = byId.get(Number(current.parent_id));
    }
    return breadcrumbs;
}

function isServiceCategory(ancestors) {
    return ancestors.some(category => (category.system_key || category.slug) === 'services');
}

async function isServiceCategoryId(connection, categoryId) {
    const [ancestors] = await connection.execute(
        `WITH RECURSIVE lineage AS (
            SELECT id,parent_id,slug,system_key FROM categories WHERE id=?
            UNION DISTINCT SELECT c.id,c.parent_id,c.slug,c.system_key FROM categories c JOIN lineage p ON p.parent_id=c.id
         ) SELECT slug,system_key FROM lineage`, [categoryId]);
    return isServiceCategory(ancestors);
}

async function requireGoodsCategory(connection, categoryId) {
    if (await isServiceCategoryId(connection, categoryId)) {
        throw Object.assign(new Error('Для услуг покупка и торг недоступны. Напишите исполнителю.'), { status: 409 });
    }
}

async function listingCounts(categories, { countryId = null, cityId = null, publicOnly = true } = {}) {
    const byId = new Map(categories.map(item => [Number(item.id), item]));
    const counts = new Map();
    const [rows] = await concurrentCounts(JSON.stringify([countryId,cityId,publicOnly]),()=>db.execute(
        `SELECT l.category_id,COUNT(*) AS total FROM listings l
         ${publicOnly ? "JOIN users u ON u.id=l.user_id AND u.status='active' JOIN countries co ON co.id=l.country_id AND co.is_active=1 WHERE l.status='active' AND l.moderation_locked=0 AND (l.expires_at IS NULL OR l.expires_at>UTC_TIMESTAMP(3))" : 'WHERE 1=1'}
         ${countryId === null ? '' : 'AND l.country_id=?'} ${cityId === null ? '' : 'AND l.city_id=?'} GROUP BY l.category_id`,
        [countryId,cityId].filter(value=>value!==null)));
    for (const row of rows) {
        for (const item of getCategoryAncestors(byId.get(Number(row.category_id)), byId).reverse()) {
            if (publicOnly && !item.is_active) break;
            const id = Number(item.id);
            counts.set(id, (counts.get(id) || 0) + Number(row.total));
        }
    }
    return counts;
}

async function findAlias(slug) {
    const [[row]] = await db.execute(
        'SELECT c.slug FROM category_aliases a JOIN categories c ON c.id=a.category_id AND c.is_active=1 WHERE a.slug=?', [slug]);
    return row?.slug;
}

module.exports = { getAllCategories, invalidate:categoriesCache.invalidate, getCategoryNavigation, getCategoryAncestors, isServiceCategory, isServiceCategoryId,
    requireGoodsCategory, listingCounts, findAlias };
