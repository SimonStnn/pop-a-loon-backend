import mongoose from 'mongoose';
import { MongooseDocumentType } from '../const';

export const name = 'parties';

// Member count, season and scores are computed, and maxMembers is
// configuration, so none of them is stored here.
export type Party = {
  name: string;
  code: string;
  hostId: mongoose.Types.ObjectId;
};

const schema = new mongoose.Schema<Party>({
  name: {
    type: String,
    required: true,
  },
  code: {
    type: String,
    required: true,
    unique: true,
  },
  hostId: {
    type: mongoose.Schema.Types.ObjectId,
    required: true,
  },
});
export type PartyDocument = MongooseDocumentType<Party>;

const model = mongoose.model<Party>(name, schema);
export default model;
