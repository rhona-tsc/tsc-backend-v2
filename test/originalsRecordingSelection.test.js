import test from 'node:test';
import assert from 'node:assert/strict';
import { validateOriginalRecordingSelection } from '../services/originalsRecordingSelectionService.js';
import { originalRecordingContext } from '../services/originalsRecordingContextService.js';
import { presentOriginalWorkspace } from '../services/originalsAccessService.js';
import { updateOriginalRecordingSelection } from '../controllers/originalsRecordingSelectionController.js';
import { decideOriginalSubmission } from '../controllers/originalsWorkflowController.js';
import { originalsTransactionStore } from './helpers/originalsTransactionStore.js';
const projectId='111111111111111111111111',owner='222222222222222222222222',musicianId='333333333333333333333333',submissionId='444444444444444444444444',takeId='555555555555555555555555';
const [di,amp,mix,other]=['6','7','8','9'].map(c=>c.repeat(24));
const project={_id:projectId,ownerId:owner,state:'role_round_open',requestedRoles:[{name:'Guitar'}]};
const submission={_id:submissionId,projectId,musicianId,roleName:'Guitar',category:'contribution',state:'accepted',revision:1,selectionMode:'whole_take',selectedTakeId:takeId,takes:[{_id:takeId,groupedContribution:true,stemAssetId:di,stemAssetIds:[di,amp],mixdownAssetId:mix}]};
const assets=[di,amp,mix].map(_id=>({_id,projectId,ownerId:musicianId,kind:_id===mix?'take_mixdown':'take_stem',mimeType:'audio/wav',state:'active',finalEligible:_id!==mix}));
const response=()=>({code:200,status(code){this.code=code;return this;},json(body){this.body=body;return this;}});
test('recording selection rejects empty, duplicate and unrelated or unapproved-take files',()=>{
 assert.deepEqual(validateOriginalRecordingSelection(submission,[di]),[di]);
 for(const invalid of [[],[di,di],[other],['bad'],[null],null])assert.throws(()=>validateOriginalRecordingSelection(submission,invalid),{status:400});
 assert.throws(()=>validateOriginalRecordingSelection({...submission,selectedTakeId:other},[di]),{status:400});
});
test('recording context uses the DI subset rather than the grouped mix; changing it changes the alignment context',()=>{
 const legacy=originalRecordingContext({project,assets,submissions:[submission]});assert.deepEqual(legacy.tracks.map(a=>String(a._id)),[mix]);
 const selected=originalRecordingContext({project,assets,submissions:[{...submission,recordingAssetIds:[di]}]});assert.deepEqual(selected.tracks.map(a=>String(a._id)),[di]);assert.notEqual(selected.contextKey,legacy.contextKey);
 const ranges=originalRecordingContext({project,assets,submissions:[{...submission,selectionMode:'selected_ranges',selectedRanges:[{takeId,startSeconds:20,endSeconds:30}],recordingAssetIds:[di]}]});assert.deepEqual(ranges.tracks[0].playbackRanges,[{startSeconds:20,endSeconds:30}]);
});
test('owner can change an accepted reference without changing contribution files, state or royalty choice',async t=>{
 const state=originalsTransactionStore(t,{projects:[project],submissions:[{...submission,songwritingChoice:'master_only'}],assets});
 const res=response();await updateOriginalRecordingSelection({params:{submissionId},user:{id:owner},body:{recordingAssetIds:[di]}},res);
 assert.equal(res.code,200);const saved=state.data.submissions[0];assert.deepEqual(saved.recordingAssetIds,[di]);assert.equal(saved.state,'accepted');assert.equal(saved.songwritingChoice,'master_only');assert.deepEqual(saved.takes,submission.takes);
});
test('a project member cannot change the owner reference selection',async t=>{
 originalsTransactionStore(t,{projects:[project],submissions:[submission],assets});const res=response();
 await updateOriginalRecordingSelection({params:{submissionId},user:{id:musicianId},body:{recordingAssetIds:[di]}},res);assert.equal(res.code,403);
});
test('production participants retain all accepted source versions even when only DI is in the backing track',()=>{
 const result=presentOriginalWorkspace({project,rounds:[],reservations:[],submissions:[{...submission,recordingAssetIds:[di]}],assets,notifications:[],invitations:[],creditVersions:[],issues:[],messages:[]},{id:other});
 assert.deepEqual(result.assets.map(asset=>asset._id),[di,amp,mix]);
 assert.deepEqual(result.submissions[0].recordingAssetIds,[di]);
});
test('invalid recording choices at approval are a clear validation error and cannot accept the contribution',async t=>{
 const state=originalsTransactionStore(t,{projects:[project],submissions:[{...submission,state:'submitted'}],assets});
 const res=response();await decideOriginalSubmission({params:{submissionId},user:{id:owner},body:{decision:'accept',selectionMode:'whole_take',selectedTakeId:takeId,recordingAssetIds:[other]}},res);
 assert.equal(res.code,400);assert.match(res.body.message,/recording reference/);assert.equal(state.data.submissions[0].state,'submitted');
});
