// Set production env
process.env.IS_AWS = 'true';
process.env.DB_MODE = 'dynamo';
process.env.AWS_REGION = 'us-east-1';
process.env.DYNAMO_TABLE = 'artist-store';
process.env.PORT = '3000';

// Import the Express app (serves both API and static frontend)
const path = require('path');
const serverless = require('serverless-http');
const app = require('../../../server');

export const handler = serverless(app);
