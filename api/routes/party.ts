import express, { Request, Response } from 'express';
import rateLimit from 'express-rate-limit';
import { body, param, matchedData, validationResult } from 'express-validator';
import User, { UserDocument } from '../schemas/user';
import Party, { PartyDocument } from '../schemas/party';
import {
  PARTY_MAX_MEMBERS,
  PARTY_REJOIN_WAIT_MS,
  formatParty,
  generatePartyCode,
  isDuplicateKeyError,
  leaveParty,
  nameNotAllowedMessage,
  validation,
} from '../utils';
import { containsBadWords } from '../profanity';

// Party errors carry a `message` the popup shows as is. They never use 401 or
// 403, which the extension reads as an expired session.
const sendError = (res: Response, status: number, message: string) => {
  res.status(status).json({ message });
};

// Invite codes are short, so limit how fast a player can try them.
const joinLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  message: { message: 'Too many attempts. Try again later.' },
  keyGenerator: (req: Request) => req.jwt!.id,
});

const invalidNameMessage = 'A party name is 1 to 24 characters';

const nameValidation = body('name')
  .isString()
  .withMessage(invalidNameMessage)
  .trim()
  .isLength({ min: 1, max: 24 })
  .withMessage(invalidNameMessage)
  .bail()
  .custom((value: string) => !containsBadWords(value))
  .withMessage(nameNotAllowedMessage);

/** The message of the first failed check on the party name, if any. */
const nameError = (req: Request): string | undefined =>
  validationResult(req).array()[0]?.msg;

const findUser = async (req: Request, res: Response) => {
  const user = await User.findById(req.jwt!.id);
  if (!user) sendError(res, 404, 'User not found');
  return user;
};

const findParty = async (user: UserDocument) =>
  user.partyId ? await Party.findById(user.partyId) : null;

/** Sends the error and returns false when the user may not join a party now. */
const canJoinParty = (user: UserDocument, res: Response): boolean => {
  if (!user.username) {
    sendError(res, 400, 'Choose a username before joining a party');
    return false;
  }
  if (user.partyId) {
    sendError(res, 409, 'You are already in a party');
    return false;
  }
  const waitMs = user.partyLeftAt
    ? user.partyLeftAt.getTime() + PARTY_REJOIN_WAIT_MS - Date.now()
    : 0;
  if (waitMs > 0) {
    const hours = Math.ceil(waitMs / (60 * 60 * 1000));
    sendError(
      res,
      409,
      `You can join a new party in ${hours} ${hours === 1 ? 'hour' : 'hours'}`,
    );
    return false;
  }
  return true;
};

/** Puts the user in the party, unless they joined another one meanwhile. */
const claimMembership = async (user: UserDocument, party: PartyDocument) =>
  User.findOneAndUpdate(
    { _id: user._id, partyId: null },
    {
      $set: { partyId: party._id, partyJoinedAt: new Date() },
      $unset: { partyLeftAt: 1 },
    },
    { new: true },
  );

/** Saves the party with a new invite code, retrying when the code is taken. */
const saveWithNewCode = async (party: PartyDocument) => {
  for (let attempt = 0; ; attempt++) {
    party.code = generatePartyCode();
    try {
      return await party.save();
    } catch (e) {
      if (!isDuplicateKeyError(e) || attempt >= 4) throw e;
    }
  }
};

const router = express.Router();

router.get('/', async (req: Request, res: Response) => {
  const user = await findUser(req, res);
  if (!user) return;

  const party = await findParty(user);
  res.json({ party: party ? await formatParty(party) : null });
});

router.post('/', nameValidation, async (req: Request, res: Response) => {
  const user = await findUser(req, res);
  if (!user || !canJoinParty(user, res)) return;
  const invalidName = nameError(req);
  if (invalidName) {
    sendError(res, 400, invalidName);
    return;
  }
  const { name } = matchedData(req) as { name: string };

  const party = await saveWithNewCode(
    new Party({ name, hostId: user._id }) as PartyDocument,
  );
  if (!(await claimMembership(user, party))) {
    await Party.deleteOne({ _id: party._id });
    sendError(res, 409, 'You are already in a party');
    return;
  }

  res.json({ party: await formatParty(party) });
});

router.put('/', nameValidation, async (req: Request, res: Response) => {
  const user = await findUser(req, res);
  if (!user) return;
  const party = await findParty(user);
  if (!party) {
    sendError(res, 404, 'You are not in a party');
    return;
  }
  if (!party.hostId.equals(user._id)) {
    sendError(res, 409, 'Only the host can rename the party');
    return;
  }
  const invalidName = nameError(req);
  if (invalidName) {
    sendError(res, 400, invalidName);
    return;
  }

  party.name = (matchedData(req) as { name: string }).name;
  await party.save();

  res.json({ party: await formatParty(party) });
});

router.use('/join', joinLimiter);
router.post(
  '/join',
  body('code').isString().trim().toUpperCase(),
  async (req: Request, res: Response) => {
    const user = await findUser(req, res);
    if (!user || !canJoinParty(user, res)) return;

    const { code } = matchedData(req) as { code?: string };
    const party = /^LOON-[A-Z0-9]{4}$/.test(code ?? '')
      ? await Party.findOne({ code })
      : null;
    if (!party) {
      sendError(res, 404, 'No party found with that code');
      return;
    }

    const fullMessage = 'This party is full';
    if (
      (await User.countDocuments({ partyId: party._id })) >= PARTY_MAX_MEMBERS
    ) {
      sendError(res, 409, fullMessage);
      return;
    }
    if (!(await claimMembership(user, party))) {
      sendError(res, 409, 'You are already in a party');
      return;
    }
    // Two players may have taken the last place at once: undo this join.
    if (
      (await User.countDocuments({ partyId: party._id })) > PARTY_MAX_MEMBERS
    ) {
      await User.updateOne(
        { _id: user._id, partyId: party._id },
        { $unset: { partyId: 1, partyJoinedAt: 1 } },
      );
      sendError(res, 409, fullMessage);
      return;
    }

    res.json({ party: await formatParty(party) });
  },
);

router.delete(
  '/member/:id',
  param('id').isString().trim().custom(validation.objectId),
  async (req: Request, res: Response) => {
    const user = await findUser(req, res);
    if (!user) return;
    const party = await findParty(user);
    if (!party) {
      sendError(res, 404, 'You are not in a party');
      return;
    }
    if (!validationResult(req).isEmpty()) {
      sendError(res, 404, 'Member not found');
      return;
    }
    const { id } = matchedData(req) as { id: string };

    // Any member can remove themselves: that is leaving.
    if (user._id.equals(id)) {
      await leaveParty(user.id, party._id);
      res.json({ party: null });
      return;
    }

    if (!party.hostId.equals(user._id)) {
      sendError(res, 409, 'Only the host can remove members');
      return;
    }
    const member = await User.findOne({ _id: id, partyId: party._id });
    if (!member) {
      sendError(res, 404, 'Member not found');
      return;
    }

    await leaveParty(member.id, party._id);
    res.json({ party: await formatParty(party) });
  },
);

router.post('/invite-code', async (req: Request, res: Response) => {
  const user = await findUser(req, res);
  if (!user) return;
  const party = await findParty(user);
  if (!party) {
    sendError(res, 404, 'You are not in a party');
    return;
  }
  if (!party.hostId.equals(user._id)) {
    sendError(res, 409, 'Only the host can make a new invite code');
    return;
  }

  // The old code stops working once the new one is saved.
  await saveWithNewCode(party);

  res.json({ party: await formatParty(party) });
});

export default router;
