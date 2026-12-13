const db=require('../config/db');
const transaction=require('../config/transaction');
const {audit,json,whenInstalled}=require('./siteCommercial.model');
const ads=require('../services/siteAds');
const {fail}=require('../services/siteCommercialInput');

const maxSlides=30;
const publicSettings=require('../services/publicCache').createCache('homepage slider settings',{limit:1,ttl:15000});
const publicSlides=require('../services/publicCache').createCache('active homepage slides',{limit:48,ttl:1000});
function invalidateAudience(){ publicSettings.invalidate(); publicSlides.invalidate(); }
const ids=row=>({...row,countries:json(row.countries),languages:json(row.languages)});
const columns=['name','title','subtitle','desktop_image','mobile_image','alt_text','background','foreground','button_label','button_url',
    'countries','languages','starts_at','ends_at','position','active','campaign_id'];

async function settings(connection=db,lock=false) {
    const [[row]]=await connection.query('SELECT * FROM home_slider_settings WHERE id=1'+(lock?' FOR UPDATE':''));
    return row || null;
}

async function publicRows(connection,country,language) {
    const [rows]=await connection.execute("SELECT id,title,subtitle,desktop_image,mobile_image,alt_text,background,foreground,button_label,button_url,campaign_id FROM home_slider_slides WHERE active=1 "+
        "AND (starts_at IS NULL OR starts_at<=UTC_TIMESTAMP()) AND (ends_at IS NULL OR ends_at>UTC_TIMESTAMP()) "+
        "AND (JSON_LENGTH(countries)=0 OR JSON_CONTAINS(countries,JSON_QUOTE(?))) "+
        "AND (JSON_LENGTH(languages)=0 OR JSON_CONTAINS(languages,JSON_QUOTE(?))) ORDER BY position,id",
    [country || '',language]);
    return rows;
}

async function eligible(connection,country,language,{cache=false}={}) {
    const config=cache ? await publicSettings.get('settings',()=>settings(connection)) : await settings(connection);
    if(!config?.enabled)return null;
    const rows=cache ? await publicSlides.get(JSON.stringify([country,language]),()=>publicRows(connection,country,language))
        : await publicRows(connection,country,language);
    const campaigns=rows.filter(row=>row.campaign_id);
    const available=campaigns.length?await ads.homeCampaigns(connection,campaigns.map(row=>row.campaign_id),country,language):[];
    const byId=new Map(available.map(row=>[row.id,row]));
    return {config,slides:rows.flatMap(row=>{
        if(!row.campaign_id)return [{...row,href:row.button_url}];
        const ad=byId.get(row.campaign_id);
        if(!ad)return [];
        byId.delete(ad.id);
        return [{...row,href:ad.destination,advertiser:ad.company,
            desktop_image:row.desktop_image||ad.image_id,alt_text:row.alt_text||ad.alt_text}];
    })};
}

async function snapshot(dayFrom,dayTo) {
    const [slides,count,daily]=await Promise.all([
        db.query("SELECT s.*,DATE_FORMAT(starts_at,'%Y-%m-%dT%H:%i') AS starts_local, DATE_FORMAT(ends_at,'%Y-%m-%dT%H:%i') AS ends_local "+
            "FROM home_slider_slides s ORDER BY position,id"),
        db.execute('SELECT slide_id,SUM(impressions) AS impressions,SUM(clicks) AS clicks FROM home_slider_daily WHERE day BETWEEN ? AND ? GROUP BY slide_id',[dayFrom,dayTo]),
        db.execute("SELECT slide_id,DATE_FORMAT(day,'%Y-%m-%d') AS day,impressions,clicks FROM home_slider_daily WHERE day BETWEEN ? AND ? ORDER BY day DESC",[dayFrom,dayTo])
    ]);
    return {slides:slides[0].map(ids),totals:new Map(count[0].map(row=>[row.slide_id,row])),daily:daily[0]};
}

async function validateTarget(connection,data) {
    if(data.campaign_id){
        const [[row]]=await connection.execute("SELECT id FROM site_ad_campaigns WHERE id=? AND placement='home'",[data.campaign_id]);
        if(!row)fail(400,'homeSlideCampaignInvalid');
    }
    if(data.countries.length){
        const [rows]=await connection.query('SELECT code FROM countries WHERE code IN (?)',[data.countries]);
        if(rows.length!==data.countries.length)fail();
    }
}

