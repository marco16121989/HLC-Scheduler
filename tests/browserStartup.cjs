const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const read=file=>fs.readFileSync(path.join(__dirname,'..',file),'utf8');
function preferences(storage) {
  const context=vm.createContext({});
  Object.defineProperty(context,'localStorage',{get:()=>{if(storage instanceof Error)throw storage;return storage;}});
  vm.runInContext(read('client/browserPreferences.js').replace(/^export /gm,'')+';globalThis.preferences=browserPreferences;',context);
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
  let reloads=0;const context=vm.createContext({document:{getElementById:()=>({})},location:{reload:()=>reloads++}});Object.defineProperty(context,'sessionStorage',{configurable:true,get(){throw Error('Denied');}});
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

function workerModule(navigator, extra={}) {
  const context=vm.createContext({navigator,setTimeout,clearTimeout,...extra});
  vm.runInContext(read('client/serviceWorker.js').replace(/^export /gm,'')+';globalThis.workerApi={registerNotificationWorker,supportsPushNotifications,notificationPermission,updateAppBadge};',context);
  return context.workerApi;
}

test('startup: optional notification registration contains denied getters, sync exceptions and rejected promises',async()=>{
  const denied={};Object.defineProperty(denied,'serviceWorker',{get(){throw Object.assign(Error('Denied'),{name:'SecurityError'});}});
  for(const navigator of [undefined,{},denied,{serviceWorker:{register(){throw Error('Denied');}}},{serviceWorker:{register:async()=>{throw Error('Denied');}}}]) {
    const api=workerModule(navigator);
    assert.equal(await api.registerNotificationWorker(),null);
    assert.equal(api.supportsPushNotifications(),false);
  }
  const registration={pushManager:{}};
  const api=workerModule({serviceWorker:{register:async url=>{assert.equal(url,'/service-worker.js');return registration;}}},{PushManager:function(){},Notification:{permission:'default'}});
  assert.equal(await api.registerNotificationWorker(),registration);
  assert.equal(api.supportsPushNotifications(),true);assert.equal(api.notificationPermission(),'default');
});

test('startup: actual application entry renders before touching optional service-worker APIs',async()=>{
  const swc=require('@swc/core'),React=require('react');
  const code=swc.transformSync(read('client/main.js'),{swcrc:false,module:{type:'commonjs'},jsc:{parser:{syntax:'ecmascript',jsx:true},target:'es2022',transform:{react:{runtime:'automatic'}}}}).code;
  const order=[];let startup;
  const navigator={};Object.defineProperty(navigator,'serviceWorker',{get(){order.push('worker');throw Error('Access denied');}});
  const worker=workerModule(navigator);
  const context={navigator,exports:{},document:{body:{classList:{remove(){}},append(){}},getElementById:()=>({}),createElement:()=>({})},addEventListener(){},setTimeout(){},
    require(name){
      if(name==='meteor/meteor')return {Meteor:{startup:fn=>{startup=fn;}}};
      if(name==='react-dom/client')return {createRoot:()=>({render(){order.push('render');}})};
      if(name.endsWith('serviceWorker.js'))return worker;
      if(name==='react/jsx-runtime')return require(name);
      return new Proxy({},{get:()=>()=>null});
    }};
  vm.runInNewContext(code,context);
  assert.doesNotThrow(()=>startup());
  await Promise.resolve();
  assert.equal(order[0],'render');assert.equal(order.filter(item=>item==='render').length,2);
  assert.equal(order.filter(item=>item==='worker').length,1);
});

function startupGuard() {
  const html=read('client/main.html');
  const source=html.match(/<script id="hlc-startup-guard">([\s\S]*?)<\/script>/)[1];
  const listeners={},timeouts=[],intervals=[],navigations=[],fetched=[];
  const nodes=Object.fromEntries(['hlc-startup-fallback','hlc-startup-title','hlc-startup-message','hlc-startup-code','hlc-startup-retry','react-target'].map(id=>[id,{id,textContent:'',childNodes:[{}]}]));
  const location={pathname:'/',search:'',hash:'',protocol:'https:',host:'example.test',replace:href=>navigations.push(href)};
  const window={location,navigator:{userAgent:'Mozilla/5.0 (Linux; Android) Chrome/120.0.0.0'},addEventListener:(name,fn)=>{listeners[name]=fn;},removeEventListener:name=>{delete listeners[name];},
    setTimeout:(fn,delay)=>{timeouts.push({fn,delay});return timeouts.length;},clearTimeout(){},setInterval:fn=>{intervals.push(fn);return intervals.length;},clearInterval(){},
    fetch:(url,options)=>{fetched.push({url,options});return Promise.resolve({ok:true});}};
  const document={getElementById:id=>nodes[id]||null,addEventListener:(name,fn)=>{listeners[name]=fn;},removeEventListener:name=>{delete listeners[name];},createElement:()=>({set href(value){this.url=new URL(value,'https://example.test/');},get href(){return this.url.href;},get protocol(){return this.url.protocol;},get host(){return this.url.host;},get pathname(){return this.url.pathname;}})};
  vm.runInNewContext(source,{window,document});
  return {nodes,window,listeners,timeouts,intervals,navigations,fetched,html};
}

test('startup guard: script-download, parser and browser errors are visible before React, without raw details',()=>{
  for(const [event,expected] of [
    [{target:{tagName:'SCRIPT',src:'https://example.test/main.js'}},'03'],
    [{message:'Unexpected token <: private data',error:{name:'SyntaxError'}},'03'],
    [{message:'Unexpected token ?: private data',error:{name:'SyntaxError'}},'04'],
    [{error:{name:'SecurityError',message:'private data'}},'06'],
    [{error:{name:'ReferenceError',message:'private data'}},'05'],
  ]) {
    const f=startupGuard();f.listeners.error(event);
    assert.match(f.nodes['hlc-startup-code'].textContent,new RegExp('HLC-AVVIO-'+expected));
    assert.match(f.nodes['hlc-startup-code'].textContent,/Chrome 120/);
    assert.ok(!JSON.stringify(f.nodes).includes('private data'));
  }
});

test('startup guard: slow loading shows a diagnostic, optional assets are ignored, and successful rendering stops the guard',()=>{
  const f=startupGuard();f.listeners.error({target:{tagName:'LINK'}});
  assert.equal(f.nodes['hlc-startup-code'].textContent,'');
  f.timeouts.find(timer=>timer.delay===25000).fn();assert.match(f.nodes['hlc-startup-code'].textContent,/HLC-AVVIO-03/);
  delete f.nodes['hlc-startup-fallback'];f.intervals[0]();assert.equal(f.listeners.error,undefined);
  assert.equal(f.listeners.click,undefined);
  assert.match(f.html,/media="print"[\s\S]*onload="this.media='all'"/);
});

test('startup guard: retry refreshes only the failed same-origin public script and never clears local archives',async()=>{
  const f=startupGuard();f.listeners.error({target:{tagName:'SCRIPT',src:'https://example.test/main.js?meteor_js_resource=true'}});
  f.listeners.click({target:f.nodes['hlc-startup-retry'],preventDefault(){}});
  await Promise.resolve();assert.equal(f.fetched.length,1);assert.equal(f.fetched[0].options.cache,'reload');
  assert.equal(f.navigations.length,1);assert.match(f.navigations[0],/hlc_startup_retry=/);
  f.timeouts.find(timer=>timer.delay===5000).fn();assert.equal(f.navigations.length,1);
  const other=startupGuard();other.listeners.error({target:{tagName:'SCRIPT',src:'https://other.test/main.js'}});
  other.listeners.click({target:other.nodes['hlc-startup-retry'],preventDefault(){}});
  assert.equal(other.fetched.length,0);assert.equal(other.navigations.length,1);
});
