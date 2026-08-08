// Set production env before importing the server
process.env.IS_AWS = 'true';
process.env.DB_MODE = 'dynamo';
process.env.AWS_REGION = 'us-east-1';
process.env.DYNAMO_TABLE = 'artist-store';
process.env.PORT = '3000';

// Import the Express app (this also loads dotenv from server.js)
const app = require('../../../server');
const serverless = require('serverless-http');

export const handler = serverless(app);
