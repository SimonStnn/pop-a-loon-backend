import express, { Request, Response } from 'express';
import Balloon from '../schemas/balloon';
import { getSpawnInterval } from '../utils';

const router = express.Router();

router.get('/', async (req: Request, res: Response) => {
  res.json({
    badge: {
      color: '#26282b',
      backgroundColor: '#7aa5eb',
    },
    spawnInterval: getSpawnInterval(),
  });
});

router.get('/balloons', async (req: Request, res: Response) => {
  const balloons = await Balloon.find({}, 'name value season description -_id')
    .lean()
    .exec();

  res.json({ balloons });
});

export default router;
