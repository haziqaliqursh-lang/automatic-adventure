// All settings live here, so nothing has to be typed into Vercel. An environment variable, if you ever set one, still wins.
const C = {
  FIREBASE_DB_URL: 'https://dradshan-default-rtdb.europe-west1.firebasedatabase.app',
  STAFF_PASSWORD: '1010',
  ADMIN_PASSWORD: '4148',
  PORTAL_URL: 'https://ah-labatory.netlify.app',
  ALLOWED_ORIGINS: 'https://ahlab.netlify.app,https://ali-ah-lab.netlify.app,https://ah-labatory.netlify.app',
  // Must be the same value as WA_GATEWAY_SECRET in the Hostiq gateway's config.js
  WA_GATEWAY_SECRET: '52b77f467b63a2bd31feb1b3a974ba5b6fb217ebc7b85e7c',
  TOKEN_SECRET: 'b28630d5658c50b71f44bdd61493f1d009d485113e50a50976ac2b584364bafe',
};
for (const k in C) if (!process.env[k]) process.env[k] = C[k];
