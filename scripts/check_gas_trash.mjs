import fs from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';

const headers=['TRASH_ID','SECTION','NAME','DELETED_AT','DELETED_BY','DATA_1','DATA_2','DATA_3','DATA_4'];
function makeSheet(existing=false){
  const sheet={headers:existing?['KEEP']:headers.slice(),rows:[],events:[],getLastRow(){return this.rows.length+1},getRange(r,c,nr,nc){return {getValues:()=>{if(r===1)return [this.headers];return this.rows.slice(r-2,r-2+nr).map(x=>x.slice(c-1,c-1+nc));},setNumberFormat:format=>{this.events.push({type:'setNumberFormat',r,c,nr,nc,format});},setValues:v=>{this.events.push({type:'setValues',r,c,nr,nc});if(r===1)this.headers=v[0].slice();else v.forEach((row,i)=>{this.rows[r-2+i]=row.slice();});}}},appendRow(){this.events.push({type:'appendRow'});throw new Error('appendRow must not be called')},deleteRow(r){this.rows.splice(r-2,1)}};return sheet;
}
let sheet=makeSheet(), uuid=0, lockFail=false;
const ss={getSheetByName:name=>name==='CMS_TRASH'?(sheet._exists?sheet:null):null,insertSheet:name=>{sheet._exists=true;return sheet}};
const ctx={Date,JSON,String,Object,Array,Math,SpreadsheetApp:{getActiveSpreadsheet:()=>ss},LockService:{getScriptLock:()=>({tryLock:()=>!lockFail,releaseLock(){}})},Utilities:{getUuid:()=>`trash-${++uuid}`},console};
vm.createContext(ctx);vm.runInContext(fs.readFileSync('scripts/gas-update/Auth.gs','utf8'),ctx);vm.runInContext(fs.readFileSync('scripts/gas-update/Trash.gs','utf8'),ctx);
const admin={user:{role:'admin',name:'管理者'}},editor={user:{role:'editor',name:'E'}};
for(const action of ['cms_trash_add','cms_trash_list','cms_trash_remove'])assert.equal(ctx.cmsTrashAction_({action,section:'article',name:'x',item:{row:{}}},editor).reason,'forbidden');
assert.equal(ctx.cmsDenyForRole_({action:'cms_trash_list'},{user:{role:'editor'}}).reason,'forbidden');
assert.deepEqual(sheet.headers,headers);assert.equal(sheet.rows.length,0);
const first=ctx.cmsTrashAction_({action:'cms_trash_add',section:'article',name:'記事',item:{row:{id:'a1'},children:null}},admin);assert.equal(first.status,'ok');
const firstWrite=sheet.events.slice(-2);assert.equal(firstWrite[0].type,'setNumberFormat');assert.equal(firstWrite[0].format,'@');assert.equal(firstWrite[1].type,'setValues');assert.equal(firstWrite[0].r,firstWrite[1].r);assert.equal(sheet.events.some(x=>x.type==='appendRow'),false);
let listed=ctx.cmsTrashAction_({action:'cms_trash_list'},admin).items;assert.deepEqual(listed[0].item,{row:{id:'a1'},children:null});assert.equal(listed[0].name,'記事');assert.equal(listed[0].section,'article');assert.equal(listed[0].deletedBy,'管理者');
let pad=0;while(JSON.stringify({pad:'x'.repeat(pad),data:'='}).indexOf('=')<45000)pad++;
const boundaryItem={pad:'x'.repeat(pad),data:'='};assert.equal(JSON.stringify(boundaryItem).slice(45000,45001),'=');
const boundary=ctx.cmsTrashAction_({action:'cms_trash_add',section:'article',name:'=HYPERLINK(1)',item:boundaryItem},admin);assert.equal(boundary.status,'ok');assert.equal(sheet.rows.find(row=>row[0]===boundary.id)[6][0],'=');
const boundaryListed=ctx.cmsTrashAction_({action:'cms_trash_list'},admin).items.find(x=>x.id===boundary.id);assert.deepEqual(boundaryListed.item,boundaryItem);assert.equal(boundaryListed.name,'=HYPERLINK(1)');
const body='x'.repeat(100000), large=ctx.cmsTrashAction_({action:'cms_trash_add',section:'article',name:'大',item:{body}},admin);assert.equal(large.status,'ok');assert.equal(ctx.cmsTrashAction_({action:'cms_trash_list'},admin).items.find(x=>x.id===large.id).item.body,body);
const before=sheet.rows.length;assert.equal(ctx.cmsTrashAction_({action:'cms_trash_add',section:'article',name:'巨大',item:{body:'x'.repeat(200000)}},admin).status,'error');assert.equal(sheet.rows.length,before);
sheet.rows[0][3]=new Date(Date.now()-31*24*60*60*1000);listed=ctx.cmsTrashAction_({action:'cms_trash_list'},admin).items;assert.ok(!listed.some(x=>x.id===first.id));
for(let i=0;i<105;i++)ctx.cmsTrashAction_({action:'cms_trash_add',section:'article',name:String(i),item:{i}},admin);assert.equal(ctx.cmsTrashAction_({action:'cms_trash_list'},admin).items.length,100);assert.equal(sheet.rows.length,100);
const target=ctx.cmsTrashAction_({action:'cms_trash_list'},admin).items[10].id;assert.equal(ctx.cmsTrashAction_({action:'cms_trash_remove',id:target},admin).status,'ok');assert.equal(ctx.cmsTrashAction_({action:'cms_trash_remove',id:target},admin).message.includes('見つかりません'),true);assert.equal(sheet.rows.length,99);
assert.equal(ctx.cmsTrashAction_({action:'cms_trash_remove',id:'missing'},admin).status,'error');assert.equal(sheet.headers[0],'TRASH_ID');
sheet.rows.push(['broken','article','壊れ','2026-12-01','','{bad','','','']);assert.doesNotThrow(()=>ctx.cmsTrashAction_({action:'cms_trash_list'},admin));
lockFail=true;assert.match(ctx.cmsTrashAction_({action:'cms_trash_list'},admin).message,/混み合っています/);lockFail=false;
const existing=makeSheet(true);existing._exists=true;sheet=existing;assert.equal(ctx.cmsTrashSheet_(),existing);assert.deepEqual(existing.headers,['KEEP']);
console.log('✅ GAS 共有ごみ箱');
