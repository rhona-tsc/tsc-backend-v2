import test from 'node:test';
import assert from 'node:assert/strict';
import { reserveVenueInvitation } from '../services/venueInvitationDelivery.js';
test('one invitation per recipient per campaign, including differently cased addresses', async () => {
 const entries=new Map();
 const repo={create:async data=>{const key=data.campaignId+data.emailHash;if(entries.has(key))throw Object.assign(new Error('duplicate'),{code:11000});const row={...data,_id:'delivery1'};entries.set(key,row);return row;},findOne:key=>({lean:async()=>entries.get(key.campaignId+key.emailHash)})};
 const args={campaignId:'venue-blackbook-2026-12-01',venueId:'venue1',contactEmail:'Events@Example.com'};
 const first=await reserveVenueInvitation(args,repo);assert.equal(first.reserved,true);first.delivery.state='sent';
 const replay=await reserveVenueInvitation({...args,venueId:'duplicate-venue-record',contactEmail:' events@example.com '},repo);assert.equal(replay.reserved,false);assert.equal(replay.delivery.state,'sent');
 assert.equal((await reserveVenueInvitation({...args,campaignId:'later-campaign'},repo)).reserved,true);
});
test('a pending or uncertain attempt is held instead of issuing another reservation', async()=>{
 const repo={create:async()=>{throw Object.assign(new Error('duplicate'),{code:11000})},findOne:()=>({lean:async()=>({state:'uncertain'})})};
 const result=await reserveVenueInvitation({campaignId:'venue-test',contactEmail:'venue@example.com',venueId:'venue1'},repo);assert.equal(result.reserved,false);assert.equal(result.delivery.state,'uncertain');
 await assert.rejects(reserveVenueInvitation({campaignId:'bad campaign',contactEmail:'venue@example.com',venueId:'venue1'},repo));
});

test('venue removal suppresses public history without changing ordinary venue eligibility', async () => {
  const { isPublicVenue } = await import('../services/locationMatching.js');
  assert.equal(isPublicVenue({name:'The British Museum', publicListingSuppressed:true}),false);
  assert.equal(isPublicVenue({name:'The British Museum', publicListingSuppressed:false}),true);
});
