import test from 'node:test';
import assert from 'node:assert/strict';
import { buildInstagramHighlights } from '../services/instagramHighlightService.js';
const item={id:'reel',media_type:'VIDEO',media_url:'https://scontent.cdninstagram.com/video.mp4',thumbnail_url:'https://scontent.cdninstagram.com/cover.jpg',permalink:'https://instagram.com/reel/source/'};
const uploaded = async (source, options) => ({ secure_url:`https://res.cloudinary.com/test/${options.resource_type}/upload/v1/${options.public_id}.${options.resource_type==='video'?'mp4':'jpg'}` });
test('copies actual videos and photos as stable hosted media, without outbound profile links',async()=>{
 const calls=[];
 const posts=await buildInstagramHighlights([{id:'photo',media_type:'IMAGE',media_url:'https://scontent.cdninstagram.com/photo.jpg'},item],{musicianId:'musician',upload:async(source,options)=>{calls.push({source,options});return uploaded(source,options);}});
 assert.equal(posts.length,2);assert.equal(posts[0].mediaType,'image');assert.equal(posts[1].mediaType,'video');
 assert.equal(calls[1].source,item.media_url);assert.equal(calls[1].options.resource_type,'video');assert.equal(calls[1].options.format,'mp4');
 assert.equal(posts[1].thumbnailUrl,'https://res.cloudinary.com/test/video/upload/so_0/v1/musicians/musician/social/instagram/reel.jpg');
 assert.equal(posts[1].url,'');assert.equal(posts[1].providerMediaId,'reel');
 assert.equal(posts[1].moderationStatus,'pending');assert.equal(posts[1].moderatedAt,null);assert.equal(posts[0].moderationStatus,'approved');
});
test('hidden and reviewed items retain their identity and moderation choice after refresh',async()=>{
 const posts=await buildInstagramHighlights([item],{musicianId:'m',upload:uploaded,existingPosts:[{_id:'same',mediaUrl:'https://res.cloudinary.com/test/image/upload/v1/musicians/m/social/instagram/reel.jpg',visible:false,moderationStatus:'rejected',title:'Saved title'}]});
 assert.equal(posts[0]._id,'same');assert.equal(posts[0].visible,false);assert.equal(posts[0].moderationStatus,'rejected');assert.equal(posts[0].title,'Saved title');
});
test('imports videos inside carousel albums and does not relabel a missing video as playable',async()=>{
 const posts=await buildInstagramHighlights([{media_type:'CAROUSEL_ALBUM',children:{data:[item]}}],{musicianId:'m',upload:uploaded});
 assert.equal(posts.length,1);assert.equal(posts[0].mediaType,'video');
 await assert.rejects(buildInstagramHighlights([{...item,media_url:''}],{upload:()=>assert.fail('must not upload thumbnail')}),/no importable/);
});
test('unsupported hosts, unsafe source identifiers and failed storage do not produce saved highlights',async()=>{
 for(const source of ['https://example.com/image.jpg','https://cdninstagram.com.evil.com/file.mp4','https://user:pass@x.cdninstagram.com/a.mp4','http://x.cdninstagram.com/a.mp4']) {
  await assert.rejects(buildInstagramHighlights([{...item,media_url:source}],{upload:()=>assert.fail('must not upload')}),/unsupported media host/);
 }
 await assert.rejects(buildInstagramHighlights([{...item,id:'../bad'}],{upload:()=>assert.fail('must not upload')}),/invalid media identifier/);
 await assert.rejects(buildInstagramHighlights([item],{musicianId:'m',upload:async()=>({})}),/video could not be saved/);
});
test('manual post reviews also survive connecting an account, including hidden carousel videos',async()=>{
 const prior={_id:'reviewed',url:'https://www.instagram.com/reel/source/?tracking=old',visible:false,moderationStatus:'rejected'};
 const posts=await buildInstagramHighlights([{media_type:'CAROUSEL_ALBUM',permalink:item.permalink,children:{data:[{...item,permalink:''},{...item,id:'reel2',permalink:''}]}}],{musicianId:'m',upload:uploaded,existingPosts:[prior]});
 assert.equal(posts.length,2);assert.ok(posts.every(p=>p.visible===false&&p.moderationStatus==='rejected'));
 assert.equal(posts.filter(p=>p._id==='reviewed').length,1);
});
test('bounds concurrent uploads, retains feed order and reuses existing videos on retries',async()=>{
 let active=0,peak=0;
 const posts=await buildInstagramHighlights(Array.from({length:7},(_,i)=>({...item,id:`clip${i}`})),{musicianId:'m',upload:async(source,options)=>{
  assert.equal(options.overwrite,false);active++;peak=Math.max(peak,active);await new Promise(resolve=>setTimeout(resolve,5));active--;return uploaded(source,options);
 }});
 assert.equal(peak,3);assert.deepEqual(posts.map(p=>p.providerMediaId),Array.from({length:7},(_,i)=>`clip${i}`));
});
