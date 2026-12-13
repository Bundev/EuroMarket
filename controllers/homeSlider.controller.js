const db=require('../config/db');
const model=require('../models/homeSlider.model');
const input=require('../services/siteCommercialInput');
const i18n=require('../services/i18n');
const {trail}=require('../services/breadcrumbs');
const {encode}=require('../services/listingImages');
const multer=require('multer');

const base='/admin/system/home-slider';
const upload=multer({storage:multer.memoryStorage(),limits:{files:2,fileSize:3*1024*1024,fields:42,fieldSize:1500,parts:45}})
    .fields([{name:'desktop_image',maxCount:1},{name:'mobile_image',maxCount:1}]);
let uploading=0;
const settingsDefault={enabled:1,autoplay:1,interval_ms:6000,arrows:1,indicators:1};
const slideDefault={name:'',title:'',subtitle:'',alt_text:'',background:'#eaf2ff',foreground:'#142d52',
    button_label:'',button_url:'',countries:[],languages:[],starts_local:'',ends_local:'',position:10,active:false,campaign_id:null};

function color(value) {
    if(typeof value!=='string'||!/^#[0-9a-fA-F]{6}$/.test(value))input.fail(400,'homeSlideColorError');
    return value.toLowerCase();
}

function link(value) {
    const url=input.text(value,500);
    if(!url)return '';
    if(!url.startsWith('/'))return input.url(url,true);
    if(url.startsWith('//')||/[\\\s]/.test(url))input.fail();
    try{
        const decoded=decodeURIComponent(url.split(/[?#]/)[0]);
        if(decoded.startsWith('//')||/[\\\p{Cc}]/u.test(decoded))input.fail();
        const parsed=new URL(url,'https://local.invalid');
        if(parsed.origin!=='https://local.invalid'||parsed.pathname.startsWith('//'))input.fail();
        return parsed.pathname+parsed.search+parsed.hash;
    }catch{input.fail();}
}

function subset(raw,validate,limit) {
    if(raw===undefined||raw==='')return [];
    const values=Array.isArray(raw)?raw:[raw];
    if(values.length>limit||!values.every(validate))input.fail();
    return [...new Set(values)];
}

function readSlide(body) {
    const starts=body.starts_at?input.utc(body.starts_at,true):null;
    const ends=body.ends_at?input.utc(body.ends_at,true):null;
    if(starts && ends && starts>=ends)input.fail(400,'homeSlideDates');
    const button=input.text(body.button_label,55);
    const destination=link(body.button_url);
    const campaign=input.id(body.campaign_id,true);
    if((!campaign && Boolean(button)!==Boolean(destination)) || campaign&&destination)input.fail(400,'homeSlideLinkError');
    const position=body.position==='0'?0:input.id(body.position);
    if(position>9999)input.fail();
    const utcText=value=>value?.toISOString().slice(0,19).replace('T',' ') || null;
    return {name:input.text(body.name,100,1),title:input.text(body.title,100,1),subtitle:input.text(body.subtitle,200),
        alt_text:input.text(body.alt_text,160),background:color(body.background),foreground:color(body.foreground),
        button_label:button,button_url:destination,countries:subset(body.countries,code=>/^[A-Z]{2}$/.test(code)&&typeof code==='string',200),
        languages:subset(body.languages,i18n.valid,8),starts_at:utcText(starts),ends_at:utcText(ends),position,active:body.active==='1',campaign_id:campaign};
}

async function page(req,res){
    const config=await model.whenInstalled(()=>model.settings(),null);
    const crumbs=trail({name:res.locals.tr('administration'),path:'/admin',literal:true},
        {name:res.locals.tr('homeSliderTitle'),path:base,literal:true});
    if(!config)return res.render('admin/home-slider',{config,pageBreadcrumbs:crumbs});
    const dayTo=new Date().toISOString().slice(0,10);
    const dayFrom=new Date(Date.now()-29*86400000).toISOString().slice(0,10);
    const [{slides,totals,daily},[countries],[campaigns]]=await Promise.all([
        model.snapshot(dayFrom,dayTo),
        db.query('SELECT code,name,is_active FROM countries ORDER BY name'),
        db.query("SELECT a.id,a.title,a.destination,a.image_id,a.status,r.company,i.alt_text FROM site_ad_campaigns a "+
            "JOIN site_commercial_requests r ON r.id=a.request_id JOIN site_public_images i ON i.id=a.image_id WHERE a.placement='home' ORDER BY a.id DESC")
    ]);
    const id=input.id(req.query.edit,true), preview=input.id(req.query.preview,true);
    const editing=id?slides.find(row=>row.id===id):null;
    const displayed=preview?slides.find(row=>row.id===preview):null;
    if(id&&!editing || preview&&!displayed)input.fail(404);
    const campaign=campaigns.find(row=>row.id===displayed?.campaign_id);
    const imageUrl=id=>id?'/admin/site-info/image/'+id:'';
    const {branded}=require('../services/homeSlider');
    const example=displayed?{...displayed,title:branded(displayed.title,res),subtitle:branded(displayed.subtitle,res),
        button_label:branded(displayed.button_label,res),desktopUrl:imageUrl(displayed.desktop_image||campaign?.image_id),
        mobileUrl:imageUrl(displayed.mobile_image),advertiser:campaign?.company,
        alt_text:displayed.alt_text||campaign?.alt_text||'',href:campaign?.destination||displayed.button_url,token:null}:null;
    return res.render('admin/home-slider',{config:{...settingsDefault,...config},slides,totals,daily,countries,campaigns,languageOptions:i18n.languages,
        edit:editing||{...slideDefault,position:Math.min(9999,(slides.at(-1)?.position||0)+10)},example,
        showEditor:!slides.length||Boolean(editing)||req.query.new==='1',dayFrom,dayTo,saved:req.query.saved==='1',pageBreadcrumbs:crumbs});
}

async function save(req,res){
    if(uploading>=4)input.fail(503,'tryLater');
    uploading++;
    try {
        await new Promise((resolve,reject)=>upload(req,res,error=>error?reject(error):resolve()));
        const id=input.id(req.body.id,true);
        const revision=input.id(req.body.revision,true);
        const slide=readSlide(req.body);
        const images={clear:[]};
        for(const [field,width,height] of [['desktop_image',1440,900],['mobile_image',800,750]]){
            const file=req.files?.[field]?.[0];
            if(req.body['clear_'+field]==='1')images.clear.push(field);
            if(!file)continue;
            if(!['image/png','image/webp','image/jpeg'].includes(file.mimetype))input.fail(400,'homeSlideImageError');
            try{images[field]=await encode(file.buffer,{width,height});}
            catch{input.fail(400,'homeSlideImageError');}
        }
        const saved=await model.save(res.locals.admin,id,revision,slide,images);
        model.invalidateAudience();
        return res.status(201).json({redirect:base+'?saved=1&edit='+saved});
    } catch(error) {
        if(error instanceof multer.MulterError)input.fail(400,'homeSlideImageError');
        throw error;
    } finally {uploading--;}
}

async function action(req,res){
    const mode=input.choice(req.body.mode,['remove','toggle','copy']);
    const id=input.id(req.body.id);
    if(mode==='remove' && req.body.confirmation!=='1')input.fail();
    const name=mode==='copy'?input.text(req.body.name,100,1):null;
    const result=await model.action(res.locals.admin,id,input.id(req.body.revision),mode,name);
    model.invalidateAudience();
    return res.redirect(303,base+'?saved=1'+(mode==='copy'?'&edit='+result:''));
}

function order(value){
    if(typeof value!=='string'||value.length>400)input.fail();
    return value?value.split(',').map(part=>input.id(part)):[];
}
async function reorder(req,res){
    await model.reorder(res.locals.admin,order(req.body.order),order(req.body.previous));
    model.invalidateAudience();
    return res.redirect(303,base+'?saved=1');
}

async function configure(req,res){
    const interval=input.id(req.body.interval);
    if(interval<3||interval>30)input.fail(400,'homeSlideIntervalRange');
    await model.configure(res.locals.admin,{enabled:req.body.enabled==='1',autoplay:req.body.autoplay==='1',
        interval_ms:interval*1000,arrows:req.body.arrows==='1',indicators:req.body.indicators==='1'});
    model.invalidateAudience();
    return res.redirect(303,base+'?saved=1');
}

async function saveResponse(req,res,next){
    try{await save(req,res);}
    catch(error){
        if(!error.key)return next(error);
        return res.status(error.status||400).json({error:res.locals.tr(error.key)});
    }
}
module.exports={page,saveResponse,action,reorder,configure};
