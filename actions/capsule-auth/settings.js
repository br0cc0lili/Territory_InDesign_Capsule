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
  AUTH_CONFIRM_TRIES: 3 // wrong 6-digit confirmation codes allowed per attempt, then it is destroyed
}
