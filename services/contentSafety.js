const {isIP}=require('node:net');
const {domainToASCII,domainToUnicode}=require('node:url');

const shorteners=new Set(['bit.ly','tinyurl.com','t.co','cutt.ly','t.ly','is.gd','rebrand.ly','shorturl.at']);
const brands=['paypal','google','microsoft','dhl','dpd','avizo','euromarket','inpost','novaposhta','privatbank','santander','mbank','volksbank','fedex','ups','gls','stripe','wise'];
const homographs={'а':'a','е':'e','о':'o','р':'p','с':'c','х':'x','і':'i','у':'y','ӏ':'l','ѕ':'s','ԁ':'d','ɑ':'a','ο':'o','ρ':'p','ι':'i','ℓ':'l'};
// A request or instruction is required in the same sentence. Negated warnings carry no signal.
const request=/(?:please|must|send|provide|enter|pay|потрібн|надішл|введіть|сплатіть|прошу|нужн|пришл|введите|оплатите|proszę|należy|wyślij|wpisz|wpłać|müssen|bitte|senden sie|eingeben|überweisen|veuillez|envoyez|saisissez|payez|envíe|introduzca|debe|pague|invia|inserisci|devi|paga)/iu;
const negative=/(?:never|do not|don't|не (?:надсилайте|переказуйте|вводьте|відправляйте|отправляйте|передавайте|вводите|платіть|платите)|nie (?:wysyłaj|podawaj|wpłacaj)|niemals|auf keinen fall|ne (?:communiquez|saisissez|payez) pas|no (?:envíe|pague|introduzca)|non (?:inviare|pagare|inserire))/iu;
const advance=/(?:advance payment|pay upfront|deposit before|передоплат|предоплат|завдаток|задаток|zaliczk|przedpłat|vorkasse|anzahlung|acompte|paiement anticipé|anticipo|pago por adelantado|acconto|pagamento anticipato)/iu;
const credentials=/(?:\bcvv2?\b|\bcvc2?\b|\bpin\b|\botp\b|sms code|код (?:з|із|из) sms|код (?:підтвердження|подтверждения)|kod (?:sms|potwierdzający)|sicherheitscode|bestätigungscode|code de confirmation|code de sécurité|código de (?:confirmación|seguridad)|codice (?:di conferma|di sicurezza))/iu;
const urgency=/(?:before shipping|before delivery|within [0-9]+|immediately|only today|до відправ|до відправлення|до доставки|до отправ|негайно|срочно|przed wysyłką|natychmiast|vor dem versand|sofort|avant l.envoi|immédiatement|antes del envío|inmediatamente|prima della spedizione|immediatamente)/iu;
const offsite=/(?:verify|confirm|unlock|receive (?:your )?payment|підтвердіть|отримайте оплату|подтвердите|получите оплату|potwierdź|odbierz płatność|bestätigen|zahlung erhalten|confirmez|recevez le paiement|confirme|reciba el pago|conferma|ricevi il pagamento)/iu;

function domain(input){
    const value=String(input??'').trim().replace(/\.$/,'').toLowerCase();
    const ascii=domainToASCII(value);
    return ascii.length<=253&&/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(ascii)&&
        /^[\p{L}\p{N}.-]+$/u.test(value)&&!isIP(ascii)?ascii:null;
}
const hasDomain=(host,list)=>list.some(rule=>host===rule||host.endsWith('.'+rule));

function linkCodes(url,settings,masked=false){
    const detected=new Set();
    const host=url.hostname.toLowerCase().replace(/\.$/,'');
    if(hasDomain(host,settings.denied_domains))return ['denied'];
    if(hasDomain(host,settings.allowed_domains)&&!url.username&&!url.password)return [];
    if(masked)detected.add('masked');
    if(url.username||url.password)detected.add('credentialsInUrl');
    if(isIP(host.replace(/^\[|\]$/g,''))||host==='localhost'||host.endsWith('.localhost')||host.endsWith('.local'))detected.add('ip');
    if(hasDomain(host,[...shorteners]))detected.add('shortened');
    const unicode=domainToUnicode(host);
    const folded=unicode.replace(/./gu,c=>homographs[c]||c);
    const label=folded.split('.').slice(0,-1);
    const official=brands.some(brand=>hasDomain(host,[brand+'.com',brand+'.pl',brand+'.de',brand+'.ua',brand+'.fr',brand+'.it',brand+'.es',brand+'.eu']));
    if(!official&&(brands.some(brand=>label.includes(brand))||
            brands.some(brand=>label.some(part=>part.split('-').includes(brand)))||
        (folded!==unicode&&brands.some(brand=>label.some(part=>part.includes(brand))))||
        (host.includes('xn--')&&/[\p{Script=Latin}]/u.test(unicode)&&/[\p{Script=Cyrillic}\p{Script=Greek}]/u.test(unicode))))detected.add('lookalike');
    if(!brands.some(brand=>label.includes(brand)&&hasDomain(host,[brand+'.com',brand+'.pl',brand+'.de',brand+'.ua']))&&
        brands.some(brand=>label.some(part=>new RegExp('^'+brand+'[-_](?:login|secure|pay|verify|support)|(?:login|secure|pay|verify|support)[-_]'+brand+'$').test(part))))detected.add('lookalike');
    return [...detected];
}

function urls(text,settings){
    const stripped=text.replace(/[\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/gu,'');
    const prepared=stripped.replace(/\bhxxps?(?=\s*:)/giu,'https')
        .replace(/(?:\[|\()\s*(?:\.|dot)\s*(?:\]|\))/giu,'.')
        .replace(/\[\s*:\s*\]/gu,':')
        .replace(/(https?:)\s*\/\s*\//giu,'$1//');
    const masked=prepared!==text&&/(?:hxxps?|https?\s*\[\s*:|\[\s*\.|\[\s*dot|\(\s*dot|https?:\s+\/|[\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff])/iu.test(text);
    const matches=prepared.matchAll(/(?:https?:\/\/[^\s<>"'{}]{1,2048}|(?<![@\p{L}\p{N}._-])(?:[\p{L}\p{N}][\p{L}\p{N}-]{0,62}\.)+(?:[\p{L}]{2,24}|xn--[a-z0-9-]{2,50})(?:\/[^\s<>"'{}]{0,500})?)/giu);
    const detected=new Set();
    let count=0;
    for(const match of matches){
        if(++count>20)break;
        let url;
        try{url=new URL((/^https?:/i.test(match[0])?'':'https://')+match[0].replace(/[),.;!?]+$/u,''));}
        catch{continue;}
        for(const code of linkCodes(url,settings,masked))detected.add(code);
    }
    return {codes:[...detected],hasUrl:count>0};
}

function textSignals(value,settings){
    const text=String(value??'').slice(0,16000).normalize('NFKC');
    const links=urls(text,settings);
    const flags=new Set();
    for(const part of text.split(/[\n!?;]+|\.(?=\s|$)/gu)){
        if(negative.test(part))continue;
        if(request.test(part)&&credentials.test(part))flags.add('bankDetails');
        if(request.test(part)&&advance.test(part)&&urgency.test(part))flags.add('advance');
        if(offsite.test(part)&&urls(part,settings).hasUrl)flags.add('offsitePayment');
    }
    return {flags:[...flags],links:links.codes,hasUrl:links.hasUrl};
}

module.exports={domain,linkCodes,urls,textSignals,request,negative};
