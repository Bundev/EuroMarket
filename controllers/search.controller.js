const { translate } = require('../services/i18n');
const logError = require('../services/logError');
const listingModel = require('../models/listing.model');
const categoryModel = require('../models/category.model');
const searchFilters = require('../services/searchFilters');
const seo = require('../services/seo');
const breadcrumbs = require('../services/breadcrumbs');
const cardCategories = require('../services/cardCategories');
const { priceReductions } = require('../models/marketplaceTools.model');
const attributes = require('../services/listingAttributes');
const savedSearches = require('../models/savedSearch.model');
const smart = require('../services/smartSearch');
const suggestionsModel = require('../models/search.model');
const translations = require('../models/translations.model');
const translationTerms = require('../models/translationTerms.model');
const { slugFor } = require('../services/searchConcepts');
const { presentAttributeGroups } = require('../services/attributePresentation');

async function suggestions(req, res) {
    res.set('Cache-Control', 'private, no-store');
    const raw = req.query.q;
    if (typeof raw !== 'string' || raw.length > 100 || /\p{Cc}/u.test(raw) ||
        (req.query.country !== undefined && req.query.country_id !== undefined)) {
        return res.status(400).json({ error:(res.locals.tr?.('invalidSearchRequest') ?? 'Некорректный запрос.'), suggestions:[] });
    }
    const query = smart.normalize(raw);
    if (query.length < 2) return res.json({ suggestions:[] });
    if (query.length > 100 || smart.tokenize(query).length > 8) return res.status(400).json({ error:(res.locals.tr?.('queryTooLong') ?? "Запрос слишком длинный."), suggestions:[] });
    const countries = res.locals.countries;
    const countryCode = req.query.country;
    const countryParam = req.query.country_id;
    const country = countryCode !== undefined
        ? countries.find(item => item.code === countryCode)
        : countryParam !== undefined
            ? countries.find(item => String(item.id) === countryParam)
            : res.locals.selectedCountryInfo;
    if ((!country && countryCode !== undefined && countryCode !== 'all') ||
        (!country && countryParam !== undefined && countryParam !== '')) {
        return res.status(400).json({ error:(res.locals.tr?.('searchInvalidCountry') ?? 'Некорректная страна.'), suggestions:[] });
    }
    const countryId = country?.id ?? null;
    try {
        const [categories, brands, cities] = await Promise.all([
            categoryModel.getAllCategories({ includeInactive:true }),
            suggestionsModel.brandValues(query, countryId),
            suggestionsModel.cities(query, countryId)
        ]);
        const countryQuery = new URLSearchParams({ country_id: countryId ?? '' });
        const searchUrl = search => res.locals.localPath('/search') + '?' + new URLSearchParams({ search, country_id: countryId ?? '' });
        const localizedCategories = await translations.localizeCategories(categories,res.locals.contentLocale?.language);
        const conceptSlug = slugFor(query,await translationTerms.equivalents());
        const categorySuggestions = smart.categoryIndex(localizedCategories)
            .filter(({ item }) => smart.normalize(item.name).includes(query) || item.slug === conceptSlug)
            .slice(0, 3).map(({ item, label }) => ({ kind:'category', label, url:res.locals.localPath(seo.categoryPath(item.slug)) + '?' + countryQuery }));
        const citySuggestions = cities.slice(0, 2).map(city => ({ kind:'city', label:city.name, detail:res.locals.countryName(city.country_code, city.country),
            url:res.locals.localPath('/search') + '?' + new URLSearchParams({ country_id:city.country_id, city_id:city.id }) }));
        const language = res.locals.contentLocale?.language;
        const phrase = smart.popular.map(term => ({ term, label:smart.popularLabel(term,language) }))
            .filter(({ term, label }) => [term,label].some(value => smart.normalize(value).startsWith(query)))
            .slice(0, 2).map(({ term, label }) => ({ kind:'query', label, url:searchUrl(term) }));
        if (!phrase.length) phrase.push({ kind:'query', label:raw.trim(), url:searchUrl(raw.trim()) });
        const used = new Set(phrase.map(item => smart.normalize(item.label)));
        const brandSuggestions = brands.filter(label => {
            const text = smart.normalize(label);
            if (used.has(text)) return false;
            used.add(text);
            return true;
        }).slice(0, 3).map(label => ({ kind:'brand', label, url:searchUrl(label) }));
        return res.json({ suggestions:[...phrase, ...categorySuggestions, ...brandSuggestions, ...citySuggestions] });
    } catch (error) {
        logError('Ошибка поисковых подсказок:', error);
        return res.status(503).json({ error:(res.locals?.tr?.('searchSuggestionsUnavailable') ?? translate('ru', 'searchSuggestionsUnavailable')), suggestions:[] });
    }
}

