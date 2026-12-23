// Il controllo è applicato sul server anche alle sessioni già autenticate.
export function createSoftwareAccess({Meteor,Accounts,SoftwareAccessCollection,assertUserReady=async()=>{}}) {
  const defaultMessage='Il gestionale è temporaneamente sospeso per un aggiornamento. Riprova tra poco.';
  const read=()=>SoftwareAccessCollection.findOneAsync('global');
  const denied=state=>new Meteor.Error('software-blocked',state?.message || defaultMessage);
  async function assertAllowed(userId) {
    const state=await read();
    if(!state?.blocked)return;
    const user=userId && await Meteor.users.findOneAsync(userId,{fields:{profile:1}});
    if(user?.profile?.role!=='Admin' || user.profile.disabled)throw denied(state);
  }
  function guardMethods(methods) {
    return Object.fromEntries(Object.entries(methods).map(([name,method])=>[name,async function(...args) {
      await assertAllowed(this.userId);
      return method.apply(this,args);
    }]));
  }
  function guardPublication(publish) {
    return async function(...args) {
      await assertAllowed(this.userId);
      const user=this.userId && await Meteor.users.findOneAsync(this.userId,{fields:{profile:1}});
      if(!user || user.profile?.role==='Admin')return publish.apply(this,args);
      let observer,stopped=false;
      this.onStop(()=>{stopped=true;void observer?.stop();});
      const stopIfBlocked=fields=>{if(fields.blocked===true)this.stop();};
      observer=await SoftwareAccessCollection.find({_id:'global'}).observeChangesAsync({
        added:(_id,fields)=>stopIfBlocked(fields),changed:(_id,fields)=>stopIfBlocked(fields),
      });
      if(stopped){await observer.stop();return;}
      return publish.apply(this,args);
    };
  }
  function register() {
    // I ruoli sono nel profilo: non consentire il normale aggiornamento diretto
    // di Accounts, che permetterebbe di cambiare ruolo e aggirare il blocco.
    // Le modifiche autorizzate passano dai metodi server già esistenti.
    Meteor.users.deny({insert:()=>true,update:()=>true,remove:()=>true});
    SoftwareAccessCollection.deny({insert:()=>true,update:()=>true,remove:()=>true});
    Meteor.publish('hlc-software-access',function() {
      return SoftwareAccessCollection.find({_id:'global'},{fields:{blocked:1,message:1,revision:1,updatedAt:1}});
    });
    Accounts.validateLoginAttempt(async attempt=>{
      if(!attempt.allowed)return false;
      if(attempt.user?.profile?.disabled)return false;
      if(attempt.user?.profile?.role==='Admin')return true;
      const state=await read();
      if(state?.blocked)throw denied(state);
      return true;
    });
    Meteor.methods({
      async 'hlc.setSoftwareAccess'(input) {
        await assertUserReady(this.userId);
        const admin=this.userId && await Meteor.users.findOneAsync(this.userId,{fields:{profile:1}});
        if(admin?.profile?.role!=='Admin' || admin.profile.disabled)throw new Meteor.Error('not-authorized','Operazione riservata agli amministratori.');
        if(!input || typeof input.blocked!=='boolean' || typeof input.message!=='string' || input.message.length>500 ||
          !Number.isSafeInteger(input.expectedRevision) || input.expectedRevision<0)throw new Meteor.Error('invalid-access-settings','Impostazioni di accesso non valide.');
        const update={$set:{blocked:input.blocked,message:input.message.trim() || defaultMessage,updatedAt:new Date(),updatedBy:this.userId},$inc:{revision:1}};
        const selector={_id:'global',revision:input.expectedRevision};
        try {
          if(input.expectedRevision===0) {
            // Nessuna impostazione viene creata al semplice avvio del server.
            await SoftwareAccessCollection.insertAsync({_id:'global',...update.$set,revision:1});
          } else {
            const count=await SoftwareAccessCollection.updateAsync(selector,update);
            if(count!==1)throw new Meteor.Error('access-settings-conflict','Un altro amministratore ha modificato l’accesso. Controlla lo stato aggiornato e riprova.');
          }
        }catch(error) {
          if(error.code===11000)throw new Meteor.Error('access-settings-conflict','Un altro amministratore ha modificato l’accesso. Controlla lo stato aggiornato e riprova.');
          throw error;
        }
        return {blocked:input.blocked};
      },
    });
  }
  return {register,guardMethods,guardPublication,assertAllowed,isBlocked:async()=>!!(await read())?.blocked};
}
