import 'dotenv/config';
import mongoose from 'mongoose';
import { queueOriginalInstrumentDigests } from '../services/originalsInstrumentDigestService.js';
const week = process.argv.find(arg => arg.startsWith('--week='))?.slice(7);
const queue = process.argv.includes('--queue');
await mongoose.connect(process.env.MONGODB_URI || process.env.MONGO_URI);
try { console.log(JSON.stringify(await queueOriginalInstrumentDigests({ week, queue }), null, 2)); }
finally { await mongoose.disconnect(); }