async function searchPage(req, res) {
    try {
        const regional = require('../services/regionalSeo');
        const destination = req.params.market && regional.parse(req.path);
        if(req.params.market && !destination)return res.sendStatus(404);
        const region = destination && await regional.resolve(req.path);
        if(destination && !region)return res.sendStatus(404);
        const marketPath=region && regional.pathFor(region.code,region.city_id,destination.slug);
        const categoryTree = await translations.localizeCategories(await categoryModel.getAllCategories({ includeInactive: true }),res.locals.contentLocale?.language);
        const categories = categoryTree.filter(item => item.is_active);
        const category = req.params.slug
            ? categories.find(item => item.slug === req.params.slug)
            : null;
        if (req.params.slug && !category) {
            const alias = await categoryModel.findAlias(req.params.slug);
            if (alias) {
                const queryAt = req.originalUrl.indexOf('?');
                return res.redirect(301, res.locals.localPath(seo.categoryPath(alias)) + (queryAt >= 0 ? req.originalUrl.slice(queryAt) : ''));
            }
            return res.status(404).send((res.locals.tr?.('categoryNotFound') ?? 'Категория не найдена'));
        }
        const isFavoritesPage = req.path === '/favorites';
        const editId = req.query.edit_saved;
        const editingSearch = !region && !category && !isFavoritesPage && typeof editId === 'string' && /^[1-9]\d{0,19}$/.test(editId) &&
            req.session.user && await savedSearches.find(req.session.user.id, editId);
        if (editId !== undefined && !editingSearch) return res.sendStatus(404);
        const canonicalAction = marketPath || (isFavoritesPage ? '/favorites' : category ? seo.categoryPath(category.slug) : '/search');
        const searchAction = res.locals.localPath(canonicalAction);
        const criteria={...req.query};
        if(region){
            const expected={country_id:String(region.id),city_id:region.city_id?String(region.city_id):'',category_id:region.category_id?String(region.category_id):''};
            if(Object.entries(expected).some(([name,value])=>criteria[name]!==undefined && typeof criteria[name]==='string' && criteria[name]!==value)){
                const target=new URLSearchParams();
                for(const [name,value] of Object.entries({...expected,...criteria}))if(typeof value==='string')target.set(name,value);
                if(!target.get('country_id'))target.delete('city_id');
                return res.redirect(302,res.locals.localPath('/search')+'?'+target);
            }
            Object.assign(criteria,expected);
        }
        const { filters, currencies, locationError, filterError: criteriaError } =
            await searchFilters.parse(criteria, res.locals.countries, categories, category);
        if (locationError) return res.status(400).send(res.locals.uiText?.(locationError) ?? locationError);
        const { search, countryId, cityId, categoryId, minPrice, maxPrice, currency } = filters;
        const selectedCategory = category || categories.find(item => Number(item.id) === categoryId);
        const navigation = selectedCategory
            ? categoryModel.getCategoryNavigation(selectedCategory, categories)
            : { categoryIds: null, subcategories: [] };
        const sort = !search && req.query.sort === 'relevance' ? 'newest' : req.query.sort ?? (search ? 'relevance' : 'newest');
        filters.sort = sort;
        filters.categoryIds = navigation.categoryIds;
        if (isFavoritesPage) filters.favoriteUserId = req.session.user.id;
        let filterError = criteriaError;
        const attributeGroups = presentAttributeGroups(attributes.groups(categories),res.locals);
        let attributeQuery = new URLSearchParams();
        try {
            const selected = attributes.filters(attributes.fieldsFor(selectedCategory?.id, categories), req.query);
            filters.attributeFilters = selected.constraints;
            attributeQuery = selected.query;
            filters.attributeQuery = attributeQuery.toString();
        } catch (error) {
            filterError ||= attributes.errorText(error, res.locals);
        }
        if (!filterError && (typeof sort !== 'string' || !Object.hasOwn(listingModel.SEARCH_SORTS, sort))) {
            filterError = 'Выберите сортировку из списка.';
        } else if (!filterError && !currency && ['price_asc', 'price_desc'].includes(sort)) {
            filterError = 'Выберите валюту для фильтрации или сортировки по цене.';
        }

        const pageInput = req.query.page;
        const parsedPage = typeof pageInput === 'string' && /^[1-9]\d*$/.test(pageInput)
            ? Number(pageInput)
            : 1;
        const requestedPage = Number.isSafeInteger(parsedPage) ? parsedPage : 1;
        const result = filterError
            ? { listings: [], total: 0, page: 1, totalPages: 0 }
            : await listingModel.searchListings({ ...filters, smartPlan:search ? smart.searchPlan(search, categoryTree,
                await translationTerms.equivalents(), await require('../services/listingTranslationQueue').installed() ? res.locals.contentLocale.language : null) : null }, requestedPage);

        const isCleanCategory = Boolean(category && !filterError && !search && countryId === null &&
            cityId === null && !currency && minPrice === null && maxPrice === null && sort === 'newest' &&
            Object.keys(req.query).every(key => key === 'page' || /^(?:utm_[a-z_]+|gclid|fbclid)$/.test(key)) &&
            (pageInput === undefined || String(result.page) === pageInput));
        const categoryLink = slug => region ? res.locals.localPath(regional.pathFor(region.code,region.city_id,slug)) : res.locals.localPath(seo.categoryPath(slug)) + (countryId !== null ? '?country_id=' + countryId : '');
        const byId = new Map(categoryTree.map(item => [item.id,item]));
        const parent = category && byId.get(category.parent_id);
        if (category && !region) {
            const label = seo.plain(category.name, 80);
            const titleLabel = categories.some(item => item.id !== category.id && seo.plain(item.name, 80) === label)
                ? label + ' · ' + seo.plain(category.slug, 60) : label;
            const pageLabel = result.page > 1 ? res.locals.tr('localizedPageSuffix', { page: result.page }) : '';
            const ancestors = categoryModel.getCategoryAncestors(category, categoryTree).filter(item => item.is_active);
            res.locals.pageBreadcrumbs = breadcrumbs.trail(...ancestors.map((item, index, items) => ({
                name: item.name, path: index === items.length - 1 ? seo.pagedPath(searchAction, result.page) : seo.categoryPath(item.slug)
            })));
            seo.apply(res, {
                path: seo.pagedPath(canonicalAction, result.page),
                title: category.seoTitle || (category.translated ? titleLabel + pageLabel + ' | ' + res.locals.siteBranding.name : res.locals.tr('categorySeoTitle', { title: titleLabel, page: pageLabel })),
                description: category.seoDescription || (category.translated ? category.description || label : res.locals.tr('categorySeoDescription', { category: label, slug: category.slug, page: pageLabel })),
                languages: isCleanCategory ? await translations.categoryLanguages(category.id) : [],
                indexable: isCleanCategory
            });
        }

        let regionalLinks=[];
        let regionalSummary=null;
        if(region){
            const language=res.locals.contentLocale.language;
            const market=await require('../services/marketSettings').publicLanguages();
            res.locals.selectedCountry=region.code;
            res.locals.selectedCountryInfo=res.locals.countries.find(item=>Number(item.id)===countryId);
            const country=res.locals.countryName(region.code,region.name);
            const city=filters.cityName || '';
            const place=city?city+' · '+country:country;
            const name=category?.name || res.locals.tr('publicListings');
            const heading=name+' · '+place;
            const clean=!filterError && !search && requestedPage===1 &&
                Object.keys(req.query).every(key=>/^(?:utm_[a-z_]+|gclid|fbclid)$/.test(key));
            const [record,available,links]=await Promise.all([
                regional.details(countryId,cityId||0,categoryId||0),
                category ? translations.categoryLanguages(category.id).then(codes=>['ru',...codes]) : require('../services/i18n').keys,
                regional.related(res.locals.seoConfig,market,language,{country:countryId,city:cityId||0,category:categoryId||0})
            ]);
            const variants=result.total>=Number(record.min_keep||2)
                ? regional.languages(res.locals.seoConfig,market,{...record,path:marketPath},available) : [];
            const line=res.locals.tr('seoRegionSummary',{title:heading,count:res.locals.number(result.total)});
            const placeCrumbs=[{name:country,path:regional.pathFor(region.code),literal:true}];
            if(city)placeCrumbs.push({name:city,path:regional.pathFor(region.code,cityId),literal:true});
            if(category)for(const item of categoryModel.getCategoryAncestors(category,categoryTree).filter(item=>item.is_active))
                placeCrumbs.push({name:item.name,path:regional.pathFor(region.code,cityId,item.slug),literal:true});
            res.locals.pageBreadcrumbs=breadcrumbs.trail(...placeCrumbs);
            seo.apply(res,{path:marketPath,title:heading+' | '+res.locals.siteBranding.name,description:line,
                templateValues:{country,city,category:category?.name},languages:variants,indexable:clean && variants.includes(language),
                structured:clean && variants.includes(language)?{'@context':'https://schema.org','@graph':[
                    {'@type':'CollectionPage',name:heading,url:seo.absolute(res,seo.localePath(language,marketPath))}
                ]}:null});
            res.locals.seoH1 ||= heading;
            regionalSummary=line;
            regionalLinks=links;
        }else if(category && !isFavoritesPage && isCleanCategory){
            const market=await require('../services/marketSettings').publicLanguages();
            regionalLinks=await regional.related(res.locals.seoConfig,market,res.locals.contentLocale.language,{category:category.id});
        }
        if (!region && !category && !isFavoritesPage && search) {
            res.locals.pageBreadcrumbs = [
                ...breadcrumbs.forRequest(req),
                { name: search, path: searchAction, literal: true }
            ];
        }

        const query = searchFilters.params(filters);
        if (editingSearch) query.set('edit_saved', editingSearch.id);
        query.set('sort', sort);
        if (category && countryId === null) query.set('country_id', '');
        let correction = null;
        if (search && !filterError && result.total < 2 && !isFavoritesPage) {
            const token = smart.tokenize(search).find(value => value.length >= 4);
            const brandWords = token ? await suggestionsModel.brandValues(token.slice(0, 2), countryId).catch(() => []) : [];
            const label = smart.correction(search, categoryTree, brandWords);
            if (label) {
                const corrected = new URLSearchParams(query);
                corrected.set('search', label);
                correction = { label:smart.popularLabel(label,res.locals.contentLocale?.language), href:searchAction + '?' + corrected };
            }
        }
        if (req.catalogMetricsEnabled && !filterError && !isFavoritesPage) {
            req.catalogMeasurement = require('../services/catalogSearchMeasurement').search(req, filters, category, result.total, requestedPage, correction);
        }

        const chips = buildChips({ query, searchAction, category, selectedCategory, filters, countries:res.locals.countries, locale:res.locals });
        const pageUrl = page => {
            if (isCleanCategory || (region && !search && Object.keys(req.query).every(key=>key==='page'))) return seo.pagedPath(searchAction, page);
            const params = new URLSearchParams(query);
            params.set('page', String(page));
            return searchAction + '?' + params.toString();
        };
        const pageNumbers = new Set([1, result.totalPages]);
        const startPage = Math.max(2, Math.min(result.page - 1, result.totalPages - 3));
        const endPage = Math.min(result.totalPages - 1, Math.max(result.page + 1, 4));
        for (let page = startPage; page <= endPage; page++) pageNumbers.add(page);
        const paginationItems = [];
        let previousPage = 0;
        for (const page of [...pageNumbers].filter(page => page > 0).sort((a, b) => a - b)) {
            if (page - previousPage > 1) paginationItems.push(null);
            paginationItems.push(page);
            previousPage = page;
        }

        if (!region && !category && !isFavoritesPage && res.locals.seoConfig?.enabled) {
            seo.apply(res,{path:'/search',title:res.locals.tr('listingSearchTitle') + ' — ' + res.locals.siteBranding.name,
                description:res.locals.tr('listingSearchTitle'),indexable:false,languages:[]});
        }
        const categoryCounts=!isFavoritesPage ? await categoryModel.listingCounts(categoryTree,{countryId,cityId:region?cityId:null}) : new Map();
        if(!filterError&&!isFavoritesPage&&!category&&requestedPage===1)
            require('../services/seoGa4').afterResponse(req,res,'search');
        res.status(filterError ? 400 : 200).render('pages/search', {
            siteAd: isFavoritesPage || filterError ? null : await require('../services/siteAds').slot(req,res,category?'category':'search',{
                country:res.locals.countries.find(row=>Number(row.id)===countryId)?.code,city:cityId,category:category?.id || categoryId
            }),
            cardCategory: await cardCategories(categoryTree),
            priceReductions: await priceReductions(result.listings),
            ...filters,
            category,
            correction,
            regionalLinks,
            regionalSummary,
            chips,
            sortUrl(value) {
                const params = new URLSearchParams(query);
                params.set('sort',value);
                return searchAction+'?'+params;
            },
            parentCategory: parent?.is_active ? parent : null,
            categoryCounts,
            categoryLink,
            listingPath: listing => res.locals.localPath(seo.listingPath(listing)),
            isFavoritesPage,
            saveFields: !isFavoritesPage && !filterError ? searchFilters.params(filters) : null,
            editingSearch,
            searchAction,
            subcategories: region ? navigation.subcategories.filter(item=>categoryCounts.get(item.id)>0) : navigation.subcategories,
            minPriceInput: typeof req.query.min_price === 'string' ? req.query.min_price : '',
            maxPriceInput: typeof req.query.max_price === 'string' ? req.query.max_price : '',
            categories,
            categoryLabel: item => categoryModel.getCategoryAncestors(item, byId).filter(node => node.is_active).map(node => node.name).join(' / '),
            attributeGroups,
            attributeQuery,
            currencies,
            filterError,
            ...result,
            pageUrl,
            paginationItems
        });

    } catch (error) {
        if (error.code==='ER_AVIZO_POOL_BUSY') return require('../middleware/httpErrors').busy(req,res);
        logError('Ошибка поиска:', error);
        res.status(500).send((res.locals?.tr?.('serverErrorShort') ?? translate('ru', 'serverErrorShort')));
    }
}

