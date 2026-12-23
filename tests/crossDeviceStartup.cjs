const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const root=path.join(__dirname,'..'),read=file=>fs.readFileSync(path.join(root,file),'utf8');
const base={TextEncoder,TextDecoder,structuredClone,setTimeout,clearTimeout};
function moduleFunctions(file,exports,extra={}) {
  const context=vm.createContext({...base,...extra});
  vm.runInContext(read(file).replace(/^export /gm,'')+`;globalThis.result={${exports}};`,context);
  return {context,api:context.result};
}

test('workspace: first login has no eager dependency on clinical modules, reports or backup codecs',()=>{
  const swc=require('@swc/core'),visited=new Set();
  function walk(file) {
    if(visited.has(file))return;visited.add(file);
    const ast=swc.parseSync(read(file),{syntax:'ecmascript',jsx:true});
    for(const node of ast.body)if(node.type==='ImportDeclaration') {
      const name=node.source.value;
      if(!name.startsWith('.') && !name.startsWith('/imports'))continue;
      let next=name.startsWith('/imports')?name.slice(1):path.relative(root,path.resolve(root,path.dirname(file),name));
      next=next.replaceAll('\\','/');if(!path.extname(next))next+='.js';
      if(next.endsWith('.js'))walk(next);
    }
  }
  walk('client/main.js');
  for(const name of ['client/patient-backup/vault.js','imports/patient-backup/crypto.js','client/templates/Patients.js','client/templates/Home.js'])assert.equal(visited.has(name),false,name);
  assert.ok(visited.has('client/templates/Login.js'));
});

test('workspace: unavailable browser capabilities fail before importing clinical code, with an explicit compatibility error',async()=>{
  for(const feature of ['TextEncoder','TextDecoder','structuredClone']) {
    const {api}=moduleFunctions('client/workspaceLoader.js','loadWorkspace',{[feature]:undefined});let imports=0;
    await assert.rejects(api.loadWorkspace(async()=>{imports++;}),error=>error.name==='BrowserCompatibilityError');assert.equal(imports,0);
  }
});

test('workspace: interrupted download retries once; runtime errors do not re-execute the workspace',async()=>{
  const {api}=moduleFunctions('client/workspaceLoader.js','loadWorkspace');let attempts=0;
  const module={default:()=>null};
  assert.equal(await api.loadWorkspace(async()=>{if(++attempts===1)throw Object.assign(Error('Loading chunk 1 failed'),{name:'ChunkLoadError'});return module;}),module);
  assert.equal(attempts,2);attempts=0;
  await assert.rejects(api.loadWorkspace(async()=>{attempts++;throw new Error('module initialization failure');}));assert.equal(attempts,1);
});

test('workspace: permanent network failure and an import that never finishes leave a finite error state',async()=>{
  const {api}=moduleFunctions('client/workspaceLoader.js','loadWorkspace');let attempts=0;
  await assert.rejects(api.loadWorkspace(async()=>{attempts++;throw Object.assign(Error('Loading chunk failed'),{name:'ChunkLoadError'});}),error=>error.name==='ChunkLoadError');assert.equal(attempts,2);
  await assert.rejects(api.loadWorkspace(()=>new Promise(()=>{}),5),error=>error.name==='WorkspaceLoadError');
});

test('browser session: denied storage does not create an alternate credential store or grant assistance privileges',()=>{
  const error=()=>{throw Object.assign(Error('Denied'),{name:'SecurityError'});};
  const storage={getItem:error,setItem:error,removeItem:error};
  const {api}=moduleFunctions('client/browserSession.js','browserSession',{sessionStorage:storage});
  assert.equal(api.browserSession.getItem('hlc-impersonation'),null);assert.equal(api.browserSession.setItem('hlc-impersonation','test-ticket'),false);
  assert.equal(api.browserSession.getItem('hlc-impersonation'),null);assert.equal(api.browserSession.available(),false);
  assert.doesNotThrow(()=>api.browserSession.removeItem('hlc-impersonation'));
});

test('browser: badge errors and a registration that never resolves cannot keep startup or logout pending',async()=>{
  const {api}=moduleFunctions('client/serviceWorker.js','registerNotificationWorker,updateAppBadge',{
    navigator:{serviceWorker:{register:()=>new Promise(()=>{})},setAppBadge(){throw Error('Denied');},clearAppBadge:async()=>{throw Error('Denied');}},
  });
  assert.equal(await api.registerNotificationWorker(5),null);
  await assert.doesNotReject(api.updateAppBadge(1));await assert.doesNotReject(api.updateAppBadge(0));
});

