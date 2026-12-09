import test from 'node:test';
import assert from 'node:assert/strict';
import {cleanAudioTitle as clean, cleanMusicianAudioLists} from '../services/musicianAudioTitles.js';

test('removes uploader names from filenames, titles and credits', () => {
 const p={firstName:'Renes',lastName:'BBWI'};
 assert.equal(clean('Maybe (Words and music by Renes BBWI )',p),'Maybe');
 assert.equal(clean('Dont Worry be Happy (cover by Renes BBWI)',p),'Dont Worry be Happy');
 assert.equal(clean('Hannah_Paybarah - As Long As He Needs Me.mp3',{firstName:'Hannah',lastName:'Paybarah'}),'As Long As He Needs Me');
 assert.equal(clean('Sophienne - Feel It Still (MIXDOWN)',{firstName:'Sophienne',lastName:'Duncan'}),'Feel It Still (MIXDOWN)');
 assert.equal(clean('New Love - ABI FARRELL',{firstName:'Abi',lastName:'Farrell'}),'New Love');
});
test('recognises aliases, compact handles, apostrophes and accents', () => {
 assert.equal(clean("Freejak featuring Martay M'Kenzy - Out Of Breath (Extended Mix)",{firstName:'Meloné',lastName:'M’kenzy',email:'martaymkenzy@gmail.com'}),'Freejak - Out Of Breath (Extended Mix)');
 assert.equal(clean('Anna Kaya_To Find My Own Way',{firstName:'Anna',lastName:'Petrova',social_media_links:[{url:'https://instagram.com/annakayamusic/'}]}),'To Find My Own Way');
 assert.equal(clean('JOSÉ MORELLI — Corazón',{firstName:'José',lastName:'Morelli'}),'Corazón');
 assert.equal(clean('Ella - Best Part',{firstName:'Daniela',lastName:'Iofciu',audioTitlePrivacyAliases:['Ella']}),'Best Part');
});
test('removes contacts without changing songs, artist credits or timestamps', () => {
 assert.equal(clean('At Last - singer@example.com - +44 7700 900123 - @singer - https://singer.com'),'At Last');
 for(const title of ['Amazing Grace','Hey Jude','Jolene','Marvin Gaye & Tammi Terrell - Ain’t No Mountain High Enough','Whitney Houston - I Wanna Dance With Somebody','Summer of 69','27','Recorded 2026-03-17 19_40']) {
   assert.equal(clean(title,{firstName:'Grace',lastName:'Anyiam'}),title);
 }
});
test('never rejects a track: name-only titles get neutral labels', () => {
 assert.equal(clean('Grace Anyiam.mp3',{firstName:'Grace',lastName:'Anyiam'}),'Cover audio 1');
 assert.equal(clean(null,{}, {category:'original',index:3}),'Original audio 4');
 assert.equal(clean('singer@example.com',{}, {category:'original'}),'Original audio 1');
});
test('preserves recording URLs, IDs, categories and order and is idempotent', () => {
 const p={firstName:'Grace',lastName:'Anyiam',coverMp3s:[{_id:'track1',title:'Grace Anyiam Vocal Reel',url:'https://example.com/audio.mp3'}],originalMp3s:[{_id:'track2',title:'27',url:'https://example.com/original.mp3'}]};
 const result=cleanMusicianAudioLists(p);
 assert.deepEqual(result,{coverMp3s:[{...p.coverMp3s[0],title:'Vocal Reel'}],originalMp3s:p.originalMp3s});
 assert.deepEqual(cleanMusicianAudioLists({...p,...result}),result);
 assert.equal(p.coverMp3s[0].title,'Grace Anyiam Vocal Reel');
});
test('private collaborator credits can be removed without losing medley songs', () => {
 const p={firstName:'Daniel',lastName:'Butcher',audioTitlePrivacyAliases:['Dan Butcher','Pete Ariss','Isaac']};
 assert.equal(clean('5 Help me - Green Onions - Black Star Isaac Sax Pete Ariss Bass Dan Butcher Guitar',p),'5 Help me - Green Onions - Black Star');
});
