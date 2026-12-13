const {createHmac,timingSafeEqual,randomUUID}=require('node:crypto');
const db=require('../config/db');
const transaction=require('../config/transaction');
const slider=require('../models/homeSlider.model');
const ads=require('./siteAds');
const seo=require('./siteVisits');

const context=(req,res)=>({country:res.locals.selectedCountryInfo?.code || '',language:res.locals.contentLocale.language});
const measured=req=>seo.optedIn(req)&&!seo.isBot(req.get('User-Agent'))&&req.get('Purpose')!=='prefetch'&&!req.get('Sec-Purpose')?.includes('prefetch');
const branded=(text,res)=>text.replaceAll('{siteName}',()=>res.locals.siteBranding.name);
const mac=body=>createHmac('sha256',process.env.SESSION_SECRET).update('home-slider:'+body).digest();

function issue(id,{country,language}) {
    const payload=Buffer.from(JSON.stringify([id,country,language,Date.now()+30*60000,randomUUID()])).toString('base64url');
    return payload+'.'+mac(payload).toString('base64url');
}

function decode(value) {
    if(typeof value!=='string'||value.length>250||!/^[-A-Za-z0-9_]+\.[-A-Za-z0-9_]{43}$/.test(value))return null;
    const [payload,signature]=value.split('.');
    const bytes=Buffer.from(signature,'base64url');
    if(bytes.length!==32||!timingSafeEqual(mac(payload),bytes))return null;
    const data=JSON.parse(Buffer.from(payload,'base64url').toString('utf8'));
    return data[3]>Date.now()?data:null;
}

async function home(req,res) {
    return slider.whenInstalled(async()=>{
        const audience=context(req,res);
        const data=await slider.eligible(db,audience.country,audience.language,{cache:true});
        if(!data?.slides.length)return null;
        const tracking=measured(req) && await seo.enabled();
        const query=new URLSearchParams(audience).toString();
        return {...data,slides:data.slides.map(row=>({
            ...row,title:branded(row.title,res),subtitle:branded(row.subtitle,res),button_label:branded(row.button_label,res),
            href:row.href.startsWith('/')?res.locals.localPath(row.href):row.href,
            desktopUrl:row.desktop_image?'/home-slider/image/'+row.desktop_image+'?'+query:'',
            mobileUrl:row.mobile_image?'/home-slider/image/'+row.mobile_image+'?'+query:'',
            token:tracking?issue(row.id,audience):null
        }))};
    },null);
}

async function image(req,res) {
    const id=/^[1-9]\d{0,9}$/.test(req.params.id)?Number(req.params.id):0;
    const {country='',language}=req.query;
    if(!id||!res.locals.publicLanguages.includes(language)||country!==''&&!res.locals.countries.some(row=>row.code===country))return res.sendStatus(404);
    const file=await slider.whenInstalled(async()=>{
        const data=await slider.eligible(db,country,language);
        if(!data?.slides.some(slide=>slide.desktop_image===id||slide.mobile_image===id))return null;
        const [[row]]=await db.execute('SELECT bytes FROM site_public_images WHERE id=?',[id]);
        return row?.bytes;
    },null);
    if(!file)return res.sendStatus(404);
    res.set({'Cache-Control':'private, no-cache','X-Content-Type-Options':'nosniff'}).type('image/webp').send(file);
}

async function measure(req,res) {
    const event=req.body?.event;
    const data=decode(req.body?.token);
    if(!data||!['impression','click'].includes(event)||!measured(req)||!await seo.enabled())return res.sendStatus(204);
    const [id,country,language,,nonce]=data;
    if(!res.locals.publicLanguages.includes(language)||country&&!res.locals.countries.some(row=>row.code===country))return res.sendStatus(204);
    await slider.whenInstalled(()=>transaction(async connection=>{
        const eligible=await slider.eligible(connection,country,language);
        const slide=eligible?.slides.find(row=>row.id===id);
        if(!slide || event==='click'&&!slide.href)return;
        if(!await ads.once(connection,nonce,event))return;
        const impression=Number(event==='impression');
        await connection.execute('INSERT INTO home_slider_daily(slide_id,day,impressions,clicks) VALUES (?,UTC_DATE(),?,?) '+
            'ON DUPLICATE KEY UPDATE impressions=impressions+VALUES(impressions),clicks=clicks+VALUES(clicks)',[id,impression,1-impression]);
        if(slide.campaign_id)await ads.record(connection,slide.campaign_id,country,0,event);
    }),null);
    return res.sendStatus(204);
}
module.exports={home,image,measure,branded};
