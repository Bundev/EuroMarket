// Contextual expansions for unambiguous marketplace terms. Brand names are separate.
const concepts = [
    { slug:'passenger-cars', words:['автомобиль','автомобіль','car','cars','auto','autos','samochód','voiture','coche','automobile'] },
    { slug:'apartments', words:['квартира','apartment','wohnung','mieszkanie','appartement','apartamento','appartamento'] },
    { slug:'smartphones', words:['смартфон','телефон','smartphone','handy','telefon','teléfono','téléphone'] },
    { slug:'bicycles', words:['велосипед','bicycle','fahrrad','rower','vélo','bicicleta','bicicletta'] },
    { slug:'laptops', words:['ноутбук','laptop','notebook','portátil'] }
];
const index = new Map(concepts.flatMap(concept => concept.words.map(word => [word,concept])));
const bySlug = new Map(concepts.map(concept => [concept.slug,concept]));
const find = (word, equivalents) => bySlug.get(equivalents?.get(word)) || index.get(word);
function slugFor(word,equivalents) {
    return find(word,equivalents)?.slug;
}

function termsFor(word,equivalents) {
    return find(word,equivalents)?.words.slice() ?? [];
}

module.exports = { slugFor, termsFor, slugs:Object.freeze([...bySlug.keys()]) };
