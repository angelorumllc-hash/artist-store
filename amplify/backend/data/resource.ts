import { type ClientSchema, a, defineData } from '@aws-amplify/backend';

const schema = a.schema({
  Artist: a.model({
    name: a.string().required(),
    email: a.string().required(),
    bio: a.string(),
    imageUrl: a.string(),
    status: a.string().default('pending'),
    artworks: a.hasMany('Artwork', 'artistId'),
    sales: a.hasMany('Sale', 'artistId'),
  }).authorization(allow => [
    allow.owner(),
    allow.authenticated().to(['read']),
    allow.groups(['admins']).to(['read', 'create', 'update', 'delete']),
  ]),

  Artwork: a.model({
    title: a.string().required(),
    description: a.string(),
    imageUrl: a.string().required(),
    price: a.float().required(),
    medium: a.string(),
    dimensions: a.string(),
    artistId: a.id().required(),
    artist: a.belongsTo('Artist', 'artistId'),
  }).authorization(allow => [
    allow.owner(),
    allow.authenticated().to(['read']),
    allow.groups(['admins']).to(['read', 'create', 'update', 'delete']),
  ]),

  Sale: a.model({
    artworkId: a.id().required(),
    artistId: a.id().required(),
    buyerEmail: a.string().required(),
    amount: a.float().required(),
    commission: a.float().required(),
    stripePaymentIntentId: a.string(),
    status: a.string().default('pending'),
    artist: a.belongsTo('Artist', 'artistId'),
  }).authorization(allow => [
    allow.owner(),
    allow.authenticated().to(['read']),
    allow.groups(['admins']).to(['read', 'create', 'update', 'delete']),
  ]),
});

export type Schema = ClientSchema<typeof schema>;

export const data = defineData({
  schema,
  authorizationModes: {
    defaultAuthorizationMode: 'userPool',
  },
});
