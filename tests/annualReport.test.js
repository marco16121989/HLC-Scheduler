import assert from 'assert';
import {countAnnualReportDoctors,refreshAnnualReportDoctors} from '../imports/api/annualReport.js';
describe('annual report registry totals',function(){
 const count=doctors=>countAnnualReportDoctors({doctors,presidentId:'p'});
 it('counts explicit Hlc-30 associations once per specialization and isolates CAS',()=>{
  assert.deepStrictEqual(count([{presidentId:'p',hlc30Specializations:['Oncologia','Chirurgia generale','Oncologia']},{presidentId:'p',hlc30Specializations:['Oncologia'],doctorType:'Non collabora'},{presidentId:'other',hlc30Specializations:['Oncologia']}]),{oncologia:2,'chirurgia generale':1});
 });
 it('does not infer Hlc-30 associations from hospital departments or professional role',()=>{
  assert.deepStrictEqual(count([{presidentId:'p',professionalRole:'Anestesista',departmentIds:['s1']},{presidentId:'p',hlc30Specializations:[],departmentIds:['s1']},{presidentId:'p',hlc30Specializations:['Reparto personalizzato']}]),{});
  assert.deepStrictEqual(count([{presidentId:'p',professionalRole:'Anestesista',hlc30Specializations:['Chirurgia generale']}]),{'chirurgia generale':1});
 });
 it('counts Altro and Anestesiologia only when selected; handles malformed legacy data',()=>{
  assert.deepStrictEqual(count([{presidentId:'p',hlc30Specializations:['Altro','Anestesiologia']},{presidentId:'p',hlc30Specializations:null},{presidentId:'p',hlc30Specializations:'Oncologia'}]),{altro:1,anestesiologia:1});
  assert.deepStrictEqual(countAnnualReportDoctors({doctors:[]}),{});
 });
 it('refreshes saved drafts while preserving sent reports and written content',()=>{
  const report={specializationTotals:{anestesiologia:0},significantIssues:'Testo',year:'2025'};
  assert.deepStrictEqual(refreshAnnualReportDoctors(report,{anestesiologia:1}),{...report,specializationTotals:{anestesiologia:1}});
  const sent={...report,sentAt:new Date()};assert.strictEqual(refreshAnnualReportDoctors(sent,{anestesiologia:1}),sent);
 });
});