test('browser: rejected media queries use default display preferences',()=>{
  const {api}=moduleFunctions('client/browserPreferences.js','matchesMedia',{matchMedia(){throw Error('Denied');}});
  assert.equal(api.matchesMedia('(prefers-color-scheme: dark)'),false);
});

test('workspace lifecycle: unmounting clears the in-memory patient session through the existing vault reset',()=>{
  const source=read('client/patient-backup/PatientBackups.js');
  const effect=source.slice(source.indexOf('  useEffect(()=>{'),source.indexOf('  useEffect(()=>{',source.indexOf('  useEffect(()=>{')+1));
  let reset,cleanup,initialized=false;
  const names=['setAcknowledged','setPanel','setCode','setNewCode','setCodeSaved','setError','setPassword','setConfirmation'];
  const env={account:{_id:'fixture'},identity:'fixture',vault:{begin:value=>{if(value===null)reset=true;else initialized=true;}},useEffect:fn=>{cleanup=fn();},...Object.fromEntries(names.map(name=>[name,()=>{}]))};
  new Function(...Object.keys(env),effect)(...Object.values(env));assert.equal(initialized,true);cleanup();assert.equal(reset,true);
});

test('startup recovery: an HTML parser error during an active workspace never reloads away unsaved edits',()=>{
  const source=read('client/main.js'),start=source.indexOf('const htmlModuleRecoveryKey'),end=source.indexOf('globalThis.addEventListener',start);let reloads=0;
  const context=vm.createContext({document:{getElementById:()=>null},sessionStorage:{getItem:()=>null,setItem(){}},location:{reload:()=>reloads++}});
  vm.runInContext(source.slice(start,end)+';globalThis.recover=recoverFromHtmlModuleError;',context);context.recover({message:"Unexpected token '<'"});assert.equal(reloads,0);
});

test('login: disconnected server is explicit, prevents queued submissions and preserves entered credentials until reconnection',()=>{
  const swc=require('@swc/core'),React=require('react');let connected=false,cursor=0,calls=0;
  const state=[],exports={};
  const code=swc.transformSync(read('client/templates/Login.js'),{swcrc:false,module:{type:'commonjs'},jsc:{parser:{syntax:'ecmascript',jsx:true},target:'es2022',transform:{react:{runtime:'automatic'}}}}).code;
  new Function('require','exports',code)(name=>{
    if(name==='react')return {...React,useState:initial=>{const i=cursor++;if(!(i in state))state[i]=initial;return [state[i],value=>{state[i]=value;}];}};
    if(name==='meteor/react-meteor-data')return {useTracker:fn=>fn()};
    if(name==='meteor/meteor')return {Meteor:{status:()=>({connected}),loginWithPassword:(username,password,callback)=>{assert.equal(username,'fixture');assert.equal(password,'fixture-password');calls++;callback();}}};
    if(name.endsWith('SoftwareAccess.js'))return {useSoftwareAccess:()=>({ready:true,blocked:false})};
    if(name.endsWith('PasswordInput.js'))return {PasswordInput:()=>null};
    return require(name);
  },exports);
  const all=node=>!node||typeof node!=='object'?[]:[node,...[].concat(node.props?.children||[]).flat(Infinity).flatMap(all)];
  const render=()=>{cursor=0;return all(exports.Login({theme:'light',onToggleTheme(){}}));};
  render().find(node=>node.props?.placeholder==='Inserisci il nome utente').props.onChange({target:{value:'Fixture'}});
  render().find(node=>node.props?.placeholder==='Inserisci la password').props.onChange({target:{value:'fixture-password'}});
  assert.equal(render().find(node=>node.props?.type==='submit').props.disabled,true);
  render().find(node=>node.type==='form').props.onSubmit({preventDefault(){}});assert.equal(calls,0);
  assert.equal(render().find(node=>node.props?.placeholder==='Inserisci la password').props.value,'fixture-password');
  connected=true;assert.equal(render().find(node=>node.props?.type==='submit').props.disabled,false);
  render().find(node=>node.type==='form').props.onSubmit({preventDefault(){}});assert.equal(calls,1);
});
