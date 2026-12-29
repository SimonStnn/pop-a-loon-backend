import express, { Request, Response } from 'express';
import {
  body,
  param,
  query,
  matchedData,
  validationResult,
} from 'express-validator';
import User, { UserDocument } from '../schemas/user';
import Party, { PartyDocument } from '../schemas/party';
import {
  PARTY_MAX_MEMBERS,
  PARTY_REJOIN_WAIT_MS,
  fetchPartyLeaderboard,
  formatParty,
  generatePartyCode,
  isDuplicateKeyError,
  leaveParty,
  nameNotAllowedMessage,
  validation,
} from '../utils';
import { limitRequests } from '../rate-limit';
import { containsBadWords } from '../profanity';

// Party errors carry a `message` the popup shows as is. They never use 401 or
// 403, which the extension reads as an expired session.
const sendError = (res: Response, status: number, message: string) => {
  res.status(status).json({ message });
};

// Invite codes are short, so limit how fast a player can try them. Renaming
// and new codes are limited too, as each one is a database write.
const partyLimiter = () =>
  limitRequests(15 * 60 * 1000, 10, {
    body: { message: 'Too many attempts. Try again later.' },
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

const findParty = async (user: UserDocument) => {
  if (!user.partyId) return null;
  const party = await Party.findById(user.partyId);
  if (!party) {
    // The party was deleted while this user joined it: let them out.
    await User.updateOne(
      { _id: user._id, partyId: user.partyId },
      { $unset: { partyId: 1, partyJoinedAt: 1 } },
    );
    user.partyId = undefined;
  }
  return party;
};

/** Sends the error and returns false when the user may not join a party now. */
const canJoinParty = async (
  user: UserDocument,
  res: Response,
): Promise<boolean> => {
  if (!user.username) {
    sendError(res, 400, 'Choose a username before joining a party');
    return false;
  }
  if (await findParty(user)) {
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
    { returnDocument: 'after' },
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

router.get(
  '/leaderboard',
  limitRequests(60 * 1000, 30),
  query('limit').optional().isInt({ min: 1, max: 10 }),
  async (req: Request, res: Response) => {
    if (!validationResult(req).isEmpty()) {
      return sendError(res, 400, 'Invalid query parameters');
    }
    const user = await findUser(req, res);
    if (!user) return;

    const limit = Number(matchedData(req).limit) || 10;
    res.json(await fetchPartyLeaderboard(limit, await findParty(user)));
  },
);

router.post('/', nameValidation, async (req: Request, res: Response) => {
  const user = await findUser(req, res);
  if (!user || !(await canJoinParty(user, res))) return;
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

router.put(
  '/',
  partyLimiter(),
  nameValidation,
  async (req: Request, res: Response) => {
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
  },
);

router.post(
  '/join',
  partyLimiter(),
  body('code').isString().trim().toUpperCase(),
  async (req: Request, res: Response) => {
    const user = await findUser(req, res);
    if (!user || !(await canJoinParty(user, res))) return;

    const { code } = matchedData(req) as { code?: string };
    const party = /^LOON-[A-Z0-9]{4}$/.test(code ?? '')
      ? await Party.findOne({ code })
      : null;
    if (!party) {
      sendError(res, 404, 'No party found with that code');
      return;
    }

    // Two players taking the last place at the same moment can make the
    // party one bigger than the limit. That is rare and harmless.
    if (
      (await User.countDocuments({ partyId: party._id })) >= PARTY_MAX_MEMBERS
    ) {
      sendError(res, 409, 'This party is full');
      return;
    }
    if (!(await claimMembership(user, party))) {
      sendError(res, 409, 'You are already in a party');
      return;
    }
    // The last member may have left at the same moment, deleting the party.
    if (!(await Party.exists({ _id: party._id }))) {
      await findParty(user);
      sendError(res, 404, 'No party found with that code');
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

router.post(
  '/invite-code',
  partyLimiter(),
  async (req: Request, res: Response) => {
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
  },
);

export default router;
