/*
* Poster Batch Capsule — team sign-in settings (public values only, no secrets).
*
* ORG_ID         Territory IMS organisation; every request must name it (x-gw-ims-org-id).
* SPA_CLIENT_ID  client_id of the "OAuth Single-Page App" credential in the Stage workspace.
*                Public by design (PKCE, no secret). Empty = gateway refuses everything (503).
* Kill switch    App Builder State key capsule-cfg = {"enabled": false} stops every action
*                (never an action param: require-adobe-auth actions cannot use final: true).
* IMS_ENV        environment of the workspace credential (= what deploy injects as __ims_env).
*/
module.exports = {
  ORG_ID: '02EB721D588146F90A495DB8@AdobeOrg',
  SPA_CLIENT_ID: '4b051c75452342aa9a1cb038ddf3cec4', // Territory Automation / Stage, OAuth Single-Page App (Adobe Express API beta; public, no secret)
  IMS_ENV: 'prod',
  AUTH_ATTEMPT_TTL: 600, // s: a sign-in attempt may wait this long for the browser
  AUTH_CODE_TTL: 300, // s: a received code waits this long for the plugin's pickup
  AUTH_CONFIRM_TRIES: 3, // wrong 6-digit confirmation codes allowed per attempt, then it is destroyed
  // Own token verification (no require-adobe-auth; see imsverify.js). Fixed values — never from the request.
  IMS_HOST: 'https://ims-na1.adobelogin.com',
  IMS_JWKS_URL: 'https://ims-na1.adobelogin.com/ims/keys', // = jwks_uri of IMS openid-configuration
  IMS_AS: 'ims-na1', // "as" claim of tokens issued by the ims-na1 cluster
  ACCESS_TOKEN_KID: /^ims_na1-key-at-[0-9]{1,3}$/, // IMS access-token signing keys
  JWKS_TTL_S: 3600, // re-read Adobe's public keys at least hourly
  JWKS_REFETCH_MIN_S: 300, // unknown key id → at most one extra JWKS read per 5 min
  USERINFO_CACHE_S: 300, // a token confirmed by IMS userinfo is re-checked after 5 min
  CLOCK_SKEW_S: 60,
  MAX_TOKEN_LIFETIME_S: 48 * 3600
}
