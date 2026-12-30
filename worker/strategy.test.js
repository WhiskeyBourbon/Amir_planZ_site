import test from 'node:test';import assert from 'node:assert/strict';import {time,parse,gap,predict} from '../web/core.js';
test('time displays minutes and seconds and accepts hours',()=>{assert.equal(time(275),'04:35');assert.equal(time(3785),'1:03:05');assert.equal(parse('02:35.500'),155.5);assert.equal(parse('1:00:00'),3600);assert.equal(parse('155'),null)});
const setup={fuel:'35:00',reserve:'05:00',actual:'05:00',minimum:'05:00',bypass:'00:25',type:'fuel'};
test('independent strategy and waits; no driver constraint',()=>{const a={own:{overall:2,laps:32},rivals:[{overall:1,gap:-40,pace:155},{overall:3,gap:60,pace:155}],settings:setup,remaining:7200,ready:true,pace:155,scope:'overall'};const out=predict(a);assert.equal(out.loss,275);assert.equal(out.options.length,7);assert.equal(out.options[0].p,3);assert.equal(out.options[1].laps,2);assert.equal(out.options[6].valid,false);const b=predict({...a,settings:{...setup,type:'driver',actual:'01:00'}});assert.equal(b.loss,35);assert.equal(b.options[0].p,2);assert.equal(out.loss,275)});
test('unknown rival widens range and stale status pauses',()=>{const a={own:{overall:1,laps:12},rivals:[{overall:2,gap:null,pace:null}],settings:setup,remaining:3600,ready:true,pace:150,scope:'overall'};const out=predict(a);assert.equal(out.options[0].low,1);assert.equal(out.options[0].high,2);assert.ok(predict({...a,ready:false}).reason)});
test('cross-lap gap direction',()=>{assert.equal(gap({number:'310',overall:2,laps:10},{number:'3',overall:3,laps:9},'overall',150),150)});

import {preferredEvent,migrateTeam} from '../web/core.js';
test('prefers COTA EC 627 and refuses ambiguous or simulated matches',()=>{
 const race={id:627,name:'BFGoodrich Rival Rampage at COTA EC Class'};
 assert.equal(preferredEvent([race,{id:1627,name:'Other race'}]),race);
 assert.equal(preferredEvent([{...race,simulation:true}]),null);
 assert.equal(preferredEvent([race,{...race,id:2627}]),null);
});
test('migrates old shared settings once and preserves race history',()=>{
 const state={cars:[{number:'310',model:'Red Nissan 370Z'},{number:'311'}],settings:{310:{fuel:'35:00'},311:{fuel:'45:00'}},sessions:{old:{laps:{310:[1]}}}};
 migrateTeam(state);
 assert.equal(state.cars[0].number,'317');assert.equal(state.settings[317].fuel,'35:00');
 assert.equal(state.settings[311].scope,'class');assert.deepEqual(state.sessions.old.laps[310],[1]);
 state.settings[311].scope='overall';assert.equal(migrateTeam(state).settings[311].scope,'overall');
});
