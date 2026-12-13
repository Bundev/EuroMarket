const mock = {
    id:'mock',
    maxCostMicros:()=>0,
    async translate({target,text}){
        const labels={uk:'Тестовий переклад',pl:'Tłumaczenie testowe',de:'Testübersetzung',en:'Test translation',
            ru:'Тестовый перевод',fr:'Traduction de test',es:'Traducción de prueba',it:'Traduzione di prova'};
        return {...text,title:(labels[target]+': '+text.title).slice(0,200)};
    }
};

const available = () => process.env.NODE_ENV==='test' ? [mock] : [];
module.exports={available,ids:[mock.id],find:id=>available().find(provider=>provider.id===id)};
