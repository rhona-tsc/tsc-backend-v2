import test from 'node:test';
import assert from 'node:assert/strict';
import Musician from '../models/musicianModel.js';

test('normal profile validation cleans uploaded audio titles without rejecting or losing recordings', async () => {
 const originalFind=Musician.findOne;
 Musician.findOne=()=>({select:()=>({lean:async()=>null})});
 try {
  const doc=new Musician({firstName:'Grace',lastName:'Anyiam',email:'grace@example.com',coverMp3s:[{title:'Grace Anyiam - Vocal Reel.mp3',url:'https://example.com/recording.mp3'},{title:'grace@example.com',url:'https://example.com/second.mp3'}]});
  const trackIds=doc.coverMp3s.map(t=>String(t._id));
  await doc.validate();
  assert.deepEqual(doc.coverMp3s.map(t=>t.title),['Vocal Reel','Cover audio 2']);
  assert.deepEqual(doc.coverMp3s.map(t=>String(t._id)),trackIds);
  assert.equal(doc.coverMp3s[0].url,'https://example.com/recording.mp3');
  assert.equal(doc.coverMp3s.length,2);
 }finally{Musician.findOne=originalFind}
});
