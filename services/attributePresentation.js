const { attributeRecords, translatedLocales } = require('./i18nSeed');

const defaultTerms = new Map(attributeRecords().map(({ id, labels }) => [id.join('\0'), labels]));

function attributeTextFor(language, overrides) {
    const localeIndex = translatedLocales.indexOf(language);
    return (field, part, value, source = '') => {
        // Unknown reference values can contain user data. Only translate matching catalog identities.
        const key = [field, part, source].join('\0');
        return overrides.get(key) ?? defaultTerms.get(key)?.[localeIndex] ?? value;
    };
}

function presentAttributeGroups(groups, { tr, attributeText = (_field, _part, value) => value } = {}) {
    return groups.map(({ ids, fields }) => ({
        ids,
        fields: fields.map(field => {
            const label = field.labelKey && tr ? tr(field.labelKey) : attributeText(field.key,'label',field.label);
            const unit = field.unit && attributeText(field.key,'unit',field.unit);
            return {
                key:field.key, type:field.type, label, unit,
                min:field.min, max:field.max, decimals:field.decimals, required:field.required,
                options:field.options?.map(option => {
                    const code = option.code ?? option;
                    return {
                        code, aliases:option.aliases ?? [],
                        label:attributeText(field.key,'value',option.label ?? option,code),
                        hint:option.hint == null ? undefined : attributeText(field.key,'hint',option.hint,code)
                    };
                })
            };
        })
    }));
}

module.exports = { attributeTextFor, presentAttributeGroups };
