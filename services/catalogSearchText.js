const { normalize, popular, popularLabel } = require('./smartSearch');
const { keys } = require('./i18n');
const { termsFor } = require('./searchConcepts');

// Only reviewed product terms are eligible. Unknown tokens can be names, addresses or account information.
const productWords = [
    "bicycle bike helmet mountain electric fridge refrigerator washing machine vacuum camera television tablet monitor console sofa chair table stroller wardrobe dress shoes boots jacket toys dog cat aquarium garden drill furniture keyboard headphones guitar printer diesel petrol hybrid automatic manual gaming used new black white red blue green wireless compact portable refurbished",
    "велосипед горный шлем электрический холодильник стиральная машина пылесос фотоаппарат телевизор планшет монитор приставка диван кресло стол коляска детская шкаф платье обувь куртка игрушки собака кошка аквариум сад дрель мебель клавиатура наушники гитара принтер дизель бензин гибрид автомат механика игровой новый новая черный чёрный белый красный синий зеленый зелёный беспроводной велосипедов компьютер",
    "велосипед гірський шолом електричний холодильник пральна машина пилосос фотоапарат телевізор планшет монітор приставка диван крісло стіл візок дитячий дитяча шафа сукня взуття куртка іграшки собака кіт акваріум сад дриль меблі клавіатура навушники гітара принтер дизель бензин гібрид автомат механіка ігровий новий нова чорний білий червоний синій зелений бездротовий комп'ютер",
    "rower górski kask elektryczny lodówka pralka odkurzacz aparat telewizor tablet monitor konsola sofa fotel stół wózek dziecięcy szafa sukienka buty kurtka zabawki pies kot akwarium ogród wiertarka meble klawiatura słuchawki gitara drukarka diesel benzyna hybryda automat używany używana nowy nowa czarny biały czerwony niebieski zielony bezprzewodowy",
    "fahrrad mountainbike helm elektrisch kühlschrank waschmaschine staubsauger kamera fernseher tablet monitor konsole sofa sessel tisch kinderwagen kleiderschrank kleid schuhe jacke spielzeug hund katze aquarium garten bohrmaschine möbel tastatur kopfhörer gitarre drucker diesel benzin hybrid automatik gebraucht neu schwarz weiß rot blau grün kabellos",
    "vélo montagne électrique casque réfrigérateur lave linge aspirateur appareil photo téléviseur tablette écran console canapé fauteuil table poussette armoire robe chaussures veste jouets chien chat aquarium jardin perceuse meubles clavier écouteurs guitare imprimante diesel essence hybride occasion neuf neuve noir blanc rouge bleu vert",
    "bicicleta montaña eléctrica casco frigorífico nevera lavadora aspiradora cámara televisor tableta pantalla consola sofá sillón mesa carrito armario vestido zapatos chaqueta juguetes perro gato acuario jardín taladro muebles teclado auriculares guitarra impresora diésel gasolina híbrido usado nuevo negra blanco rojo azul verde",
    "bicicletta montagna elettrica casco frigorifero lavatrice aspirapolvere fotocamera televisore tablet schermo console divano poltrona tavolo passeggino armadio vestito scarpe giacca giocattoli cane gatto acquario giardino trapano mobili tastiera cuffie chitarra stampante diesel benzina ibrido usato nuovo nero bianco rosso blu verde",
    "apple iphone ipad macbook air pro max mini ultra samsung galaxy google pixel sony playstation xbox nintendo switch lenovo thinkpad dell asus acer hp bosch siemens electrolux miele dyson lg nokia xiaomi redmi volkswagen golf mercedes benz bmw audi passat škoda skoda octavia toyota corolla ford focus renault clio fiat panda opel astra peugeot citroën"
].flatMap(line=>line.split(' '));
const suggested = popular.flatMap(phrase=>keys.map(language=>normalize(popularLabel(phrase,language))));
const concepts = ['car','apartment','smartphone','bicycle','laptop'].flatMap(word=>termsFor(word));
const trusted = new Set([...productWords,...concepts,...suggested.flatMap(phrase=>phrase.split(/[ -]+/u))]);

function safeSearchText(value) {
    const text = normalize(value).replaceAll('\u2019',"'");
    if (!text || text.length>100 || !/^[\p{L}\p{M}0-9' -]+$/u.test(text)) return null;
    const words=text.split(/[ -]+/u);
    if (words.length>8 || !words.some(word=>trusted.has(word) && /\p{L}{2}/u.test(word))) return null;
    const model = word => /^(?:\d{1,4}|(?:s|a|x|m|ps|rtx|gtx)\d{1,4}|\d{1,4}(?:gb|tb|\u0433\u0431|\u0442\u0431|cm|mm|\u0441\u043c|\u043c\u043c))$/u.test(word);
    const digits=text.replace(/[^0-9]/g,'');
    if (digits.length>=7 || words.filter(word=>/^\d+$/.test(word)).length>1) return null;
    return words.every(word=>trusted.has(word)||model(word)) ? text : null;
}

module.exports={safeSearchText};
