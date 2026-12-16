const {createHmac}=require('node:crypto');
const {linkCodes,textSignals,request,negative}=require('./contentSafety');

const bits={link:1,denied:2,credentials:4,advance:8,impersonation:16,offsite:32,app:64,payment:128,promo:256};
const warningKeys={link:'chatRiskLink',denied:'chatRiskDenied',credentials:'chatRiskCredentials',advance:'chatRiskAdvance',
    impersonation:'chatRiskImpersonation',offsite:'chatRiskOffsite',app:'chatRiskApp',payment:'chatRiskPayment'};
const priority=['denied','credentials','impersonation','offsite','app','payment','advance','link'];
const explicit=/\bhttps?:\/\/[^\s<>"'{}]{1,2048}/giu;
const invisible=/[\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/u;
const institution=/(?:avizo|euromarket|paypal|dhl|dpd|inpost|ups|fedex|gls|nov[aа]\s?po[sš]t[aа]|нова пошта|новая почта|bank|банк|banco|banque|banca)/iu;
const representation=/(?:i am |we are |official support|support team|security team|je suis|équipe de sécurité|soy de|somos de|sono di|assistenza ufficiale|ich bin|wir sind|kundendienst|jestem z|jesteśmy z|dział bezpieczeństwa|я з |ми з |я із |я из |мы из |служба (?:безпек|безопасност|підтрим|поддерж)|співробітник|сотрудник)/iu;
const bankSecret=/(?:bank(?:ing)? password|card password|verification code|one.time code|банківськ.{0,15}парол|банковск.{0,15}парол|одноразов.{0,10}код|hasł.{0,12}bank|kod jednorazow|bankpasswort|einmalcode|mot de passe bancaire|code à usage unique|contraseña bancaria|código de un solo uso|password bancari|codice monouso)/iu;
const install=/(?:install|download|встановіть|завантажте|установите|скачайте|zainstaluj|pobierz|herunterladen|installez|téléchargez|descarga|scarica)/iu;
const packageTerm=/(?:\.apk\b|\.exe\b|anydesk|teamviewer|remote access|віддален.{0,8}доступ|удал[её]нн.{0,8}доступ|zdaln.{0,8}dostęp|fernzugriff|accès à distance|acceso remoto|accesso remoto)/iu;
const paymentContext=/(?:payment|payout|refund|оплат|платіж|плат[её]ж|płatnoś|zahlung|paiement|pago|pagamento)/iu;
const paid=/(?:payment (?:received|confirmed)|already paid|платіж підтвердж|вже сплат|плат[её]ж подтвержд|уже оплат|płatność potwierdz|już zapłac|zahlung bestätigt|bereits bezahlt|paiement confirm|déjà payé|pago confirm|ya he pagado|pagamento conferm|già pagato)/iu;
const promo=/(?:exclusive offer|limited time|discount|subscribe|sponsored|знижк|акційн|підпиші|скидк|подпиш|rabatu?|promocj|subskryb|sonderangebot|rabatt|abonnier|réduction|abonnez|descuento|suscríb|sconto|iscriv)/iu;

function inspect(body,settings){
    const standard=textSignals(body,settings);
    let mask=standard.links.length?bits.link:0;
    if(standard.links.includes('denied'))mask|=bits.denied;
    if(standard.flags.includes('bankDetails'))mask|=bits.credentials;
    if(standard.flags.includes('advance'))mask|=bits.advance;
    if(standard.flags.includes('offsitePayment')&&(standard.links.length||paymentContext.test(body)))mask|=bits.offsite;
    for(const clause of body.normalize('NFKC').split(/[!?;\n]+|\.(?=\s|$)/gu)){
        if(negative.test(clause))continue;
        if(request.test(clause)&&bankSecret.test(clause))mask|=bits.credentials;
        const hasAction=request.test(clause)||standard.hasUrl||(mask&(bits.credentials|bits.offsite|bits.link));
        if(hasAction&&institution.test(clause)&&representation.test(clause))mask|=bits.impersonation;
        if(install.test(clause)&&packageTerm.test(clause))mask|=bits.app;
        if(paid.test(clause)&&(mask&(bits.offsite|bits.link|bits.credentials)))mask|=bits.payment;
        if(promo.test(clause))mask|=bits.promo;
    }
    return mask;
}

function present(body,settings){
    const parts=[];
    let from=0,warning=inspect(body,settings),links=0;
    for(const match of body.matchAll(explicit)){
        if(++links>12)break;
        const original=match[0].replace(/[),.;!?]+$/u,'');
        let url;
        try{url=new URL(original);}catch{continue;}
        if(!['http:','https:'].includes(url.protocol)||!url.hostname||invisible.test(original))continue;
        const codes=linkCodes(url,settings);
        const denied=codes.includes('denied');
        const caution=codes.length>0||Boolean(warning&(bits.offsite|bits.credentials|bits.impersonation|bits.app|bits.payment));
        if(caution)warning|=bits.link;
        if(denied)warning|=bits.denied;
        if(match.index>from)parts.push({text:body.slice(from,match.index)});
        if(denied||url.username||url.password)parts.push({host:url.hostname,denied:true});
        else parts.push({host:url.hostname,href:url.href,caution});
        from=match.index+original.length;
    }
    if(from<body.length)parts.push({text:body.slice(from)});
    return {parts,warning:warningKeys[priority.find(name=>warning&bits[name])]||null};
}

function fingerprints(body){
    const words=body.normalize('NFKC').toLowerCase()
        .replace(explicit,' url ').replace(/[\p{L}\p{N}._+-]+@[\p{L}\p{N}.-]+/gu,' email ')
        .replace(/\p{N}+/gu,' number ').match(/[\p{L}]{2,32}/gu)?.slice(0,48)||[];
    const secret=process.env.SESSION_SECRET;
    if(words.length<5||!secret)return {exact:null,similar:null};
    const keyed=(namespace,value)=>createHmac('sha256',secret).update(namespace).update(value).digest();
    const exact=keyed('message-template:',words.join(' '));
    const tokens=[...new Set(words)].slice(0,24);
    const similar=Buffer.concat(tokens.map(word=>keyed('message-similarity:',word).subarray(0,8)));
    return {exact,similar:tokens.length>=5?similar:null};
}

function matcher(left){
    if(!left)return ()=>false;
    const tokens=new Set();
    for(let index=0;index<left.length;index+=8)tokens.add(left.readBigUInt64BE(index));
    return right=>{
        if(!right)return false;
        let common=0;
        for(let index=0;index<right.length;index+=8)if(tokens.has(right.readBigUInt64BE(index)))common++;
        return common>=4&&common/(tokens.size+right.length/8-common)>=0.72;
    };
}
function redacted(body){
    return body.replace(explicit,'[URL]')
        .replace(/[\p{L}\p{N}._+-]+@[\p{L}\p{N}.-]+/gu,'[email]')
        .replace(/\p{N}(?:[\p{N}\s().+-]*\p{N})?/gu,'[…]')
        .replace(/(?<=[\p{L}\p{N}])[:=]\s*\S{2,80}/gu,': […]');
}

module.exports={bits,warningKeys,inspect,present,fingerprints,matcher,redacted};
