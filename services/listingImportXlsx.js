const yauzl=require('yauzl');
const yazl=require('yazl');
const { SaxesParser }=require('saxes');
const { TextDecoder }=require('node:util');
const { posix }=require('node:path');

const invalid=()=>Object.assign(new Error('listingImportInvalid'),{status:400});
const options={lazyEntries:true,autoClose:false,strictFileNames:true,validateEntrySizes:true};

async function archive(buffer) {
    return new Promise((resolve,reject)=>yauzl.fromBuffer(buffer,options,(error,zip)=>error?reject(invalid()):resolve(zip)));
}

function index(zip) {
    return new Promise((resolve,reject)=>{
        const entries=new Map();
        let bytes=0;
        zip.once('error',reject);
        zip.once('end',()=>resolve(entries));
        zip.on('entry',entry=>{
            bytes+=entry.uncompressedSize;
            if(entries.size>=300||entries.has(entry.fileName)||bytes>64*1024**2||entry.isEncrypted()||
                /(^|\/)vbaProject\.bin$/i.test(entry.fileName)){
                reject(invalid());
                return;
            }
            entries.set(entry.fileName,entry);
            zip.readEntry();
        });
        zip.readEntry();
    });
}

async function xml(zip,entry,handlers) {
    if(!entry||entry.uncompressedSize>12*1024**2)throw invalid();
    const input=await new Promise((resolve,reject)=>zip.openReadStream(entry,(error,stream)=>error?reject(error):resolve(stream)));
    const parser=new SaxesParser({xmlns:true});
    parser.on('doctype',()=>{throw invalid();});
    parser.on('error',()=>{throw invalid();});
    for(const [event,handler] of Object.entries(handlers))parser.on(event,handler);
    const decoder=new TextDecoder('utf-8',{fatal:true});
    for await(const chunk of input)parser.write(decoder.decode(chunk,{stream:true}));
    parser.write(decoder.decode()).close();
}

const attr=(tag,name)=>Object.values(tag.attributes).find(attribute=>attribute.local===name)?.value;

async function parse(buffer,limit) {
    let zip;
    try {
        zip=await archive(buffer);
        const entries=await index(zip);
        let sheetId, target;
        await xml(zip,entries.get('xl/workbook.xml'),{
            opentag:tag=>{if(tag.local==='sheet'&&!sheetId)sheetId=attr(tag,'id');}
        });
        if(!sheetId)throw invalid();
        await xml(zip,entries.get('xl/_rels/workbook.xml.rels'),{
            opentag:tag=>{
                if(tag.local==='Relationship'&&attr(tag,'Id')===sheetId){
                    if(attr(tag,'TargetMode')==='External')throw invalid();
                    const location=attr(tag,'Target')||'';
                    target=location.startsWith('/')?location.slice(1):posix.join('xl',location);
                }
            }
        });
        if(!/^xl\/worksheets\/[a-zA-Z0-9_.-]+\.xml$/.test(target||''))throw invalid();
        const shared=[];
        if(entries.has('xl/sharedStrings.xml')){
            let value=null, inText=false;
            await xml(zip,entries.get('xl/sharedStrings.xml'),{
                opentag:tag=>{if(tag.local==='si')value='';if(tag.local==='t')inText=true;},
                text:text=>{if(value!==null&&inText)value+=text;},
                closetag:tag=>{
                    if(tag.local==='t')inText=false;
                    if(tag.local==='si'){
                        if(shared.length>=20000||value.length>65535)throw invalid();
                        shared.push(value);value=null;
                    }
                }
            });
        }
        const records=[];
        let row,cell,textTag=false,lastLine=0;
        await xml(zip,entries.get(target),{
            opentag:tag=>{
                if(tag.local==='row'){
                    const line=Number(attr(tag,'r')||lastLine+1);
                    if(!Number.isSafeInteger(line)||line<=lastLine||line>1048576)throw invalid();
                    row={line,cells:[]};lastLine=line;
                }
                if(tag.local==='c'&&row){
                    const ref=/^([A-Z]{1,3})\d+$/.exec(attr(tag,'r')||'');
                    const column=ref?[...ref[1]].reduce((n,c)=>26*n+c.charCodeAt(0)-64,0)-1:row.cells.length;
                    if(column>=100||row.cells[column]!==undefined)throw invalid();
                    cell={column,value:'',type:attr(tag,'t')};
                }
                if(tag.local==='f')throw invalid();
                if(['v','t'].includes(tag.local))textTag=true;
            },
            text:text=>{if(cell&&textTag)cell.value+=text;},
            closetag:tag=>{
                if(['v','t'].includes(tag.local))textTag=false;
                if(tag.local==='c'&&cell){
                    const value=cell.type==='s'?(/^\d+$/.test(cell.value)?shared[Number(cell.value)]:null):cell.value;
                    if(typeof value!=='string'||value.length>65535)throw invalid();
                    row.cells[cell.column]=value.trim();
                    cell=null;
                }
                if(tag.local==='row'&&row){
                    if(row.cells.some(Boolean)){
                        row.cells=Array.from(row.cells,value=>value||'');
                        records.push(row);
                        if(records.length>limit+1)throw invalid();
                    }
                    row=null;
                }
            }
        });
        if(records.length<2)throw invalid();
        const [{cells:headers},...rows]=records;
        return {headers,rows};
    }catch{throw invalid();}
    finally{zip?.close();}
}

const escapeXml=value=>String(value??'').replace(/[&<>]/g,character=>({'&':'&amp;','<':'&lt;','>':'&gt;'})[character]);

function write(rows,{highlightColumn=-1,sheetName='Listings'}={}) {
    const zip=new yazl.ZipFile();
    const rel='http://schemas.openxmlformats.org/officeDocument/2006/relationships';
    const packageRel='http://schemas.openxmlformats.org/package/2006/relationships';
    const main='http://schemas.openxmlformats.org/spreadsheetml/2006/main';
    const mime='application/vnd.openxmlformats-officedocument.spreadsheetml';
    const records={
        '[Content_Types].xml':`<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${mime}.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="${mime}.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="${mime}.styles+xml"/></Types>`,
        '_rels/.rels':`<Relationships xmlns="${packageRel}"><Relationship Id="rId1" Type="${rel}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
        'xl/_rels/workbook.xml.rels':`<Relationships xmlns="${packageRel}"><Relationship Id="rId1" Type="${rel}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${rel}/styles" Target="styles.xml"/></Relationships>`,
        'xl/styles.xml':`<styleSheet xmlns="${main}"><fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFFFEDB2"/><bgColor indexed="64"/></patternFill></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="0" fillId="2" borderId="0" xfId="0" applyFill="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`,
        'xl/workbook.xml':`<workbook xmlns="${main}" xmlns:r="${rel}"><sheets><sheet name="${escapeXml(sheetName)}" sheetId="1" r:id="rId1"/></sheets></workbook>`,
        'xl/worksheets/sheet1.xml':`<worksheet xmlns="${main}"><sheetData>${rows.map((row,i)=>`<row r="${i+1}">${row.map((value,column)=>`<c t="inlineStr"${column===highlightColumn?' s="1"':''}><is><t xml:space="preserve">${escapeXml(value)}</t></is></c>`).join('')}</row>`).join('')}</sheetData></worksheet>`
    };
    for(const [name,value] of Object.entries(records))zip.addBuffer(Buffer.from(value),name);
    zip.end();
    return zip.outputStream;
}

module.exports={parse,write};
