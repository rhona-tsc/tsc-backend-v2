import express from 'express';
import mongoose from 'mongoose';
import requireAdminDashboard from '../middleware/requireAdminDashboard.js';
import {createActMusicianTransferService} from '../services/actMusicianTransfer.js';
export function createActMusicianTransferRouter({service=createActMusicianTransferService(),adminAuth=requireAdminDashboard}={}){
  const router=express.Router();
  const handler=action=>async(req,res)=>{try{if(!mongoose.isValidObjectId(req.params.id))return res.status(400).json({success:false,message:'Invalid record.'});res.set('Cache-Control','no-store');return res.json({success:true,...await action(req)});}catch(error){return res.status(error.status||500).json({success:false,message:error.status?error.message:'The transfer could not be completed. Please try again.'});}};
  router.post('/musician-transfer-preview/:id',adminAuth,handler(async req=>({plan:await service.preview(req.params.id)})));
  router.post('/musician-transfer/:id',adminAuth,handler(req=>service.transfer(req.params.id,req.body||{})));
  router.get('/musician-material/:id',adminAuth,handler(req=>service.material(req.params.id)));
  return router;
}
