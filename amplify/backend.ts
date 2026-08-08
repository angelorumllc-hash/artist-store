import { defineBackend } from '@aws-amplify/backend';
import { auth } from './auth/resource.ts';
import { data } from './data/resource.ts';
import { storage } from './storage/resource.ts';
import { api } from './function/api/resource.ts';

export const backend = defineBackend({
  auth,
  data,
  storage,
  api,
});
