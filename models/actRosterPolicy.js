import mongoose from "mongoose";
const person = new mongoose.Schema(
  { musicianId: String, name: String, aliases: [String] },
  { _id: false },
);
const schema = new mongoose.Schema(
  {
    actId: {
      type: mongoose.Schema.Types.ObjectId,
      required: true,
      unique: true,
      index: true,
    },
    regionalOriginals: [{ instrument: String, region: String, primary: mongoose.Schema.Types.Mixed, fee: Number, additionalRoles: [mongoose.Schema.Types.Mixed] }],
    paAllocation: {
      mode: {type: String, enum: ['instrument_pair', 'provider_first']},
      providers: [{person, rolePattern: String}],
      enabled: Boolean, regions: [String], guitarRole: String, bassRole: String,
      firstBassProvider: person, guitarProviders: [person], bassProviders: [person],
      allowance: Number, note: String,
    },
    exclusions: [{ person, withPeople: [person], reason: String }],
    vocalistLineupRules: [{ person, allowedVocalistCounts: [Number], reason: String }],
    replacementRouting: [{ original: person, rolePattern: String, route: {type: String, enum: ['job_board']}, reason: String }],
    roleUpgradeTransfers: [{ musicianId: String, fromRole: String, toRolePattern: String }],
    sharedSkillRequirements: [{ skill: String, sourceRolePattern: String }],
    conditionalDeputyPools: [{
      lineupId: String, memberId: String, lineupLabel: String,
      sourceRole: String, replacementRole: String,
      requiresOriginalUnavailable: { name: String, musicianId: String, memberId: String },
      partnerRolePreference: [String], automaticAllocation: { type: Boolean, default: false },
      reason: String,
      deputies: [{ musicianId: String, name: String, profileUrl: String }],
    }],
    transportPreference: {
      preferLondonCarOwners: Boolean,
      rolePattern: String,
      nonDrivers: [person],
      londonCarOwners: [person],
      unconfirmedNames: [String],
      note: String,
    },
    pendingMatches: [
      { name: String, musicianId: String, role: String, regions: [String], priority: Number, blocked: Boolean, reason: String },
    ],
  },
  { timestamps: true },
);
export default mongoose.models.actRosterPolicy ||
  mongoose.model("actRosterPolicy", schema);
