import test from 'node:test';
import assert from 'node:assert/strict';
import { buildOriginalRoundInvitation, queueOriginalRoundInvitations } from '../services/originalsRoundRecruitmentService.js';
import { musicianEmailHash } from '../utils/musicianEmailPreferences.js';
const project={_id:'project',ownerId:'owner',title:'A <song>',description:'A warm collaborative song',moderation:{status:'approved'},state:'role_round_open',currentRoundId:'round'};
const round={_id:'round',projectId:'project',type:'instrument',roleName:'Piano / keys',state:'open',slotLimit:3,recruitmentEmailPending:true};
const person=(id,instrument='Keyboard',extra={})=>({_id:id,instrument,firstName:'Sam',email:`${id}@music.co.uk`,role:'musician',status:'approved',...extra});
function fixture(){
 const people=[person('keyboard'),person('pianist','Pianist'),person('bass','Bass Guitar'),person('synthbass','Synth Bass'),person('optout'),person('deleted','Keys',{profileDeletedAt:new Date()}),person('pending','Keys',{status:'pending'}),person('duplicate','Keys',{email:'keyboard@music.co.uk'}),person('reserved'),person('owner'),person('emailed')];
 const snapshot={project,rounds:[round],reservations:[{_id:'reservation',roundId:'round',musicianId:'reserved',roleName:'Piano / keys',state:'active',expiresAt:new Date('2030-01-01')}],submissions:[],invitations:[]};
 const jobs=[{to:'emailed@music.co.uk',state:'sent',eventKey:'previous-campaign'}],markers=[];
 const q=value=>({select(){return this;},sort(){return this;},lean:async()=>value});
 const args={round,project,membershipLoader:async()=>snapshot,musicianRepository:{find:filter=>q(people.filter(p=>filter.$or[0].instrument.test(p.instrument)))},preferenceRepository:{find:()=>q([{emailHash:musicianEmailHash('optout@music.co.uk'),originalsOpportunities:false}])},assetRepository:{findOne:()=>q({_id:'guide'})},roundRepository:{async updateOne(_filter,update){markers.push(update.$set);}},emailRepository:{find:()=>q(jobs),async updateOne(filter,update){if(jobs.some(job=>job.eventKey===filter.eventKey))return{upsertedCount:0};jobs.push({...update.$setOnInsert});return{upsertedCount:1};},async countDocuments({campaignKey}){return jobs.filter(job=>job.campaignKey===campaignKey).length;}}};
 return {args,jobs,markers,snapshot};
}
test('keys announcement matches keyboardists/pianists, respects opt-outs and excludes bass, existing reservations, previous recipients and duplicate emails',async()=>{
 const f=fixture();const result=await queueOriginalRoundInvitations(f.args);assert.equal(result.queued,2);
 assert.deepEqual(f.jobs.filter(j=>j.state==='queued').map(j=>j.to).sort(),['keyboard@music.co.uk','pianist@music.co.uk']);assert.equal(f.markers[0].recruitmentEmailPending,false);
 assert.equal(f.jobs[1].kind,'role_invitation');assert.match(f.jobs[1].html,/ORIGINALS_INVITATION_AUDIO_URL/);
});
test('reconciliation cannot queue duplicates after a successful or partially interrupted run',async()=>{
 const f=fixture(),update=f.args.emailRepository.updateOne;let writes=0;
 f.args.emailRepository.updateOne=async(...args)=>{if(++writes===2)throw Error('Queue unavailable');return update(...args);};
 await assert.rejects(queueOriginalRoundInvitations(f.args),/Queue unavailable/);assert.equal(f.markers.length,0);
 f.args.emailRepository.updateOne=update;await queueOriginalRoundInvitations(f.args);await queueOriginalRoundInvitations(f.args);
 assert.equal(f.jobs.filter(job=>job.state==='queued').length,2);assert.equal(new Set(f.jobs.map(job=>job.eventKey)).size,f.jobs.length);
});
test('unchecked, closed, superseded or full rounds do not queue an announcement',async()=>{
 for(const change of [{recruitmentEmailPending:false},{state:'closed'}]){const f=fixture();await queueOriginalRoundInvitations({...f.args,round:{...round,...change}});assert.equal(f.jobs.length,1);}
 const f=fixture();await queueOriginalRoundInvitations({...f.args,project:{...project,currentRoundId:'another'}});assert.equal(f.jobs.length,1);
 f.snapshot.reservations=[1,2,3].map(n=>({_id:String(n),roundId:'round',musicianId:String(n),state:'submitted'}));await queueOriginalRoundInvitations(f.args);assert.equal(f.jobs.length,1);
});
test('private invitations are not followed by another invitation for the same round',async()=>{
 const f=fixture();f.snapshot.invitations=[{invitedMusicianId:'keyboard',roundId:'round',state:'pending'}];await queueOriginalRoundInvitations(f.args);assert.deepEqual(f.jobs.filter(job=>job.state==='queued').map(job=>job.to),['pianist@music.co.uk']);
});
test('invitation is escaped, uses the musician portal, includes listening fallback, and supports projects without a guide',()=>{
 const mail=buildOriginalRoundInvitation({project,round,firstName:'<Sam>',hasGuide:true});assert.match(mail.html,/&lt;Sam&gt;/);assert.match(mail.html,/A &lt;song&gt;/);assert.doesNotMatch(mail.html,/<Sam>|A <song>/);assert.match(mail.html,/musicians.thesupremecollective.co.uk\/originals\/project/);assert.match(mail.html,/ORIGINALS_INVITATION_LISTEN_URL/);assert.match(mail.html,/musician-email-preferences/);
 assert.doesNotMatch(buildOriginalRoundInvitation({project,round,hasGuide:false}).html,/ORIGINALS_INVITATION_/);
});
