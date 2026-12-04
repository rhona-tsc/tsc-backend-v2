import test from 'node:test';
import assert from 'node:assert/strict';
import Musician from '../models/musicianModel.js';
import { matchesInstrument, instrumentMatchPattern } from '../services/instrumentMatching.js';
import { originalInstrumentFilter } from '../services/originalsMusicianDirectoryService.js';
import { findMatchingMusiciansForDeputyJob } from '../services/deputyJobMatcher.js';

test('bass guitar never qualifies for ordinary guitar, including electric/acoustic variants',()=>{
 for(const bass of ['Bass','Bassist','Bass Guitar','Electric Bass','Electric Bass Guitar','Acoustic Bass Guitar','Acoustic Bass','Double Bass','Synth Bass'])
  for(const guitar of ['Guitar','Guitarist','Acoustic Guitar','Electric Guitar','Lead Guitar','Rhythm Guitar','Classical Guitar']) {
   assert.equal(matchesInstrument(bass,guitar),false,`${bass} → ${guitar}`);
   assert.equal(matchesInstrument(guitar,bass),false,`${guitar} → ${bass}`);
  }
});
test('partial words and shared adjectives cannot qualify another instrument',()=>{
 for(const [played,wanted] of [['Bassoon','Bass'],['Bass Clarinet','Bass'],['Bass Trombone','Bass'],['Bass Saxophone','Bass'],['Synth Bass','Bass'],['Synth Bass','Keys'],['Synth Bass','Synth'],['Acoustic Bass','Acoustic Guitar'],['Electric Drums','Electric Guitar'],['Steel Drum','Drums'],['Cajon','Drums'],['Trigger Pad','Drums'],['SPD-SX','Drums'],['Organiser','Keys'],['Viola','Violin'],['Double Bass','Bass Guitar'],['Tenor Saxophone','Alto Saxophone'],['Acoustic Guitar','Electric Guitar']])
  assert.equal(matchesInstrument(played,wanted),false,`${played} → ${wanted}`);
});
test('valid aliases, spelling variants and explicit vocalist-instrumentalist skills are retained',()=>{
 for(const [played,wanted] of [['Electric Guitar','Guitar'],['Acoustic Guitar','Guitar'],['Classical Guitar','Guitar'],['GTR','Guitar'],['Acoustic Bass Guitar','Bass'],['Electric Bass','Bass Guitar'],['Double Bass','Bass'],['Contrabass','Double Bass'],['Electric Drum Kit','Drums'],['Acoustic Drums','Drummer'],['Electronic Drums','Electric Drum Kit'],['Pianist','Keys'],['Keyboard','Keys'],['Organ','Keys'],['Keytar','Keys'],['Synthesiser','Keys'],['Saxophonist','Saxophone'],['Tenor Sax','Saxophone'],['Flautist','Flute'],['Fiddler','Violin'],['Vocalist-Guitarist','Guitar'],['Lead Female Vocalist-Bassist','Bass'],['Cajón','Cajon'],['SPD-SX','SPD-SX']])
  assert.equal(matchesInstrument(played,wanted),true,`${played} → ${wanted}`);
});
test('custom instruments remain literal, and every recorded instrument can match itself',()=>{
 for(const label of ['Electric Guitar','Drums','Acoustic Guitar','Electric Bass','Cajon','Keyboard','Electric Drum Kit','SPD-SX','Acoustic Bass','Trigger Pad','Saxophone','Electric Bass Guitar','Acoustic Drums','Keys','Double Bass','Electric Drums','Trumpet','Percussion','Acoustic Bass Guitar','Banjo','Synth Bass','Flute','Mandolin','Cello','Trombone','Clarinet','DJ','Violin','Classical Guitar','Vocal','Voice','Vocalist-Guitarist','Ukulele','Harp','Lead Vocal','[Custom]'])assert.equal(matchesInstrument(label,label),true,label);
 assert.equal(instrumentMatchPattern('[Custom]').test('Custom'),false);
 assert.equal(matchesInstrument('','Guitar'),false);assert.equal(matchesInstrument('Guitar',''),false);
});
test('the Originals database filters share the same safe physical-instrument rules',()=>{
 for(const role of ['Guitar','Acoustic Guitar','Electric Guitar','Bass','Keys','Drums','Saxophone','Piano'])
  for(const played of ['Acoustic Bass Guitar','Electric Guitar','Synth Bass','Bassoon','Electric Drum Kit','Cajon','Keyboard','Piano','Organ','Tenor Saxophone'])
   assert.equal(originalInstrumentFilter(role).$or[0].instrument.test(played),matchesInstrument(played,role),`${played} → ${role}`);
});
test('real deputy selection excludes a bass-only musician from guitar but retains genuine multi-instrumentalists',async t=>{
 const person=(id,instruments,vocals=[])=>({_id:id,role:'musician',instrumentation:instruments.map(instrument=>({instrument})),vocals:{type:vocals}});
 const people=[person('bass',['Acoustic Bass Guitar']),person('guitar',['Electric Guitar']),person('both',['Acoustic Bass Guitar','Acoustic Guitar']),person('singerbass',['Bass Guitar'],['Lead Vocalist']),person('singerguitar',['Electric Guitar'],['Lead Vocalist'])];
 t.mock.method(Musician,'find',()=>({lean:async()=>people}));t.mock.method(console,'log',()=>{});
 const guitar=await findMatchingMusiciansForDeputyJob({instrument:'Guitar'});assert.deepEqual(guitar.map(p=>p._id),['guitar','both','singerguitar']);
 const bass=await findMatchingMusiciansForDeputyJob({instrument:'Bass'});assert.deepEqual(bass.map(p=>p._id),['bass','both','singerbass']);
 const singer=await findMatchingMusiciansForDeputyJob({instrument:'Lead Vocalist Bass',isVocalSlot:true});assert.deepEqual(singer.map(p=>p._id),['singerbass']);
});
test('female lead and essential singer-instrumentalist roles still require the actual requested instrument',async t=>{
 const player=(id,instrument)=>({_id:id,role:'musician',instrumentation:instrument?[{instrument}]:[],vocals:{type:['Lead Vocalist'],gender:'Female'}});
 const people=[player('singer'),player('guitar','Electric Guitar'),player('bass','Acoustic Bass Guitar'),player('keys','Keyboard'),player('synthbass','Synth Bass')];
 t.mock.method(Musician,'find',()=>({lean:async()=>people}));t.mock.method(console,'log',()=>{});
 for(const [role,wanted]of [['Lead Female Vocalist Guitar',['guitar']],['Female Lead Vocalist Bass',['bass']],['Lead Vocalist Synth Bass',['synthbass']]])assert.deepEqual((await findMatchingMusiciansForDeputyJob({instrument:role,isVocalSlot:true})).map(p=>p._id),wanted,role);
 assert.deepEqual((await findMatchingMusiciansForDeputyJob({instrument:'Lead Vocalist',isVocalSlot:true,essentialRoles:['Vocalist Bass']})).map(p=>p._id),['bass']);
});
