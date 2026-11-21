const { getAllCategories, getCategoryAncestors } = require('../models/category.model');
const { categoryPath } = require('./seo');

module.exports = async function cardCategories(categories, language) {
    const tree = categories ?? await require('../models/translations.model')
        .localizeCategories(await getAllCategories({ includeInactive:true }),language);
    const byId = new Map(tree.map(item => [Number(item.id), item]));
    const paths = new Map();
    return id => {
        const key = Number(id);
        if (!paths.has(key)) {
            const leaf = byId.get(key);
            const path = leaf?.is_active && leaf.slug && getCategoryAncestors(leaf, byId)
                .filter(item => item.is_active && item.name).map(item => item.name).join(' / ');
            paths.set(key, path ? { name: path, href: categoryPath(leaf.slug) } : null);
        }
        return paths.get(key);
    };
};
