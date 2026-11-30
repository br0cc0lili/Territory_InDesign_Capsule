/*
* Poster Batch Capsule — team sign-in settings (public values only, no secrets).
*
* ORG_ID         Territory IMS organisation; every request must name it (x-gw-ims-org-id).
* SPA_CLIENT_ID  client_id of the "OAuth Single-Page App" credential in the Stage workspace.
*                Public by design (PKCE, no secret). Empty = gateway refuses everything (503).
* Limits         defaults only; the live values are in App Builder State (key capsule-cfg),
*                never in action params (require-adobe-auth actions cannot use final: true).
*/
module.exports = {
  ORG_ID: '02EB721D588146F90A495DB8@AdobeOrg',
  SPA_CLIENT_ID: '',
  DEFAULT_LIMITS: { enabled: true, perUserDaily: 400, globalDaily: 3000 },
  MAX_UNITS_PER_CALL: 200,
  AUTH_ATTEMPT_TTL: 600, // s: a sign-in attempt may wait this long for the browser
  AUTH_CODE_TTL: 300 // s: a received code waits this long for the plugin's pickup
}
