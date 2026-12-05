const multer=require('multer');
const parse=multer({storage:multer.memoryStorage(),limits:{fileSize:5*1024**2,files:1,fields:0,parts:2}}).single('table');

module.exports=(req,res,next)=>{
    parse(req,res,error=>{
        if(!error)return next();
        const tooLarge=error.code==='LIMIT_FILE_SIZE';
        res.status(tooLarge?413:400).json({error:res.locals.tr(tooLarge?'listingImportTooLarge':'listingImportInvalid')});
    });
};
