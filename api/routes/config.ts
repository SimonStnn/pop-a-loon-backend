import express, { Request, Response } from 'express';
import { getSpawnInterval } from '../utils';

const router = express.Router();

router.get('/', async (req: Request, res: Response) => {
  res.json({
    badge: {
      color: '#ffffff',
      backgroundColor: '#1e285a',
    },
    spawnInterval: getSpawnInterval(),
  });
});

export default router;
