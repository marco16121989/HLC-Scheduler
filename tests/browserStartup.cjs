const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const read=file=>fs.readFileSync(path.join(__dirname,'..',file),'utf8');
function preferences(storage) {
  const context=vm.createContext({});
  Object.defineProperty(context,'localStorage',{get:()=>{if(storage instanceof Error)throw storage;return storage;}});
  vm.runInContext(read('client/browserPreferences.js').replace('export const','const')+';globalThis.preferences=browserPreferences;',context);
  return {context,preferences:context.preferences};
}
test('startup: actual login preference initialization survives denied localStorage',()=>{
  const {context}=preferences(Object.assign(new Error('Access denied'),{name:'SecurityError'}));
  context.useState=initial=>[typeof initial==='function'?initial():initial,()=>{}];context.useRef=()=>({current:null});context.matchMedia=()=>({matches:false});
  const app=read('client/templates/App.js'),start=app.indexOf('export const App = () => {'),end=app.indexOf('  useEffect(() => {',start);
  vm.runInContext(app.slice(start,end).replace('export const App','const App')+'return {theme,fontSize,highContrast,boldText};};globalThis.result=App();',context);
  assert.equal(context.result.theme,'light');assert.equal(context.result.fontSize,'normal');assert.equal(context.result.highContrast,false);assert.equal(context.result.boldText,false);
});
test('startup: denied preference methods do not crash, available preferences still persist',()=>{
  const blocked=preferences({getItem(){throw Error('Denied');},setItem(){throw Error('Quota');},removeItem(){throw Error('Denied');}}).preferences;
  assert.equal(blocked.getItem('hlc-theme'),null);assert.doesNotThrow(()=>blocked.setItem('hlc-theme','dark'));assert.doesNotThrow(()=>blocked.removeItem('hlc-theme'));
  const data=new Map(),storage=preferences({getItem:k=>data.get(k),setItem:(k,v)=>data.set(k,v),removeItem:k=>data.delete(k)}).preferences;
  storage.setItem('hlc-theme','dark');assert.equal(storage.getItem('hlc-theme'),'dark');storage.removeItem('hlc-theme');assert.equal(storage.getItem('hlc-theme'),null);
});
test('startup: HTML module recovery tolerates denied sessionStorage and never loops reloads',()=>{
  const main=read('client/main.js'),start=main.indexOf('const htmlModuleRecoveryKey'),end=main.indexOf('globalThis.addEventListener',start);
  let reloads=0;const context=vm.createContext({location:{reload:()=>reloads++}});Object.defineProperty(context,'sessionStorage',{configurable:true,get(){throw Error('Denied');}});
  vm.runInContext(main.slice(start,end)+';globalThis.recover=recoverFromHtmlModuleError;',context);
  assert.doesNotThrow(()=>context.recover({message:"Unexpected token '<'"}));assert.equal(reloads,0);
  const data=new Map();Object.defineProperty(context,'sessionStorage',{value:{getItem:k=>data.get(k),setItem:(k,v)=>data.set(k,v)}});
  context.recover({message:"Unexpected token '<'"});context.recover({message:"Unexpected token '<'"});assert.equal(reloads,1);
});
test('startup: boundary shows only fixed error codes, optional install failure preserves the application',()=>{
  const swc=require('@swc/core');const exports={};
  const code=swc.transformSync(read('client/templates/AppErrorBoundary.js'),{swcrc:false,module:{type:'commonjs'},jsc:{parser:{syntax:'ecmascript',jsx:true},target:'es2022',transform:{react:{runtime:'automatic'}}}}).code;
  let reloads=0;vm.runInNewContext(code,{exports,require:name=>name.endsWith('.css')?{}:require(name),location:{reload:()=>reloads++}});
  const Boundary=exports.AppErrorBoundary,instance=new Boundary({children:'Login'});assert.equal(instance.render(),'Login');
  instance.state=Boundary.getDerivedStateFromError({name:'SecurityError',message:'Do not expose clinical data'});
  const tree=instance.render();assert.equal(instance.state.code,'HLC-AVVIO-01');assert.ok(!JSON.stringify(tree).includes('clinical data'));
  const all=node=>!node || typeof node!=='object'?[]:[node,...[].concat(node.props?.children||[]).flat(Infinity).flatMap(all)];
  all(tree).find(node=>node.type==='button').props.onClick();assert.equal(reloads,1);
  instance.props={optional:true};assert.equal(instance.render(),null);
});
