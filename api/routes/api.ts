import express from 'express';

import authentication from '../middleware/authentication';
import logging from '../middleware/logging';
import StatusRoutes from './status';
import UserRoutes from './user';
import RecoveryRoutes from './recovery';
import LeaderboardRoutes from './leaderboard';
import ConfigRoutes from './config';
import StatisticsRoutes from './statistics';
import SpawnTokenRoutes from './spawn-token';
import PartyRoutes from './party';

const ApiRoutes = express.Router();

if (process.env.NODE_ENV === 'development') ApiRoutes.use(logging);
ApiRoutes.use(authentication);
ApiRoutes.use('/status', StatusRoutes);
ApiRoutes.use('/user', UserRoutes);
ApiRoutes.use('/auth', RecoveryRoutes);
ApiRoutes.use('/leaderboard', LeaderboardRoutes);
ApiRoutes.use('/configuration/spawn-token', SpawnTokenRoutes);
ApiRoutes.use('/configuration', ConfigRoutes);
ApiRoutes.use('/statistics', StatisticsRoutes);
ApiRoutes.use('/party', PartyRoutes);
ApiRoutes.use((req, res) => {
  res.status(404).json({ error: 'Not found' });
});

export default ApiRoutes;
