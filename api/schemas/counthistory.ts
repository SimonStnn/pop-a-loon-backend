import mongoose from 'mongoose';
import { MongooseDocumentType } from '../const';

export const name = 'counthistories';

export type CountHistory = {
  user: mongoose.Schema.Types.ObjectId;
  type: mongoose.Schema.Types.ObjectId;
  // The party the user was in when they made this pop, so the pop keeps
  // counting for that party after they leave or delete their account.
  partyId?: mongoose.Types.ObjectId;
};

export const schema = new mongoose.Schema<CountHistory>({
  user: {
    type: mongoose.Schema.Types.ObjectId,
    required: true,
  },
  type: {
    type: mongoose.Schema.Types.ObjectId,
    required: true,
  },
  partyId: {
    type: mongoose.Schema.Types.ObjectId,
  },
});
// The pop's time is in its _id, so this index serves the weekly party sum.
schema.index(
  { partyId: 1, _id: 1 },
  { partialFilterExpression: { partyId: { $exists: true } } },
);
// Serves the per-user count on every pop and the onboarding schedule.
schema.index({ user: 1, type: 1 });
export type CountHistoryDocument = MongooseDocumentType<CountHistory>;

const model = mongoose.model<CountHistory>(name, schema);
export default model;
