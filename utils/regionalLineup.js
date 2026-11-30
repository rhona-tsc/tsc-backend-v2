import {rosterRegion,sameRosterPerson} from './rosterEligibility.js';
export function regionalLineup(lineup,policy,location={}) {
 const region=rosterRegion({region:location.region,county:location.county,address:location.address||location.venueAddress});
 if(!lineup||!region||!policy?.regionalOriginals?.length)return lineup;
 return {...lineup,bandMembers:(lineup.bandMembers||[]).map(member=>{
  const rule=policy.regionalOriginals.find(r=>r.region===region&&r.instrument===member.instrument);
  if(!rule?.primary)return member;
  return {...member,...rule.primary,_id:member._id,instrument:member.instrument,regions:[region],
   fee:rule.fee??member.fee,additionalRoles:rule.additionalRoles??member.additionalRoles,
   deputies:(member.deputies||[]).filter(d=>!sameRosterPerson(d,rule.primary))};
 })};
}
