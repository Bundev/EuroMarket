const { randomUUID } = require('node:crypto');
const categories = require('../models/category.model');
const model = require('../models/adminCategory.model');
const { flash } = require('../middleware/toasts');

const path = '/admin/categories';
const number = value => typeof value === 'string' && /^\d{1,10}$/.test(value) && Number(value) <= 4294967295 ? Number(value) : null;
const label = (item, tree) => categories.getCategoryAncestors(item, tree).map(node => node.name).join(' / ');

async function list(req, res) {
    const search = typeof req.query.search === 'string' ? req.query.search.trim().slice(0, 150) : '';
    const tree = await categories.getAllCategories({ includeInactive:true });
    const byId = new Map(tree.map(item => [item.id,item]));
    const found = tree.filter(item => item.name.toLocaleLowerCase('ru').includes(search.toLocaleLowerCase('ru')));
    const totalPages = Math.max(1, Math.ceil(found.length / 20));
    const page = Math.min(number(req.query.page) || 1, totalPages);
    res.render('admin/categories', { search, page, totalPages, linkTo: value => path + '?' + new URLSearchParams({ search,page:value }),
        counts: await categories.listingCounts(tree, { publicOnly:false }),
        items: found.slice((page - 1) * 20, page * 20).map(item => ({ ...item, pathLabel:label(item,byId) })) });
}

async function editor(req,res) {
    const id = number(req.params.id);
    if (req.params.id && !id) return res.sendStatus(404);
    const tree = await categories.getAllCategories({ includeInactive:true });
    const item = id ? tree.find(node => node.id === id) : null;
    if (id && !item) return res.sendStatus(404);
    const byId = new Map(tree.map(node => [node.id,node]));
    const excluded = new Set(item ? categories.getCategoryNavigation(item,tree).categoryIds : []);
    const parentId = item?.parent_id ?? (!item && number(req.query.parent)) ?? null;
    res.render('admin/category-edit', { item, parentId, icons:model.icons, key:randomUUID(),
        parents:tree.filter(node => !excluded.has(node.id)).map(node => ({ ...node, label:label(node,byId) })) });
}

async function save(req,res) {
    const id = number(req.params.id);
    if (req.params.id && !id) return res.sendStatus(404);
    const { name, slug, description = '', order, active, icon = '', parent_id: parent, version, request_key:key } = req.body || {};
    if (typeof name !== 'string' || !name.trim() || Array.from(name.trim()).length > 150 ||
        typeof slug !== 'string' || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug) || slug.length > 100 ||
        typeof description !== 'string' || Array.from(description).length > 1000 ||
        number(order) === null || !['0','1'].includes(active) || (icon !== '' && !model.icons.includes(icon)) ||
        (parent !== '' && !number(parent)) || (id && number(version) === null) ||
        typeof key !== 'string' || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(key)) {
        return res.status(400).send((res.locals.tr?.('categorySettingsInvalid') ?? 'Проверьте название, код, родителя, описание и значок категории.'));
    }
    await model.save(Number(res.locals.admin.id), id, { name:name.trim(), slug, description:description.trim(), order:number(order),
        active:active === '1', icon:icon || null, parentId:number(parent), version:number(version), key:key.toLowerCase() });
    flash(req, 'success', 'Категория сохранена.');
    res.redirect(303, path);
}

module.exports = { list, editor, save };
