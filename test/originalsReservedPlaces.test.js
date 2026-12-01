import test from 'node:test';
import assert from 'node:assert/strict';
import Musician from '../models/musicianModel.js';
import { addOriginalReservedPlaces } from '../services/originalsReservedPlacesService.js';
import { getOriginalAgreement } from '../services/originalsAgreementService.js';
import { presentOriginalWorkspace } from '../services/originalsAccessService.js';

const owner='111111111111111111111111', player='222222222222222222222222', rival='333333333333333333333333';
const project={_id:'444444444444444444444444',ownerId:owner,currentRoundId:'current',state:'role_round_open',requestedRoles:[{name:'Guitar'},{name:'Keys'}]};
const now=new Date('2026-12-01T16:00:00Z'), terms=getOriginalAgreement();
const future=(patch={})=>({_id:'advance',musicianId:player,roleName:'Guitar',state:'waiting',seatNumber:1,agreementAcceptanceId:'agreement',agreementVersion:terms.version,agreementTextHash:terms.textHash,...patch});
function profiles(t, ids=[]) { return t.mock.method(Musician,'find',query=>{ids.push(...query._id.$in);return {select:()=>({lean:async()=>query._id.$in.map(_id=>({_id,firstName:'Alex',lastName:'Smith',musicianSlug:'alex-smith'}))})};}); }

test('owner gets names, profile links and advance/agreement states without contact details',async t=>{
 profiles(t);
 const roles=await addOriginalReservedPlaces({project,roles:[{name:'Guitar'},{name:'Keys'}],futureReservations:[future(),future({_id:'keys',musicianId:rival,roleName:'Keys',agreementAcceptanceId:null})],user:{id:owner},now});
 assert.equal(roles[0].reservedPlaces[0].credit.displayName,'Alex S.');assert.equal(roles[0].reservedPlaces[0].credit.profilePath,'/musician/alex-smith');
 assert.equal(roles[0].reservedPlaces[0].status,'advance');assert.equal(roles[1].reservedPlaces[0].status,'awaiting_agreement');
 assert.ok(!JSON.stringify(roles).includes('email'));assert.ok(!JSON.stringify(roles).includes('musicianId'));assert.ok(!JSON.stringify(roles).includes('agreementAcceptanceId'));
});
test('members receive no competitor list or profile lookups, even if input roles were enriched',async t=>{
 const query=profiles(t);
 const roles=await addOriginalReservedPlaces({project,roles:[{name:'Guitar',reservedPlaces:[{credit:{displayName:'Private name'}}]}],futureReservations:[future()],user:{id:rival},now});
 assert.deepEqual(roles,[{name:'Guitar'}]);assert.equal(query.mock.callCount(),0);
});
test('anonymous reservations retain their alias without looking up their identity',async t=>{
 const query=profiles(t);
 const [role]=await addOriginalReservedPlaces({project,roles:[{name:'Guitar'}],futureReservations:[future({anonymous:true,creditName:'Night Guitar'})],user:{id:owner},now});
 assert.deepEqual(role.reservedPlaces[0].credit,{displayName:'Night Guitar',anonymous:true,profilePath:null});assert.equal(query.mock.callCount(),0);
});
test('active places replace duplicate advance entries; expired, released and approved contributions are excluded',async t=>{
 profiles(t);
 const input={project,roles:[{name:'Guitar'},{name:'Keys',timingState:'complete'}],user:{id:owner},now,futureReservations:[future(),future({_id:'released',musicianId:rival,state:'released'}),future({_id:'complete-role',roleName:'Keys'})],reservations:[{_id:'recording',musicianId:player,roleName:'Guitar',roundId:'current',state:'active',expiresAt:'2026-12-02T16:00:00Z'}, {_id:'expired',musicianId:rival,roleName:'Guitar',roundId:'current',state:'active',expiresAt:'2026-12-01T15:00:00Z'}]};
 let roles=await addOriginalReservedPlaces(input);assert.equal(roles[0].reservedPlaces.length,1);assert.equal(roles[0].reservedPlaces[0].status,'recording');assert.equal(roles[0].reservedPlaces[0].expectedBy,'2026-12-02T16:00:00.000Z');assert.deepEqual(roles[1].reservedPlaces,[]);
 input.reservations[0].state='submitted';roles=await addOriginalReservedPlaces({...input,futureReservations:[],submissions:[{reservationId:'recording',state:'submitted'}]});assert.equal(roles[0].reservedPlaces[0].status,'submitted');
 roles=await addOriginalReservedPlaces({...input,futureReservations:[],submissions:[{reservationId:'recording',state:'accepted'}]});assert.deepEqual(roles[0].reservedPlaces,[]);
});
test('a member workspace exposes only their own reservation record and anonymous seat counts',async t=>{
 profiles(t);
 const snapshot={project,rounds:[{_id:'current',type:'instrument',roleName:'Guitar',state:'open'}],reservations:[{_id:'other-place',musicianId:rival,roundId:'current',roleName:'Guitar',state:'active',expiresAt:'2026-12-02T16:00:00Z'}],futureReservations:[future()],submissions:[],assets:[],notifications:[],invitations:[],messages:[],creditVersions:[],issues:[]};
 const workspace=presentOriginalWorkspace(snapshot,{id:player});
 workspace.roleProgress=await addOriginalReservedPlaces({...snapshot,roles:workspace.roleProgress,user:{id:player},now});
 assert.deepEqual(workspace.reservations,[]);assert.equal(workspace.futureReservations.length,1);
 assert.ok(workspace.roleProgress.every(role=>!Object.hasOwn(role,'reservedPlaces')));
 assert.doesNotMatch(JSON.stringify(workspace.roleProgress),/other-place|Alex|alex-smith|musicianId/);
});