async function save(admin,id,revision,data,images) {
    return transaction(async connection=>{
        if(!await settings(connection,true))fail(409);
        const [[old]]=id?await connection.execute('SELECT * FROM home_slider_slides WHERE id=? FOR UPDATE',[id]):[[]];
        if(id && !old)fail(404);
        if(old && old.revision!==revision)fail(409,'dataChangedReviewAgain');
        if(!old){
            const [[{total}]]=await connection.query('SELECT COUNT(*) AS total FROM home_slider_slides');
            if(Number(total)>=maxSlides)fail(409,'homeSliderLimit');
        }
        await validateTarget(connection,data);
        for(const slot of ['desktop_image','mobile_image']){
            if(images[slot]){
                const [file]=await connection.execute('INSERT INTO site_public_images(bytes,alt_text) VALUES (?,?)',[images[slot],data.alt_text]);
                data[slot]=file.insertId;
            } else data[slot]=images.clear.includes(slot)?null:old?.[slot]||null;
        }
        const params=columns.map(col=>['countries','languages'].includes(col)?JSON.stringify(data[col]):data[col]);
        if(old){
            await connection.execute('UPDATE home_slider_slides SET '+columns.map(col=>col+'=?').join(',')+',revision=revision+1 WHERE id=?',[...params,id]);
        }else{
            const [row]=await connection.execute('INSERT INTO home_slider_slides('+columns.join(',')+') VALUES ('+columns.map(()=>'?').join(',')+')',params);
            id=row.insertId;
        }
        await audit(connection,admin,old?'home_slide_edit':'home_slide_create',id,null,{name:data.name,active:data.active,campaign:data.campaign_id});
        return id;
    });
}

async function action(admin,id,revision,mode,name) {
    return transaction(async connection=>{
        if(!await settings(connection,true))fail(409);
        const [[old]]=await connection.execute('SELECT * FROM home_slider_slides WHERE id=? FOR UPDATE',[id]);
        if(!old)fail(404);
        if(old.revision!==revision)fail(409,'dataChangedReviewAgain');
        if(mode==='remove')await connection.execute('DELETE FROM home_slider_slides WHERE id=?',[id]);
        if(mode==='toggle')await connection.execute('UPDATE home_slider_slides SET active=NOT active,revision=revision+1 WHERE id=?',[id]);
        if(mode==='copy'){
            const [[{total}]]=await connection.query('SELECT COUNT(*) AS total FROM home_slider_slides');
            if(Number(total)>=maxSlides)fail(409,'homeSliderLimit');
            const [copy]=await connection.execute('INSERT INTO home_slider_slides('+columns.join(',')+') SELECT '+
                columns.map(col=>col==='name'?'?':col==='active'?'0':col).join(',')+' FROM home_slider_slides WHERE id=?',[name,id]);
            await audit(connection,admin,'home_slide_copy',copy.insertId,null,{source:id});
            return copy.insertId;
        }
        await audit(connection,admin,'home_slide_'+mode,id,{active:Boolean(old.active)},null);
        return id;
    });
}

async function reorder(admin,order,previous) {
    return transaction(async connection=>{
        if(!await settings(connection,true))fail(409);
        const [rows]=await connection.query('SELECT id,position FROM home_slider_slides ORDER BY position,id FOR UPDATE');
        const current=rows.map(row=>row.id);
        if(JSON.stringify(current)!==JSON.stringify(previous)||order.length!==current.length||
            new Set(order).size!==current.length||!order.every(id=>current.includes(id)))fail(409,'dataChangedReviewAgain');
        for(const [index,id] of order.entries()){
            const position=(index+1)*10;
            if(rows.find(row=>row.id===id).position!==position)await connection.execute(
                'UPDATE home_slider_slides SET position=?,revision=revision+1 WHERE id=?',[position,id]);
        }
        await audit(connection,admin,'home_slide_order',1,current,order);
    });
}

async function configure(admin,config) {
    return transaction(async connection=>{
        const old=await settings(connection,true);
        if(!old)fail(409);
        await connection.execute('UPDATE home_slider_settings SET enabled=?,autoplay=?,interval_ms=?,arrows=?,indicators=? WHERE id=1',
            [config.enabled,config.autoplay,config.interval_ms,config.arrows,config.indicators]);
        await audit(connection,admin,'home_slider_settings',1,old,config);
    });
}

module.exports={settings,eligible,snapshot,save,action,reorder,configure,whenInstalled,maxSlides,invalidateAudience};
