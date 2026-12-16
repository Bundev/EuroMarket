const {createHash,createHmac}=require('node:crypto');
const sharp=require('sharp');

const sha=value=>createHash('sha256').update(value).digest();
const normalize=value=>String(value??'').normalize('NFKC').toLowerCase().trim().replace(/\s+/gu,' ');
const signature=(kind,value)=>sha(JSON.stringify([kind,value])).subarray(0,16);
const specialOffer=/(?:^|[^\p{L}])(?:rent(?:al)?|lease|spare parts?|for parts|swap|exchange|trade[- ]in|посуточно|под разбор|на запчасти|запчастин[аиуы]?|оренд[ауи]|аренд[ауиы]|обмін|обмен|wynajem|zamiana|na części|vermietung|ersatzteile?|tausch|location|pièces détachées|échange|alquiler|repuestos|intercambio|noleggio|ricambi|scambio)(?![\p{L}])/iu;

const {domain,urls,textSignals}=require('./contentSafety');

function words(value){
    return (normalize(value).match(/[\p{L}\p{N}]{2,35}/gu)||[]).slice(0,240);
}
function tokens(title,description,secret){
    const wordsInTitle=new Set(words(title));
    const content=[...new Set(words(description))].slice(0,120);
    const digest=word=>createHmac('sha256',secret).update('af-listing-token:'+word).digest('hex').slice(0,24);
    return [...new Set([...Array.from(wordsInTitle,word=>digest('t:'+word)),...content.map(word=>digest('d:'+word))])].sort();
}
function tokenSignatures(list){
    if(list.length<5)return [];
    return Array.from({length:24},(_,seed)=>{
        let min=0xffffffff;
        for(const token of list){
            const value=Number.parseInt(token.slice(0,8),16);
            let mixed=Math.imul(value^(seed*0x9e3779b9),0x85ebca6b);
            mixed=Math.imul(mixed^(mixed>>>13),0xc2b2ae35);
            min=Math.min(min,(mixed^(mixed>>>16))>>>0);
        }
        return min;
    }).reduce((groups,item,index)=>{
        if(index%4===0)groups.push([]);
        groups.at(-1).push(item);
        return groups;
    },[]).map((band,index)=>signature('text:'+index,band));
}
function similarity(left,right){
    const tokens=new Set(right);
    const common=left.filter(value=>tokens.has(value)).length;
    return common/(left.length+right.length-common||1);
}

async function imageFingerprint(data){
    const exact=sha(data);
    try{
        const input=sharp(data,{limitInputPixels:24000000,failOn:'warning',sequentialRead:true});
        const meta=await input.metadata();
        if(!['jpeg','png','webp'].includes(meta.format)||meta.width>8192||meta.height>8192||(meta.pages||1)!==1)return {exact,visual:null};
        const pixels=await input.rotate().flatten({background:'#fff'}).resize(9,8,{fit:'fill'}).greyscale().raw().timeout({seconds:3}).toBuffer();
        const visual=Buffer.alloc(8),mean=pixels.reduce((a,b)=>a+b,0)/72;
        if(pixels.reduce((sum,value)=>sum+(value-mean)**2,0)/72<100)return {exact,visual:null};
        for(let y=0;y<8;y++)for(let x=0;x<8;x++)if(pixels[y*9+x]-pixels[y*9+x+1]>2)visual[y]|=1<<x;
        return {exact,visual};
    }catch{return {exact,visual:null};}
}
function imageSignatures(exact,visual){
    return [...(exact?[signature('photo:sha256',exact.toString('hex'))]:[]),
        ...(visual?Array.from(visual,(value,index)=>signature('photo:'+index,value)):[])];
}
function distance(left,right){
    let count=0;
    for(let i=0;i<8;i++)for(let value=left[i]^right[i];value;value&=value-1)count++;
    return count;
}

function priceGroup(listing,attributes){
    const condition=normalize(listing.item_condition);
    const brand=attributes.find(([key])=>/(?:^|_)brand$/.test(key));
    const model=attributes.find(([key])=>/(?:^|_)model$/.test(key));
    if(!brand||!model||!normalize(brand[1])||!normalize(model[1])||!condition||!(Number(listing.price)>0)||
        !/^[A-Z]{3}$/.test(listing.currency||'')||specialOffer.test(normalize([listing.category_slug,listing.title,listing.description].join(' '))))return null;
    return sha(JSON.stringify([listing.country_id,listing.category_id,listing.currency,condition,attributes]));
}
function median(sorted){
    const mid=Math.floor(sorted.length/2);
    return sorted.length%2?sorted[mid]:(sorted[mid-1]+sorted[mid])/2;
}
function comparePrice(price,rows){
    const peers=new Map();
    for(const row of rows)if(!peers.has(row.user_id)&&Number(row.price)>0)peers.set(row.user_id,Number(row.price));
    if(peers.size<8)return {count:peers.size};
    const values=[...peers.values()].sort((a,b)=>a-b);
    const center=median(values);
    const mad=median(values.map(value=>Math.abs(value-center)).sort((a,b)=>a-b));
    const ratio=Number(price)/center;
    const outlier=(ratio<0.5||ratio>2)&&Math.abs(Number(price)-center)>Math.max(center*0.3,4.5*mad);
    return {count:values.length,median:center,mad,ratio:Math.round(ratio*100)/100,outlier};
}

const signalBits={image:1,text:2,price:4,link:8,language:16};
function grade(evidence){
    const {images,duplicates,price,flags,links}=evidence;
    const confirmedDomain=links.includes('denied');
    const repeat=duplicates.some(item=>item.kind==='republication');
    const copied=duplicates.filter(item=>item.kind==='copy').length;
    const contributions={image:images.length?8:0,text:copied>=2?34:copied===1?25:repeat?6:duplicates.length?4:0,
        price:price.outlier?22:0,link:confirmedDomain?64:links.length?22:0,
        language:flags.includes('bankDetails')?45:flags.length?24:0};
    // Correlated photo and text observations add limited evidence.
    if(contributions.text>=25)contributions.image=Math.min(contributions.image,4);
    if(!flags.length&&!links.length&&!price.outlier)contributions.text=Math.min(contributions.text,21);
    if(confirmedDomain&&flags.length)contributions.language=Math.min(24,contributions.language);
    return {score:Math.min(100,Object.values(contributions).reduce((total,value)=>total+value,0)),contributions,
        signals:Object.keys(signalBits).reduce((mask,key)=>mask|(contributions[key]?signalBits[key]:0),0)};
}

module.exports={sha,normalize,domain,urls,textSignals,tokens,tokenSignatures,similarity,imageFingerprint,imageSignatures,distance,priceGroup,comparePrice,grade,signalBits};
