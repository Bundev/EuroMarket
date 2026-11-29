module.exports = (type,value) => ('support_'+type+'_'+value).replace(/_([a-z])/g,(_,letter)=>letter.toUpperCase());
