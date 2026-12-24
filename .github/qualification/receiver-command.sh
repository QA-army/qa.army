#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
# Copyright (c) 2026 QA.army
# The protected workflow invokes only the fixed receiver-owned SSM document.
set -euo pipefail
action=${1:?}
[[ "$INSTANCE_ID" =~ ^i-[0-9a-f]{17}$ && "$PR_NUMBER" =~ ^[1-9][0-9]{0,9}$ ]]
params=$(mktemp)
trap 'rm -f "$params"' EXIT
case "$action" in
  Publish)
    [[ "$HEAD_SHA" =~ ^[a-f0-9]{40}$ && "$BUNDLE_SHA256" =~ ^[a-f0-9]{64}$ && "$RECEIVER_PROFILE_SHA256" =~ ^[a-f0-9]{64}$ ]]
    jq -n --arg pr "$PR_NUMBER" --arg head "$HEAD_SHA" --arg bundle "$BUNDLE_SHA256" --arg profile "$RECEIVER_PROFILE_SHA256" \
      '{Action:["Publish"],PullRequest:[$pr],Head:[$head],Bundle:[$bundle],Profile:[$profile]}' > "$params"
    ;;
  Cleanup)
    [[ -z "${HEAD_SHA:-}" || "$HEAD_SHA" =~ ^[a-f0-9]{40}$ ]]
    jq -n --arg pr "$PR_NUMBER" --arg sha "${HEAD_SHA:-}" '{Action:["Cleanup"],PullRequest:[$pr],Head:[$sha]}' > "$params"
    ;;
  *) exit 2 ;;
esac
# The receiver powers itself off when idle. Start it, then retry until its SSM agent accepts the command.
started=false
cmd=""
error=$(mktemp)
trap 'rm -f "$params" "$error"' EXIT
deadline=$((SECONDS + 300))
while (( SECONDS < deadline )); do
  state=$(aws ec2 describe-instances --region us-west-2 --instance-ids "$INSTANCE_ID" \
    --query 'Reservations[0].Instances[0].State.Name' --output text)
  case "$state" in
    running)
      if cmd=$(aws ssm send-command --region us-west-2 --instance-ids "$INSTANCE_ID" \
        --document-name qa-army-oss-qualification-receiver-qualification --timeout-seconds 600 \
        --parameters "file://$params" --query 'Command.CommandId' --output text 2>"$error"); then
        break
      fi
      cmd=""
      # Only an instance that has not registered with SSM yet is worth retrying.
      grep -q InvalidInstanceId "$error" || { cat "$error" >&2; exit 1; }
      ;;
    stopped)
      if [[ "$started" == false ]]; then
        echo "Receiver is stopped; starting it" >&2
        aws ec2 start-instances --region us-west-2 --instance-ids "$INSTANCE_ID" >/dev/null
        started=true
      fi
      ;;
    pending|stopping) ;;
    *) echo "Receiver is in unexpected state: $state" >&2; exit 1 ;;
  esac
  sleep 5
done
[[ -n "$cmd" ]] || { echo "Receiver did not become reachable through SSM" >&2; exit 1; }
for _ in $(seq 1 120); do
  status=$(aws ssm get-command-invocation --region us-west-2 --command-id "$cmd" --instance-id "$INSTANCE_ID" \
    --query Status --output text 2>/dev/null || true)
  case "$status" in
    Success) exit 0 ;;
    Failed|Cancelled|TimedOut|Cancelling) echo "Receiver $action ended with $status" >&2; exit 1 ;;
  esac
  sleep 5
done
echo "Receiver $action timed out" >&2
exit 1
