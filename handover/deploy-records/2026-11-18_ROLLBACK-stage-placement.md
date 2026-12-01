# Rollback: Stage placement workflow (2026-11-18)
Previous values (SubjectPlacement-Test), in both capsule-place and capsule-place-status:
    PLACEMENT_WORKFLOW_ID: a1b8998f-fbc5-424e-b365-062b3d1a2d0b
    PLACEMENT_IMAGE_NODE_ID: node-1795008514939-97bisl1g3
    PLACEMENT_TEXT_NODE_ID: node_1795009651737_0khw1xex0_5_3zk703
    PLACEMENT_SCRIPT_NODE_ID: node_1795008530656_2iwunx017_2_64eb9u
Full file: territory-app.app.config.before-storedsubject.yaml (= territory-app commit 380f8ca).
Rollback steps (only with approval):
  cd ~/territory-app && git revert <config commit>    (or restore the values above)
  aio app deploy -a capsule-place -a capsule-place-status --no-web-assets --no-publish
