import {resolveInvoiceManagementSplit} from '../utils/invoiceManagementSplit.js';
import {isOriginalBookingExternallyCollected} from '../utils/encoreSettlement.js';
import {externalClientLink} from '../utils/bookingClientLinks.js';

export function bookingInvoicePreparationDecision(row){
 if(row.bookingStatus==='cancelled')return 'cancelled';
 if(isOriginalBookingExternallyCollected(row))return 'externally_settled';
 if(row.invoicePdfUrl||row.invoiceUrl||externalClientLink(row,'invoice'))return 'existing_document';
 if(!row.bookingRef||!/^\d{4}-\d{2}-\d{2}$/.test(row.eventDateISO||'')||!(Number(row.grossValue)>0))throw Error('Booking reference, event date and positive agreed total are required for its invoice.');
 const split=resolveInvoiceManagementSplit(row,{storedGross:row.originalBookingTotal??row.grossValue});
 if(!split.eligible)throw Error('Complete the approved musician fees before generating the management-fee invoice split: '+split.reason);
 return 'generate';
}

async function dependencies(){
 const [{default:Board},{createBoardInvoice}]=await Promise.all([import('../models/bookingBoardItem.js'),import('../controllers/invoicesController.js')]);
 return {boards:Board.collection,generate:async row=>{
  let status=200,result;await createBoardInvoice({body:{bookingId:String(row._id),invoiceCompany:row.invoiceCompany||row.accounting?.invoiceCompany||'BMM',invoiceType:'main',documentType:'invoice',includePaymentLink:false}}, {status(code){status=code;return this;},json(value){result=value;return value;}});
  if(status!==200||!result?.success)throw Error(result?.message||'Invoice preparation failed.');
 }};
}

export async function preparePendingBookingClientDocuments({deps,limit=5,now=()=>new Date()}={}){
 const d=deps||await dependencies(),results=[];
 for(let i=0;i<limit;i++){
  const at=now(),row=await d.boards.findOneAndUpdate({
   'clientDocumentPreparation.state':{$in:['pending','retry','preparing']},
   'clientDocumentPreparation.nextAttemptAt':{$lte:at},
  },{$set:{'clientDocumentPreparation.state':'preparing','clientDocumentPreparation.nextAttemptAt':new Date(+at+10*60000)}},{returnDocument:'after',includeResultMetadata:false});
  if(!row)break;
  try{
   const decision=bookingInvoicePreparationDecision(row);if(decision==='generate')await d.generate(row);
   await d.boards.updateOne({_id:row._id,'clientDocumentPreparation.state':'preparing'},{$set:{'clientDocumentPreparation.state':'ready','clientDocumentPreparation.completedAt':now(),'clientDocumentPreparation.result':decision,'clientDocumentPreparation.lastError':''}});
   results.push({bookingRef:row.bookingRef,state:'ready',result:decision});
  }catch(error){await d.boards.updateOne({_id:row._id},{$set:{'clientDocumentPreparation.state':'retry','clientDocumentPreparation.nextAttemptAt':new Date(+now()+5*60000),'clientDocumentPreparation.lastError':String(error.message).slice(0,500)}});results.push({bookingRef:row.bookingRef,state:'retry'});}
 }
 return results;
}
