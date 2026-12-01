# Stage deployment: Image Extension through the Creative Workflow (isolated package)

- **When:** 2026-11-19, 16:37 UTC
- **Target:** project Territory Automation → workspace **Stage**
- **Source:** territory-app `dev/extension-workflow` @ `c4a5f59` (not pushed)
- **Command:**
  `aio app deploy --action territory-app-extension/get-upload-url --action territory-app-extension/expand-image --action territory-app-extension/expand-status`

## Result
* **Added:** `territory-app-extension/get-upload-url`, `/expand-image`, `/expand-status` (all at v0.0.1).
* **Existing actions:** all 16 `territory-app/*` actions are unchanged (same versions and update times). Nothing
  was removed.
* **Probe:** `{engine: "creative-workflow", configured: true, canvas: 2048×2048, maxJobMinutes: 15}`. A request
  without the plugin key gets 401.
* **Deployed code:** no Firefly or Photoshop endpoint and no Firefly client. It contains the Workflow API and the
  Creative Workflow code.
* **Workflow:** 6a7d8472 has 0 executions, so no generation has run.
* **Other step run by aio:** its default "Updating log forwarding configuration".

## Rollback
1. **Disable (preferred):** in `app.config.yaml`, set `EXTENSION_WORKFLOW_ID: ''` in the
   `territory-app-extension` block, then run the same command. The actions then answer "not configured" and the
   plugin stops before generating.
2. **Remove completely:**
   `aio runtime action delete territory-app-extension/expand-image` (repeat for expand-status and
   get-upload-url), then `aio runtime package delete territory-app-extension`.

`territory-app/*` is not affected by either. Never redeploy expand-* from dev/capsule-place for the TEST plugin.