function buildChips({ query, searchAction, category, selectedCategory, filters, countries, locale }) {
    const { countryId, cityId, cityName, currency, minPrice, maxPrice, search } = filters;
    const country = countries.find(item => Number(item.id) === countryId);
    const countryLabel = country && locale.countryName(country.code, country.name);
    const attrKeys = [...new Set([...query.keys()].filter(key => key.startsWith('attr_')))];
    const entries = [
        countryId !== null && [locale.tr('country') + ': ' + countryLabel, ['country_id','city_id']],
        cityId !== null && [locale.tr('city') + ': ' + cityName, ['city_id']],
        !category && selectedCategory && [locale.tr('category') + ': ' + selectedCategory.name, ['category_id',...attrKeys]],
        currency && [locale.tr('currency') + ': ' + currency, ['currency','min_price','max_price']],
        minPrice !== null && [locale.tr('savedSearchPriceFrom', { price: minPrice + ' ' + currency }), ['min_price']],
        maxPrice !== null && [locale.tr('savedSearchPriceTo', { price: maxPrice + ' ' + currency }), ['max_price']],
        ...(filters.attributeFilters || []).map(constraint => {
            const key = 'attr_' + constraint.key;
            return [attributes.labels([constraint], locale)[0], [key,key + '_min',key + '_max']];
        })
    ].filter(Boolean);
    const href = (params, path = searchAction) => path + (params.size ? '?' + params : '');
    return {
        items: entries.map(([label, keys]) => {
            const remaining = new URLSearchParams(query);
            keys.forEach(key => remaining.delete(key));
            if (keys.includes('currency') && remaining.get('sort')?.startsWith('price_')) remaining.delete('sort');
            return { label, href:href(remaining) };
        }),
        reset: href(new URLSearchParams(search ? { search } : {}))
    };
}

module.exports = { searchPage, suggestions };
