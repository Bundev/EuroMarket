(() => {
    const metadata = document.querySelector('meta[name="ui-translations"]');
    const translations = JSON.parse(metadata?.content || '{}');
    window.EuroMarketText = (value, params) => {
        const translated = Object.hasOwn(translations, value) ? translations[value] : value;
        if (!params || typeof translated !== 'string') return translated;
        return translated.replace(/\{([a-zA-Z0-9_]+)\}/g, (match, name) =>
            Object.hasOwn(params, name) ? String(params[name]) : match
        );
    };
})();
